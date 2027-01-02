import { describe, summary } from './model.js';
import { applyTemplate, exportTemplate, importTemplate, namedTemplate,
    readSharedTemplates, sharedRecord, validateSharedLibrary } from './templates.js';

export function mountLibrary(ui) {
    const { add, bind, button, control, check, show, root, selectText, sharedLibrary: api, signal,
        active, preferences, save, data, saved, value, newId, apply, revision, confirm, notice } = ui;
    const panel = add(root, 'details', 'panel', 'templates');
    add(panel, 'summary', '', '', '状态模板');
    const body = add(panel, 'div', 'stack');
    const scope = api && control(body, '模板库', 'template-scope', 'select',
        [['shared', '本账号共用'], ['local', '仅本聊天']]);
    const shared = () => scope?.value === 'shared';
    const hint = add(body, 'div', 'muted', 'template-hint');
    const values = api && check(body, '制作、更新、复制或导入时保留初值', 'template-values');
    const details = add(body, 'span', 'muted');
    const refresh = api && button(body, '重读共用库', 'template-refresh', load, 'quiet');
    const status = add(body, 'span', 'muted', 'template-status');
    status.setAttribute('role', 'status');
    const library = add(body, 'div', 'stack');
    const name = control(body, '模板名称', 'template-name');
    name.maxLength = 60;
    show(body, '已保存 · ' + summary(saved), 'saved-summary');
    const create = button(body, '从已保存进度新建', 'template-save', () => store(saved, 'create'));
    const json = add(body, 'details', '', 'template-transfer');
    add(json, 'summary', '', '', '导入或导出 JSON');
    const transfer = control(json, '模板 JSON · 含模板名称、结构和模板中的值', 'template-json', 'textarea');
    button(json, '预览并导入', 'template-import', () => {
        const item = importTemplate(transfer.value);
        return store(item.data, 'import', item.name);
    });

    let epoch = 0, snapshot, loading = false, pending = false;
    function valid(token) {
        if (token !== epoch || !active() || signal?.aborted) return false;
        ui.assertActive?.();
        ui.floor?.assertActive?.();
        return true;
    }
    function describeScope() {
        hint.textContent = shared()
            ? '同一账号的其他聊天可选用。只复制一次，之后各自修改，互不影响。'
            : '这份模板只在本聊天中保存。';
        details.textContent = !api || values.checked
            ? '包含分组名、字段名、类型和初值。制作时只取已保存的进度，不含草稿、授权或规则。'
            : '只存分组名、字段名和类型。文字和列表留空，数字归零，取消勾选，进度设为 0/100。';
    }
    function reset() {
        if (values) values.checked = false;
        describeScope();
    }
    function message(text) {
        status.textContent = text;
        status.hidden = !text;
    }
    function list() {
        if (!shared()) return data.templates;
        if (!snapshot) throw Error('请先重读共用模板库。');
        return snapshot.items;
    }
    async function read(token) {
        if (!valid(token)) return;
        const result = await api.read(signal);
        if (!valid(token)) return;
        if (typeof result?.version !== 'string') throw Error('共用模板库版本无效。');
        return { version: result.version, items: result.value === null ? [] : readSharedTemplates(result.value) };
    }
    function clearShared(text) {
        snapshot = undefined;
        library.replaceChildren();
        create.disabled = true;
        message(text);
    }
    async function verifyShared(token) {
        let current;
        try { current = await read(token); }
        catch (error) {
            if (active() && token === epoch) clearShared('共用模板核对失败，请重新读取。');
            throw error;
        }
        if (!current || !valid(token)) return false;
        if (current.version === snapshot.version) return true;
        clearShared('共用模板库已变化，请重读后重新选择。');
        return false;
    }
    async function load() {
        if (!shared() || pending) return;
        const token = ++epoch;
        loading = true;
        clearShared('正在读取共用模板…');
        try {
            const result = await read(token);
            if (!result) return;
            snapshot = result;
            render();
        } catch (error) {
            if (active() && token === epoch) clearShared('未能读取共用库，请重读或改选本聊天。' + error.message);
        } finally {
            if (token === epoch) loading = false;
        }
    }
    function switchLibrary() {
        epoch++;
        loading = false;
        snapshot = undefined;
        reset();
        if (refresh) refresh.hidden = !shared();
        if (shared()) return load();
        render();
    }
    async function run(action) {
        if (pending || loading) return;
        const token = epoch;
        if (!valid(token)) return;
        pending = true;
        if (scope) scope.disabled = true;
        try { await action(token); }
        finally {
            pending = false;
            if (scope && active()) scope.disabled = false;
        }
    }

    async function write(token, target, items, selected) {
        if (!valid(token)) return;
        if (target) {
            const payload = { templates: items.map(item => sharedRecord(item, true)) };
            validateSharedLibrary(payload);
            let result;
            try {
                result = await api.write(payload, target.version, signal);
                if (!valid(token)) return;
                if (typeof result?.version !== 'string') throw Error('共用模板库未返回有效版本。');
            } catch (error) {
                if (active() && token === epoch && shared()) clearShared('请重读共用模板库后再操作。');
                throw error;
            }
            scope.value = 'shared';
            refresh.hidden = false;
            snapshot = { version: result.version, items };
        } else {
            await save({ templates: items });
            if (!valid(token)) return;
        }
        name.value = '';
        reset();
        render(selected);
        notice(target ? '共用模板库已保存，其他聊天的进度不变。' :
            preferences ? '本聊天模板库已保存。' : '仅本次打开可用，请导出模板。');
    }

    function store(source, action, fallback, before) {
        return run(async token => {
            const copying = action === 'copy', updating = action === 'update';
            const enteredName = name.value.trim(), imported = transfer.value;
            const title = updating ? before.name : enteredName || fallback;
            const withValues = !api || values.checked;
            const input = namedTemplate(title, source);
            const item = api ? readSharedTemplates({ templates: [sharedRecord(input, withValues)] })[0] : input;
            const target = copying ? await read(token) : shared() ? snapshot : null;
            if (!valid(token)) return;
            const items = target ? target.items : list();
            if (!updating && items.some(t => t.name === item.name)) throw Error('已有同名模板，请另取名称。');
            if (updating && !items.includes(before)) throw Error('模板已变化，请重新选择。');
            const destination = target ? '本账号共用库' : '本聊天模板库';
            if (target || updating || action === 'import') {
                const verb = { copy:'复制', create:'保存', import:'导入', update:'更新' }[action];
                const ok = await confirm({
                    title: verb + '“' + item.name + '”到' + destination + '？',
                    description: (target ? '同一账号的其他聊天也能查看和使用。' : '仅在本聊天中使用。') +
                        (withValues ? '包含下列初值。' : '仅保留结构，初值已重置。') +
                        '不会修改已应用的进度，也不复制草稿、锁定、提醒或规则。',
                    preview: (updating ? '原模板\n' + describe(before.data) + '\n\n新模板\n' : '') + describe(item.data),
                    accept: verb + '模板', dangerous: updating,
                });
                if (ok !== true || !valid(token)) return;
                if (api && values.checked !== withValues) throw Error('初值选项已变化，请重新核对。');
                if ((!updating && name.value.trim() !== enteredName) || (action === 'import' && transfer.value !== imported))
                    throw Error('模板内容已变化，请重新核对。');
            }
            await write(token, target, updating ? items.map(t => t === before ? item : t) : [...items, item], item);
        });
    }

    function render(selected) {
        const items = list();
        library.replaceChildren();
        create.disabled = !saved.groups.length;
        message(items.length ? '' : shared() ? '暂无共用模板。旧模板可从「仅本聊天」复制。' : '本聊天还没有专用模板。');
        if (!items.length) return;
        selected ??= items[0];
        const picker = control(library, '已存模板', 'template-select', 'select', items.map((t, i) => [String(i), t.name]));
        picker.value = String(items.indexOf(selected));
        bind(picker, 'onchange', () => { epoch++; render(items[Number(picker.value)]); });
        show(library, describe(selected.data), 'template-preview');
        const row = add(library, 'div', 'row');
        for (const mode of ['fill', 'replace']) {
            const replace = mode === 'replace';
            button(row, replace ? '整份替换' : '只补缺项', 'template-' + mode, () => run(async token => {
                const was = revision();
                const result = applyTemplate(value, selected.data, mode, newId);
                if (JSON.stringify(result) === JSON.stringify(value)) return notice('没有缺少的项目。');
                const ok = await confirm({ title: '应用“' + selected.name + '”到草稿？',
                    description: replace ? '重建所有分组与字段。原有引用和锁定不会转移。' : '按分组名和字段名补缺，保留已有值。',
                    preview: '当前\n' + describe(value) + '\n\n应用后\n' + describe(result), dangerous: replace, accept: '应用到草稿' });
                if (ok !== true || !valid(token)) return;
                if (shared() && !await verifyShared(token)) return;
                if (!valid(token)) return;
                if (was !== revision()) throw Error('草稿已经变化，请重新预览。');
                apply(result);
            }));
        }
        if (api && !shared()) button(row, '复制到共用库', 'template-share',
            () => store(selected.data, 'copy', selected.name));
        if (saved.groups.length) button(row, '用已存进度更新此模板', 'template-update',
            () => store(saved, 'update', '', selected));
        button(row, '导出 JSON', 'template-export', () => run(async token => {
            if (shared() && !await verifyShared(token)) return;
            if (!valid(token)) return;
            transfer.value = exportTemplate(selected);
            json.open = true;
            selectText(transfer);
        }));
        button(row, '删除模板', 'template-delete', () => run(async token => {
            const ok = await confirm({ title: '删除“' + selected.name + '”？',
                description: (shared() ? '所有聊天将无法再选用这份共用模板。' : '') + '不影响已应用的进度。',
                accept: '删除模板', dangerous: true });
            if (ok === true && valid(token)) await write(token, shared() ? snapshot : null, items.filter(t => t !== selected));
        }), 'danger-text');
    }

    describeScope();
    if (api) {
        bind(values, 'onchange', describeScope);
        bind(scope, 'onchange', switchLibrary);
        bind(panel, 'ontoggle', () => {
            if (panel.open && shared() && !loading && !snapshot) return load();
        });
    } else render();
    return () => {
        panel.open = true;
        panel.scrollIntoView?.({ block: 'start' });
        if (shared() && !loading) return load();
    };
}
