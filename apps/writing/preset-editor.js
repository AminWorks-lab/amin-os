import { readLibrary, changePreset, exportPresets, mergePresets, changeShared, isShared, openShared } from './library.js';

export function presetEditor(ui, options, quick, preferences, signal, changed) {
    const { add, field, button } = ui;
    let { shared } = ui;
    let library, version, busy = false, recent = [];
    const area = add(options, 'div', 'stack');
    const notice = add(area, 'span', 'muted', '', 'library-status');
    function readStore() {
        const snapshot = preferences?.read() ?? { value: null, version: 0 };
        library = readLibrary(snapshot.value);
        version = snapshot.version;
    }
    try { readStore(); }
    catch (error) {
        notice.textContent = error.message;
        library = { writing: [], content: [], next: 1, trash: {} };
        preferences = null;
    }
    if (!preferences) notice.textContent ||= '当前环境只能在窗口内临时编辑预设。';
    const editors = [];
    const label = item => isShared(item.id) ? '共用 · ' + item.name :
        shared ? '本聊 · ' + item.name : item.name;
    if (shared) {
        if (shared.error) notice.textContent = '共用库未载入，仅可编辑本聊天预设。' + shared.error;
        button(area, '刷新共用库', 'refresh-shared', async () => {
            if (busy) return;
            if (editors.some(editor => editor.dirtyShared()))
                throw Error('请先将共用修改另存本聊或放弃修改，再刷新。');
            busy = true;
            try {
                const next = await openShared(shared.api, signal);
                signal.throwIfAborted();
                if (next.error) throw Error(next.error);
                if (editors.some(editor => editor.dirtyShared()))
                    throw Error('共用预设有未保存的修改，请先另存本聊或放弃修改。');
                shared = next;
                for (const editor of editors) editor.redraw();
                refresh();
                notice.textContent = '共用库已刷新，请核对所选预设。';
                changed();
            } finally { busy = false; }
        }, 'quiet');
    }
    function refresh() {
        quick.replaceChildren();
        for (const key of recent) {
            const editor = editors.find(e => e.items().some(x => x.id === key));
            if (!editor) continue;
            const item = editor.items().find(x => x.id === key);
            const active = editor.id() === key;
            const chip = button(quick, (active ? '✓ ' : '') + label(item), 'tag-' + quick.childElementCount,
                () => editor.select(active ? '' : key), 'quiet');
            chip.title = editor.title + ' · ' + item.name;
            chip.setAttribute('aria-pressed', String(active));
        }
        quick.hidden = !quick.childElementCount;
    }
    function make(key, title) {
        const writing = key === 'writing';
        const section = add(area, 'div', 'stack');
        const select = add(add(section, 'label', 'field', title), 'select', '', '', key + '-preset');
        const effective = add(section, 'span', 'muted', '', key + '-effective');
        effective.style.whiteSpace = 'pre-wrap';
        effective.style.overflowWrap = 'anywhere';
        const detail = add(section, 'details', '', '', key + '-library');
        add(detail, 'summary', '', '管理' + title);
        const box = add(detail, 'div', 'stack');
        const scope = shared && add(box, 'select', '', '', key + '-scope');
        if (scope) {
            scope.setAttribute('aria-label', title + '保存范围');
            add(scope, 'option', '', '同账号所有聊天共用').value = 'shared';
            add(scope, 'option', '', '仅本聊天').value = 'local';
            scope.value = shared.value ? 'shared' : 'local';
        }
        const name = add(add(box, 'label', 'field', '名称'), 'input', '', '', key + '-name');
        name.type = 'text';
        name.maxLength = 40;
        const text = field(box, '预设要求', key + '-prompt', 3, '', '写下希望采用的具体要求');
        const state = add(box, 'span', 'muted', '', key + '-state');
        const actions = add(box, 'div', 'row');
        const drafts = new Map();
        const items = () => [...library[key], ...(shared?.value?.[key] || [])];
        const item = id => items().find(x => x.id === id);
        let editing = '', selected = '';
        function changedEditor() {
            const source = item(editing);
            if (name.value !== (source?.name || '') || text.value !== (source?.text || ''))
                drafts.set(editing, { name: name.value, text: text.value });
            else drafts.delete(editing);
            drawState();
            if (editing && editing === selected) changed();
        }
        function drawState() {
            if (scope) {
                scope.hidden = !!editing || !shared.value;
                transferScope.hidden = !editing || !shared.value;
                transferScope.textContent = isShared(editing) ? '另存本聊' : '复制为共用';
                restoreShared.hidden = !shared.value?.trash[key];
                restoreShared.textContent = '恢复共用「' + (shared.value?.trash[key]?.name || '') + '」';
            }
            state.textContent = (item(editing) ? '正在编辑「' + item(editing).name + '」' : '新增预设') +
                (isShared(editing) ? ' · 保存将影响同账号所有聊天' : editing && shared ? ' · 仅本聊' : '') +
                (drafts.has(editing) ? ' · 尚未保存' : '');
            const chosen = item(selected);
            effective.textContent = !selected ? '' : selected === 'sample' ?
                '仅模仿已勾选聊天摘录的表达，最多取末尾 16 条。' : !chosen ? '预设已失效，请重新选择。' :
                    drafts.has(selected) ? '所选预设有未保存修改，请保存或放弃后生成。' : chosen.text || '未附加额外要求';
            effective.hidden = !selected;
            remove.disabled = copy.disabled = !editing;
            restore.hidden = !library.trash[key];
            restore.textContent = '恢复「' + (library.trash[key]?.name || '') + '」';
        }
        function edit(id) {
            editing = item(id) ? id : '';
            const current = drafts.get(editing) || item(editing);
            name.value = current?.name || '';
            text.value = current?.text || '';
            drawState();
        }
        function draw() {
            select.replaceChildren();
            add(select, 'option', '', '不指定').value = '';
            if (writing) add(select, 'option', '', '模仿近文').value = 'sample';
            for (const preset of items()) add(select, 'option', '', label(preset)).value = preset.id;
            if (selected && selected !== 'sample' && !item(selected)) add(select, 'option', '', '已失效').value = selected;
            select.value = selected;
            edit(selected);
        }
        function choose(id, remember = true) {
            if (busy) { select.value = selected; return; }
            selected = id;
            if (remember && item(id)) recent = [id, ...recent.filter(x => x !== id)].slice(0, 5);
            draw();
            refresh();
            if (remember) changed();
        }
        async function apply(action) {
            if (busy) return;
            const transfer = action === 'transfer';
            const common = action === 'restore-shared' || (action !== 'restore' &&
                (transfer ? !isShared(editing) : editing ? isShared(editing) : scope?.value === 'shared'));
            if (action === 'restore-shared') action = 'restore';
            if (action === 'delete' && !section.ownerDocument.defaultView.confirm('删除「' + item(editing).name + '」？' +
                (common ? '将影响同账号所有聊天。' : '') + '只能恢复最近删除的一项。')) return;
            let title = name.value;
            const target = common ? shared.value : library;
            const exists = value => target[key].some(x => x.name.trim().toLocaleLowerCase() === value.trim().toLocaleLowerCase());
            if (action === 'copy' || transfer && exists(title)) {
                let number = 1;
                do { title = name.value.slice(0, 31) + ' 副本 ' + number++; }
                while (exists(title));
            }
            const data = { id: transfer ? '' : editing, name: title, text: text.value };
            const next = common ? changeShared(shared.value, key, transfer ? 'save' : action, data)
                : changePreset(library, key, transfer ? 'save' : action, data);
            await persist(next, action, common);
        }
        async function persist(next, action, common = false) {
            busy = true;
            for (const control of area.querySelectorAll('button,input,textarea,select')) control.disabled = true;
            try {
                if (common) {
                    const result = await shared.api.write(next.value, shared.version, signal);
                    if (signal.aborted) return;
                    shared = { ...shared, version: result.version, value: next.value };
                } else if (preferences) {
                    const result = await preferences.write(next.value, version);
                    if (signal.aborted) return;
                    version = result.version;
                }
                if (!common) library = next.value;
                if (['save', 'transfer'].includes(action)) drafts.delete(editing);
                notice.textContent = common ? '已保存至同账号共用库。' : preferences ? '本聊天预设库已保存。' : '本窗口临时生效。';
            } catch (error) {
                if (!signal.aborted) notice.textContent = '预设未保存，编辑仍在。' + error.message;
                return;
            } finally {
                busy = false;
                if (!signal.aborted) {
                    for (const control of area.querySelectorAll('button,input,textarea,select')) control.disabled = false;
                    for (const editor of editors) editor.drawState();
                }
            }
            if (action === 'import') {
                const current = editing;
                draw();
                edit(current);
                resetPreview();
                notice.textContent = '已导入 ' + next.added.length + ' 项，原有选择不变。' +
                    (preferences ? '' : '仅本窗口临时生效。');
            } else choose(next.id);
        }
        button(actions, '新增', key + '-new', () => edit(''), 'quiet');
        button(actions, '保存并使用', key + '-save', () => apply('save'), 'primary');
        const copy = button(actions, '复制', key + '-copy', () => apply('copy'), 'quiet');
        const transferScope = shared && button(actions, '', key + '-transfer', () => apply('transfer'), 'quiet');
        button(actions, '放弃修改', key + '-discard', () => {
            drafts.delete(editing);
            edit(editing);
            changed();
        }, 'quiet');
        const remove = button(actions, '删除', key + '-delete', () => apply('delete'), 'quiet');
        const restore = button(actions, '恢复', key + '-restore', () => apply('restore'), 'quiet');
        const restoreShared = shared && button(actions, '恢复共用', key + '-restore-shared', () => apply('restore-shared'), 'quiet');
        const exchange = add(box, 'details');
        add(exchange, 'summary', '', '导入或导出本聊天' + title + '库');
        const transfer = add(exchange, 'div', 'stack');
        add(transfer, 'p', 'muted', '只含本库已保存的名称和要求，请先检查私密内容。同名同文跳过，内容不同自动改名。');
        const json = field(transfer, title + '库 JSON', key + '-json', 4, '', '从另一聊天复制到这里');
        const transferActions = add(transfer, 'div', 'row');
        const preview = add(transfer, 'div', 'muted', '', key + '-preview');
        preview.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:16rem;overflow:auto';
        let plan;
        function resetPreview() {
            plan = null;
            preview.textContent = '';
            accept.hidden = true;
        }
        button(transferActions, '导出并选中', key + '-export', () => {
            if (preferences && preferences.read().version !== version) throw Error('预设已变化，请重新打开后导出。');
            resetPreview();
            json.value = exportPresets(library, key);
            json.focus();
            json.select();
            notice.textContent = '已选中，可用系统复制。';
        }, 'quiet');
        button(transferActions, '预览导入', key + '-preview-import', () => {
            resetPreview();
            const next = mergePresets(library, key, json.value);
            plan = { next, source: json.value, before: library };
            preview.textContent = ['新增 ' + next.added.length + ' 项，跳过 ' + next.skipped + ' 项。',
                ...next.added.map(item => '「' + item.name + '」\n' + (item.text || '无额外要求'))].join('\n\n');
            accept.hidden = !next.added.length;
        });
        const accept = button(transfer, '确认导入到本聊天', key + '-import', async () => {
            if (busy) return;
            if (!plan || plan.before !== library || plan.source !== json.value ||
                (preferences && preferences.read().version !== version)) {
                resetPreview();
                throw Error('导入内容或预设库已变化，请重新核对。');
            }
            await persist(plan.next, 'import');
        }, 'primary');
        json.oninput = resetPreview;
        resetPreview();
        name.oninput = text.oninput = changedEditor;
        select.onchange = () => choose(select.value);
        return {
            title, items, select: choose, id: () => selected, drawState, dirty: () => drafts.size > 0,
            dirtyShared: () => [...drafts.keys()].some(id => isShared(id) && item(id)),
            redraw() { const current = editing; draw(); edit(current); },
            checked() {
                if (!selected || selected === 'sample') return '';
                if (!item(selected)) throw Error('请重新选择' + title + '。');
                if (drafts.has(selected)) throw Error('请先保存或放弃所选' + title + '的修改。');
                return item(selected).text;
            },
        };
    }
    const writing = make('writing', '文风');
    const content = make('content', '内容风格');
    editors.push(writing, content);
    return {
        reload() {
            if (busy) throw Error('请等预设保存完成。');
            if (!preferences || preferences.read().version === version) return;
            if (editors.some(editor => editor.dirty()))
                throw Error('预设库已变化，请先保留或放弃本窗口的预设编辑。');
            readStore();
            notice.textContent = '已载入本聊天最新预设库。';
        },
        async remember(value) {
            if (!preferences) throw Error('本聊天无法保存创作设置。');
            if (busy) throw Error('预设正在保存，请稍后再试。');
            const next = { ...library, creative: value };
            busy = true;
            try {
                const result = await preferences.write(next, version);
                if (signal.aborted) return;
                version = result.version;
                library = next;
            } finally { busy = false; }
        },
        read: () => ({ writingId: writing.id(), contentId: content.id(), recentStyles: [...recent] }),
        load(settings) {
            recent = [...settings.recentStyles];
            writing.select(settings.writingId, false);
            content.select(settings.contentId, false);
        },
        verify({styleOnly = false} = {}) {
            if (busy) throw Error('预设正在保存，请稍后再试。');
            if (preferences && ((writing.id() && writing.id() !== 'sample') || (!styleOnly && content.id())) && preferences.read().version !== version)
                throw Error('预设已在别处修改，请在创作设置里点“载入本聊天设置”核对。');
            const result = { writing: writing.checked(), content: styleOnly ? '' : content.checked() };
            const used = [['writing', writing.id()], ['content', styleOnly ? '' : content.id()]]
                .filter(([, id]) => isShared(id));
            if (used.length) {
                const snapshot = shared;
                result.verifyShared = async caller => {
                    const current = await snapshot.api.read(caller);
                    caller.throwIfAborted();
                    // Changes to other presets must not invalidate an unrelated
                    // generation (in particular a writing-only conversion).
                    if (snapshot !== shared || current.version !== snapshot.version && used.some(([key, id]) => {
                        const before = snapshot.value[key].find(item => item.id === id);
                        const now = current.value?.[key]?.find(item => item.id === id);
                        return !now || now.name !== before.name || now.text !== before.text;
                    }))
                        throw Error('共用预设已变化，请在文风页刷新共用库并核对后重新生成。');
                };
            }
            return result;
        },
        busy: () => busy,
    };
}
