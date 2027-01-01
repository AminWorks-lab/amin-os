import { ensure, object, packageId } from '../core/guard.js';

// A draft survives synchronous redraws of the link tab, not a session switch.
const drafts = new WeakMap();
const normalize = value => value.trim().normalize('NFKC').toLowerCase();
const exact = (row, keys) => object(row) && Reflect.ownKeys(row).length === keys.length &&
    keys.every(key => Object.hasOwn(row, key));
const array = value => Array.isArray(value) && Reflect.ownKeys(value).length === value.length + 1 &&
    Array.from(value).every(item => item !== undefined);

function validate(value) {
    ensure(exact(value, ['items']) && array(value.items) && value.items.length <= 30,
        'BAD_LIBRARY', '来源清单格式异常或超过 30 份。');
    const names = new Set();
    for (const item of value.items) {
        ensure(exact(item, ['name', 'apps']) && typeof item.name === 'string' &&
            item.name.trim() && item.name.length <= 40 && !/[\p{Cc}\u2028\u2029]/u.test(item.name) &&
            !names.has(normalize(item.name)), 'BAD_LIBRARY', '请使用 1 至 40 字、不重复的单行清单名称。');
        names.add(normalize(item.name));
        ensure(array(item.apps) && item.apps.length && item.apps.every(packageId) &&
            new Set(item.apps).size === item.apps.length, 'BAD_LIBRARY', '清单仅能包含不重复的来源应用编号。');
    }
}

function status(item) {
    if (!item) return '目录缺失';
    if (!item.promptSource) return '不支持正文提示';
    if (!item.installed) return '未安装';
    if (!item.compatible) return '版本不兼容';
    if (!item.enabled) return '已停用';
    return item.promptEnabled ? '已开启' : '未开启';
}

export function promptPresets(ui, parent, { items, session, signal, report }) {
    const { element, label, box, button } = ui;
    const api = session.promptPresets;
    const panel = element('details');
    panel.dataset.testid = 'prompt-library';
    const summary = element('summary', '', '跨聊天复用来源清单');
    const body = box('stack'), library = box('stack'), choices = box('stack'), tools = box('row');
    const notice = element('div', 'muted');
    notice.dataset.testid = 'prompt-library-notice';
    notice.setAttribute('role', 'status');
    const counts = label('', 'muted');
    counts.dataset.testid = 'prompt-library-counts';
    const draft = drafts.get(session) ?? { apps: new Set(), name: '', open: false };
    drafts.set(session, draft);
    let catalog = new Map(items.map(item => [item.id, item]));
    const title = id => catalog.get(id)?.name ?? id;
    const describe = apps => apps.map(id => title(id) + ' · ' + status(catalog.get(id))).join('\n');
    const alive = () => panel.isConnected && !signal.aborted;
    let busy = false, loaded;
    function message(text, error = false) {
        notice.textContent = text;
        notice.className = error ? 'notice error' : 'muted';
    }
    async function run(action) {
        if (busy || !alive()) return;
        busy = true;
        body.inert = true;
        message('');
        try { await action(); }
        catch (error) {
            if (!alive()) return;
            if (error.code === 'CONFLICT') { loaded = null; renderLibrary(); }
            message(error.message, true);
        } finally { busy = false; body.inert = false; }
    }
    const action = (id, text, fn, cls = 'quiet') =>
        button('prompt-library-' + id, text, () => run(fn), cls);
    const name = element('input');
    name.dataset.testid = 'prompt-library-name';
    name.type = 'text';
    name.maxLength = 40;
    name.autocomplete = 'off';
    name.placeholder = '例如：日常写作';
    name.value = draft.name;
    name.oninput = () => { if (!busy && alive()) draft.name = name.value; };
    const save = action('save', '保存清单', () => write());
    function renderLibrary() {
        library.replaceChildren();
        if (!api) {
            library.append(label('当前账号无法识别，仍可手动勾选本聊天的来源。跨聊天清单暂不可用。', 'muted'));
            return;
        }
        save.disabled = !loaded || !draft.apps.size;
        const row = box('row');
        const refresh = action('refresh', '刷新清单', load);
        if (loaded?.items.length) {
            const select = element('select', 'stretch');
            select.dataset.testid = 'prompt-library-select';
            select.setAttribute('aria-label', '已保存的来源清单');
            for (const item of loaded.items) {
                const option = element('option', '', item.name + ' · ' + item.apps.length + ' 项');
                option.value = item.name;
                option.selected = item.name === draft.name;
                select.append(option);
            }
            const selected = () => loaded.items[select.selectedIndex];
            row.append(select, action('load', '载入草稿', () => {
                const item = selected();
                name.value = draft.name = item.name;
                draft.apps = new Set(item.apps);
                renderChoices();
                message('已载入「' + item.name + '」，本聊天的开关尚未改变。');
            }), action('delete', '删除', () => write(selected())));
        } else row.append(label(loaded ? '尚未保存来源清单。' : '请读取清单后再保存。', 'muted stretch'));
        row.append(refresh);
        library.append(row);
    }
    async function load() {
        loaded = null;
        renderLibrary();
        const result = await api.read(signal);
        if (!alive()) return;
        ensure(typeof result?.version === 'string' && (result.value === null ? !result.version : !!result.version),
            'BAD_LIBRARY', '无法核对来源清单版本，已停止写入。');
        const value = result.value === null ? { items: [] } : result.value;
        validate(value);
        loaded = { version: result.version, items: structuredClone(value.items) };
        renderLibrary();
    }
    async function write(remove) {
        if (!loaded) return;
        const { version, items: previous } = loaded;
        const item = remove ?? { name: name.value.trim(), apps: [...draft.apps] };
        const old = previous.find(entry => normalize(entry.name) === normalize(item.name));
        const next = previous.filter(entry => entry !== old);
        if (!remove) next.unshift(item);
        validate({ items: next });
        const verb = remove ? '删除' : old ? '覆盖' : '保存';
        const yes = await api.confirm({
            title: verb + '来源清单「' + item.name + '」？',
            description: remove ? '同账号的其他聊天也将看不到这份清单。各聊天已开启的来源保持不变。' :
                '同账号其他聊天可见清单名称和应用列表。请勿在名称中填写私人资料或凭据。不会复制聊天内容、模型设置或授权。',
            preview: old && !remove ? '原清单\n' + describe(old.apps) + '\n\n新清单\n' + describe(item.apps) : describe(item.apps),
            accept: verb + '清单', dangerous: !!old, signal,
        });
        if (yes !== true || !alive()) return;
        const result = await api.write({ items: next }, version, signal);
        if (!alive()) return;
        ensure(typeof result?.version === 'string' && result.version && result.version !== version,
            'BAD_LIBRARY', '未能确认清单版本，请刷新后核对。');
        loaded = { version: result.version, items: next };
        if (!remove) name.value = draft.name = item.name;
        else if (draft.name === remove.name) name.value = draft.name = '';
        renderLibrary();
        message('已' + verb + '「' + item.name + '」。本聊天的开关保持不变。');
    }
    function pending() {
        return [...draft.apps].filter(id => status(catalog.get(id)) === '未开启');
    }
    const apply = action('apply', '预览并开启', async () => {
        const ids = pending();
        if (!ids.length) return;
        const done = await session.enablePrompts(ids, signal);
        if (!done || signal.aborted) return;
        report({ text: '已在本聊天新增 ' + ids.length + ' 个正文提示来源。' });
        if (!alive()) return;
        catalog = new Map(session.snapshot().apps.map(item => [item.id, item]));
        renderChoices();
    }, 'primary');
    function compare() {
        const add = pending().length;
        const on = [...draft.apps].filter(id => status(catalog.get(id)) === '已开启').length;
        counts.textContent = '已选 ' + draft.apps.size + ' 项 · 已开启 ' + on + ' · 可新增 ' + add +
            ' · 暂不可用 ' + (draft.apps.size - add - on);
        apply.disabled = !add;
        save.disabled = !loaded || !draft.apps.size;
    }
    function renderChoices() {
        choices.replaceChildren();
        const ids = new Set([...catalog.values()].filter(item => item.promptSource).map(item => item.id));
        for (const id of draft.apps) ids.add(id);
        for (const id of ids) {
            const row = element('label', 'check'), input = element('input');
            input.type = 'checkbox';
            input.dataset.testid = 'prompt-library-app-' + id;
            input.checked = draft.apps.has(id);
            input.onchange = () => {
                if (busy || !alive() || !choices.contains(input)) return;
                if (input.checked) draft.apps.add(id);
                else draft.apps.delete(id);
                compare();
                message('');
            };
            row.append(input, label(title(id), 'stretch'), label(status(catalog.get(id)), 'muted'));
            choices.append(row);
        }
        compare();
    }
    tools.append(action('current', '选用本聊天已开启项', () => {
        draft.apps = new Set([...catalog.values()].filter(item => status(item) === '已开启').map(item => item.id));
        renderChoices();
    }), action('clear', '清空勾选', () => { draft.apps.clear(); renderChoices(); }));
    body.append(label('载入和勾选只修改草稿。核对后仅新增本聊天可用的来源，未勾选的开关保持原样。', 'muted'),
        library, tools, choices, counts, apply);
    if (api) {
        const field = element('label', 'field', '清单名称 · 同名保存会先询问是否覆盖');
        field.append(name);
        body.append(field, save);
    }
    body.append(notice);
    panel.append(summary, body);
    parent.append(panel);
    renderLibrary();
    renderChoices();
    panel.ontoggle = () => {
        if (!alive()) return;
        draft.open = panel.open;
        if (panel.open && api && !loaded) void run(load);
    };
    panel.open = draft.open;
}
