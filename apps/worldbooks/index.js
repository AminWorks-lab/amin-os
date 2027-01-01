import { manager, editBook, filterRows, parseShare, share, rules } from './model.js';

const flag = value => value === null ? '保持' : value ? '开' : '关';
const modes = [['keep', '保持原状'], ['on', '开启'], ['off', '关闭']];
const mode = value => value === null ? 'keep' : value ? 'on' : 'off';
const bool = value => value === 'keep' ? null : value === 'on';

export function activate(ctx) {
    const model = manager(ctx);
    let cleanup;
    return {
        mount(root) {
            cleanup?.();
            cleanup = mount(root, ctx, model);
            return cleanup;
        },
        dispose() { cleanup?.(); },
    };
}

function mount(root, ctx, model) {
    const doc = root.ownerDocument;
    const host = ctx.host.worldbooks;
    const view = new AbortController();
    const active = () => { view.signal.throwIfAborted(); ctx.assertActive(); };
    const ask = text => doc.defaultView.confirm(text);
    const selected = new Set();
    let draft = ctx.scratch.draft?.value ?? model.snapshot().profiles[0] ?? { name: '常用组合', books: [] };
    let catalog, book, busy = false, limit = 40;
    function add(parent, tag, text = '', cls = '', id) {
        const node = doc.createElement(tag);
        node.className = cls;
        node.textContent = text;
        if (id) node.dataset.testid = 'worldbooks-' + id;
        parent.append(node);
        return node;
    }
    const box = (parent, cls = 'stack') => add(parent, 'div', '', cls);
    function button(parent, text, fn, id, style = 'quiet') {
        const el = add(parent, 'button', text, style, id);
        el.type = 'button';
        el.onclick = () => run(fn);
        return el;
    }
    function input(parent, title, id) {
        const node = add(add(parent, 'label', title, 'field'), 'input', '', '', id);
        node.type = 'text';
        return node;
    }
    function select(parent, title, pairs, id) {
        const node = add(add(parent, 'label', title, 'field'), 'select', '', '', id);
        for (const [value, label] of pairs) add(node, 'option', label).value = value;
        return node;
    }
    const page = box(root);
    const notice = add(page, 'div', '', 'notice', 'notice');
    notice.setAttribute('role', 'status');
    const body = box(page);
    async function run(fn) {
        if (busy || view.signal.aborted) return;
        busy = body.inert = true;
        notice.textContent = '处理中…';
        notice.classList.remove('error');
        try {
            active();
            const result = await fn();
            active();
            notice.textContent = typeof result === 'string' ? result : '';
        } catch (e) {
            if (view.signal.aborted) return;
            notice.classList.add('error');
            notice.textContent = e.message + (model.snapshot().held.length ? ' 接管记录仍在，请核对原件。' : '');
            notice.scrollIntoView?.({ block: 'nearest' });
        } finally {
            busy = body.inert = false;
            if (!view.signal.aborted) drawSummary();
        }
    }
    function mark() {
        comparison.textContent = '';
        ctx.scratch.draft = { dirty: true, value: draft };
        dirty.textContent = '未保存';
    }
    function load(next, modified) {
        if (ctx.scratch.draft && !ask('替换当前未保存的组合？')) return;
        draft = structuredClone(next);
        comparison.textContent = '';
        name.value = draft.name;
        restoreChecks();
        if (modified) mark();
        else delete ctx.scratch.draft;
        drawEntries();
    }
    const name = input(body, '本聊天的组合名称', 'name');
    name.value = draft.name;
    name.oninput = () => { draft.name = name.value; mark(); };
    const actions = box(body, 'row');
    button(actions, '保存组合', async () => {
        if (model.snapshot().profiles.some(p => p.name === draft.name) && !ask('覆盖本聊天中的同名组合？')) return;
        await model.save(draft);
        active();
        delete ctx.scratch.draft;
        return '已保存到本聊天，未修改原件。';
    }, 'save', 'primary');
    button(actions, '新建', () => load({ name: '', books: [] }, true), 'new');
    const dirty = add(actions, 'span', '', 'muted');
    const saved = add(body, 'details');
    add(saved, 'summary', '切换与分享组合');
    const profiles = box(saved);
    add(saved, 'p', '分享内容包括组合名、书名、条目编号和开关，不含正文、授权或接管记录。导入后请核对同名书。', 'muted');
    const transfer = add(saved, 'textarea', '', '', 'transfer');
    transfer.rows = 4;
    transfer.setAttribute('aria-label', '组合副本');
    const shareRow = box(saved, 'row');
    button(shareRow, '生成可复制副本', () => {
        transfer.value = share(draft);
        queueMicrotask(() => { if (!view.signal.aborted) transfer.select(); });
    }, 'share');
    button(shareRow, '导入为草稿', () => load(parseShare(transfer.value), true), 'import');
    const summary = box(body, 'panel stack');
    const comparison = add(body, 'div', '', 'muted', 'comparison');
    comparison.style.whiteSpace = 'pre-wrap';
    const journal = add(body, 'details');
    const journalTitle = add(journal, 'summary');
    const history = box(journal);
    const browser = box(body, 'panel stack');
    const info = add(browser, 'div', '', 'muted', 'availability');
    const range = select(browser, '显示范围', [['all', '全部可见'], ['bound', '当前绑定'], ['global', '全局启用'],
        ['other', '其他书'], ['plan', '当前组合']], 'range');
    const find = input(browser, '搜索书名或绑定来源', 'search');
    const choices = select(browser, '选择要查看的书', [], 'book');
    const browse = box(browser, 'row');
    button(browse, '打开所选书', async () => {
        if (!choices.value) throw Error('当前范围没有可打开的书。');
        const data = await host.read(choices.value);
        active();
        book = data;
        restoreChecks();
        query.value = '';
        filter.value = 'all';
        limit = 40;
        drawEntries();
    }, 'open', 'primary');
    button(browse, '刷新目录', refresh, 'reload');
    range.onchange = find.oninput = drawChoices;
    const editor = box(body);
    const heading = add(editor, 'strong');
    const global = select(editor, '组合中的全局开关', modes, 'global');
    global.onchange = () => run(() => edit(undefined, selected, bool(global.value)));
    const query = input(editor, '搜索本书标题、编号、关键词或正文', 'query');
    const filter = select(editor, '显示条目', [['all', '全部条目'], ['on', '原件开启'], ['off', '原件关闭'], ['picked', '仅勾选']], 'filter');
    filter.onchange = query.oninput = () => { limit = 40; drawEntries(); };
    const count = add(editor, 'span', '', 'muted', 'count');
    const bulk = box(editor, 'row');
    const list = box(editor);
    function drawChoices() {
        const previous = choices.value;
        choices.replaceChildren();
        const needle = find.value.trim().toLocaleLowerCase();
        for (const item of catalog?.books ?? []) {
            const label = [item.name, ...item.sources, item.global ? '全局' : ''].filter(Boolean).join(' · ');
            if (!label.toLocaleLowerCase().includes(needle)) continue;
            if (range.value === 'bound' && !item.sources.length || range.value === 'global' && !item.global ||
                range.value === 'other' && (item.sources.length || item.global !== false) ||
                range.value === 'plan' && !draft.books.some(b => b.key === item.key)) continue;
            add(choices, 'option', label).value = item.key;
            if (item.key === previous) choices.value = previous;
        }
        if (!choices.options.length) add(choices, 'option', '当前范围没有可见书').value = '';
    }
    async function refresh() {
        comparison.textContent = '';
        const next = await host.list();
        active();
        catalog = next;
        book = undefined;
        selected.clear();
        info.textContent = [
            catalog.group ? '群聊仅查看与编辑组合，不代选角色。' : catalog.writable ? '每次修改原件都需要确认。' :
                '宿主缺少可核验的条件写入，原件只读。可保存、分享本聊天组合。',
            !catalog.complete && '未提供完整书目。', !catalog.globalsKnown && '全局状态未知。',
        ].filter(Boolean).join(' ');
        drawChoices();
        drawEntries();
    }
    function restoreChecks() {
        selected.clear();
        const cfg = draft.books.find(b => b.key === book?.key);
        if (!cfg?.picked || cfg.id && cfg.id !== book.id) return;
        const available = new Set(book.rows.map(row => row.uid));
        for (const uid of cfg.picked) if (available.has(uid)) selected.add(uid);
    }
    function edit(action, ids, next = draft.books.find(b => b.key === book.key)?.global ?? null) {
        draft.books = editBook(draft, book, next, ids, action, selected);
        mark();
        drawEntries();
    }
    function drawEntries() {
        editor.hidden = !book;
        if (!book) return;
        const cfg = draft.books.find(b => b.key === book.key);
        const desired = new Map(cfg?.entries.map(e => [e.uid, e.enabled]));
        heading.textContent = book.name + (book.embedded ? ' · 卡内只读' : ' · 全局' + (book.global === null ? '未知' : flag(book.global)));
        global.disabled = book.embedded;
        global.value = mode(cfg?.global ?? null);
        const rows = filterRows(book.rows, query.value, filter.value, selected);
        const hidden = selected.size - rows.filter(row => selected.has(row.uid)).length;
        count.textContent = '匹配 ' + rows.length + ' / ' + book.rows.length + ' · 勾选 ' + selected.size + '，其中筛掉 ' + hidden +
            '。勾选保存到本聊天，仅用于批量操作。';
        bulk.replaceChildren();
        bulk.hidden = book.embedded;
        button(bulk, '勾选全部匹配', () => { rows.forEach(r => selected.add(r.uid)); edit(); }, 'pick');
        button(bulk, '清空勾选', () => { selected.clear(); edit(); }, 'unpick');
        for (const [action, label] of modes) {
            button(bulk, '勾选项' + label, () => edit(bool(action), selected), 'batch-' + action).disabled = !selected.size;
        }
        for (const [action, label] of [...modes, ['only', '仅开启勾选项']]) {
            button(bulk, '整书' + label, () => {
                if (!ask('对《' + book.name + '》全部 ' + book.rows.length + ' 项执行“' + label +
                    '”，包含筛掉的 ' + (book.rows.length - rows.length) + ' 项。仅改组合，继续？')) return;
                if (action === 'only') edit('only', selected);
                else edit(bool(action), new Set(book.rows.map(r => r.uid)));
            }, 'all-' + action).disabled = action === 'only' && !selected.size;
        }
        list.replaceChildren();
        for (const row of rows.slice(0, limit)) {
            const item = box(list, 'panel stack');
            const label = add(item, 'label', '', 'check');
            if (!book.embedded) {
                const check = add(label, 'input', '', '', 'pick-' + row.uid);
                check.type = 'checkbox';
                check.checked = selected.has(row.uid);
                check.onchange = () => run(() => { if (check.checked) selected.add(row.uid); else selected.delete(row.uid); edit(); });
            }
            add(label, 'span', '#' + row.uid + ' ' + row.title + ' · 原件' + flag(row.enabled), 'muted');
            if (!book.embedded) {
                const setting = select(item, '组合', modes, 'mode-' + row.uid);
                setting.value = mode(desired.get(row.uid) ?? null);
                setting.onchange = () => run(() => edit(bool(setting.value), [row.uid]));
            }
            const detail = add(item, 'details');
            add(detail, 'summary', '关键词与正文');
            add(detail, 'p', row.keys, 'muted');
            add(detail, 'p', row.text, 'muted').style.whiteSpace = 'pre-wrap';
        }
        if (rows.length > limit) button(list, '继续显示', () => { limit += 40; drawEntries(); }, 'more');
    }
    async function execute(input, index) {
        const message = await model.change(input, view.signal, index);
        active();
        if (message.startsWith('已取消')) return message;
        await refresh();
        return message;
    }
    function drawSummary() {
        const data = model.snapshot();
        dirty.textContent = ctx.scratch.draft ? '未保存' : '';
        profiles.replaceChildren();
        for (const p of data.profiles) {
            const row = box(profiles, 'row');
            button(row, p.name + ' · ' + p.books.length + ' 本', () => load(p, false));
            button(row, '删除', () => { if (ask('删除组合“' + p.name + '”？原件及接管记录不变。')) return model.remove(p.name); });
        }
        summary.replaceChildren();
        add(summary, 'strong', '组合范围 · ' + draft.books.length + ' 本');
        if (!draft.books.length) add(summary, 'span', '打开一本书后设置开关。筛选与勾选不会修改原件。', 'muted');
        for (const item of draft.books) {
            const row = box(summary, 'row');
            add(row, 'span', item.name + ' · 全局' + flag(item.global) + ' · ' + item.entries.length + ' 项', 'muted');
            button(row, '移除', () => { draft.books = draft.books.filter(b => b !== item); restoreChecks(); mark(); drawEntries(); });
            const detail = add(summary, 'details');
            add(detail, 'summary', '核对条目编号');
            add(detail, 'p', item.entries.map(e => '#' + e.uid + ' ' + flag(e.enabled)).join('、') || '全部保持', 'muted');
        }
        if (draft.books.length) button(summary, '只读核对原件差异', async () => {
            comparison.textContent = '';
            const plan = rules(draft);
            if (!plan.length) return '尚未指定任何开关。';
            const lines = await host.preview(plan);
            active();
            comparison.textContent = lines.length ? ['核对时的差异 · 未修改原件', ...lines].join('\n') : '核对时没有开关差异。';
        }, 'compare');
        if (catalog?.writable) {
            const row = box(summary, 'row');
            button(row, '预览并临时接管', () => execute(draft), 'apply', 'primary').disabled =
                data.paused || !!data.held.length || !draft.books.length;
            button(row, data.paused ? '恢复手动应用' : '暂停应用', model.pause, 'pause');
            add(summary, 'p', '暂停只阻止新接管。切换聊天或卸载前请手动撤回。', 'muted');
        }
        journalTitle.textContent = '接管记录 ' + data.held.length + ' · 操作日志';
        history.replaceChildren();
        if (data.held.length) {
            add(summary, 'div', '仍有 ' + data.held.length + ' 项待处理。关闭、卸载或清除应用资料不会恢复原件。', 'notice error');
            if (catalog?.writable) button(history, '预览并撤回全部', () => execute(null), 'withdraw');
        }
        data.held.forEach((record, i) => {
            const row = box(history, 'row');
            add(row, 'span', record.label + ' · ' + flag(record.before) + ' → ' + flag(record.after) +
                (record.receipt ? ' · 已读回' : ' · 待核对'), 'muted');
            if (catalog?.writable) button(row, '撤回', () => execute(null, i), 'withdraw-' + i);
            button(row, '保留现状', () => {
                if (ask('解除此项接管并永久保留原件当前状态？此操作只删除撤回记录，无法再从这里恢复。')) return model.keep(i);
            }, 'keep-' + i);
        });
        for (const event of data.log) add(history, 'div', new Date(event.at).toLocaleString() + ' · ' + event.detail, 'muted');
        drawChoices();
    }
    function close() {
        if (view.signal.aborted) return;
        view.abort();
        ctx.signal.removeEventListener('abort', close);
        page.remove();
    }
    ctx.signal.addEventListener('abort', close, { once: true });
    editor.hidden = true;
    void run(refresh);
    return close;
}
