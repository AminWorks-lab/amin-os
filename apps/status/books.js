const scopes = new Map([
    ['world', '聊天与角色绑定'],
    ['world-global', '全局已启用'],
    ['world-persona', '当前人设绑定'],
]);

function same(a, b) {
    return b && a.title === b.title && a.text === b.text && a.source === b.source && a.binding === b.binding;
}

export function mountBooks({ root, host, section, add, button, control, check, bind, show, active, invalidate, floor, extraOnly }) {
    const area = section(extraOnly ? '从全局世界书补选条目' : '选取世界书条目 · 仅本次请求', 'books', root);
    add(area, 'p', 'muted', '', extraOnly ? '这里只附加本次勾选的全局条目。' : '先选来源，再点书名查看条目。可跨书勾选，发送后清空选择。');
    const tabs = add(area, 'div', 'row');
    const shelf = add(area, 'div', 'row');
    const summary = add(area, 'div', 'stack');
    const page = add(area, 'div', 'stack');
    const selected = new Map();
    let token = 0, rows = [];

    function current(ticket) {
        if (token !== ticket || !active()) return false;
        floor?.assertActive?.();
        return true;
    }
    function render() {
        for (const { item, node } of rows) node.checked = selected.has(item.id);
        summary.replaceChildren();
        if (!selected.size) return;
        const bar = add(summary, 'div', 'row');
        add(bar, 'span', 'muted', 'book-count', '本次已选 ' + selected.size + ' 条');
        button(bar, '清空选择', 'books-clear', () => { invalidate(); clear(); }, 'quiet');
        const details = add(summary, 'details');
        add(details, 'summary', '', '', '核对与移除');
        const list = add(details, 'div', 'row');
        let i = 0;
        for (const [id, { kind, item }] of selected) {
            button(list, '移除 · ' + scopes.get(kind) + ' · ' + item.source + ' · ' + item.title,
                'book-remove-' + i++, () => {
                    invalidate();
                    selected.delete(id);
                    render();
                }, 'quiet');
        }
    }
    function clear() {
        selected.clear();
        render();
    }
    async function open(kind, book) {
        const ticket = ++token;
        rows = [];
        page.replaceChildren();
        add(page, 'strong', '', '', book.name);
        const items = await host.listSources(kind, undefined, book.key);
        if (!current(ticket)) return;
        if (!items.length) return add(page, 'span', 'muted', '', '本书暂无可选条目。');
        const filter = control(page, '筛选标题或正文', 'book-filter');
        const actions = add(page, 'div', 'row');
        const count = add(actions, 'span', 'muted', 'book-matches');
        const list = add(page, 'div', 'stack status-copy');
        rows = items.map((item, i) => {
            const entry = add(list, 'div', 'stack');
            const node = check(entry, item.title, 'book-entry-' + i, selected.has(item.id));
            const detail = add(entry, 'details');
            add(detail, 'summary', '', '', '查看原文 · ' + item.source);
            show(detail, item.text);
            bind(node, 'onchange', () => {
                invalidate();
                if (node.checked) selected.set(item.id, { kind, item });
                else selected.delete(item.id);
                render();
            });
            return { entry, item, node };
        });
        function search() {
            const query = filter.value.trim().toLowerCase();
            let n = 0;
            for (const { entry, item } of rows) {
                entry.hidden = !item.title.toLowerCase().includes(query) && !item.text.toLowerCase().includes(query);
                if (!entry.hidden) n++;
            }
            count.textContent = '匹配 ' + n + ' / ' + rows.length;
        }
        bind(filter, 'oninput', search);
        search();
        button(actions, '全选匹配项', 'book-all', () => {
            invalidate();
            for (const { entry, item } of rows) {
                if (!entry.hidden && !selected.has(item.id)) selected.set(item.id, { kind, item });
            }
            render();
        });
    }
    async function listBooks(kind) {
        const ticket = ++token;
        rows = [];
        page.replaceChildren();
        shelf.replaceChildren();
        if (!extraOnly) add(shelf, 'strong', '', '', scopes.get(kind));
        const books = await host.listSourceBooks(kind);
        if (!current(ticket)) return;
        if (!books.length) add(shelf, 'span', 'muted', '', '没有可用的世界书。');
        const choices = books.map((book, i) => button(shelf, book.name, (extraOnly ? 'global-' : '') + 'book-open-' + i, () => open(kind, book)));
        host.mountBookSearch?.(choices);
    }
    if (extraOnly) {
        const panel = area.parentElement;
        button(tabs, '刷新书目', 'books-world-global', () => listBooks('world-global'), 'quiet');
        bind(panel, 'ontoggle', () => {
            if (panel.open && !shelf.childElementCount) return listBooks('world-global');
        });
    } else {
        for (const [kind, label] of scopes) button(tabs, label, 'books-' + kind, () => listBooks(kind));
    }

    function snapshot(omit) {
        const picked = [...selected.values()].filter(({ item }) => !omit?.has(item.id));
        return {
            sources: picked.map(({ item }) => ({ title: (extraOnly ? '全局世界书' : item.source) + ' · ' + item.title, text: item.text })),
            async verify(assertActive) {
                for (const kind of scopes.keys()) {
                    const items = picked.filter(row => row.kind === kind).map(row => row.item);
                    if (!items.length) continue;
                    assertActive();
                    const fresh = await host.listSources(kind, items.map(item => item.id));
                    assertActive();
                    const byId = new Map(fresh.map(item => [item.id, item]));
                    if (fresh.length !== items.length || items.some(item => !same(item, byId.get(item.id)))) {
                        throw Error('世界书内容或绑定已变化，请移除旧选择并重新打开对应世界书。');
                    }
                }
            },
        };
    }
    return { snapshot, clear };
}
