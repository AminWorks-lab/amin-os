// User-visible snapshots only. No source data, filenames or selection tokens
// enter the draft, scratch store, preset library or other windows.
const labels = {
    persona: '用户人设',
    'world-persona': '人设绑定书',
    character: '角色原卡',
    world: '本聊天绑定书',
    'world-global': '全局已启用书',
};

function copyRow(kind, row) {
    if (!row || ![row.id, row.source, row.title, row.text].every(v => typeof v === 'string' && v.trim())) {
        throw Error('资料格式无效，请重新读取。');
    }
    const result = { kind, id: row.id, source: row.source, title: row.title, text: row.text };
    if (kind === 'world-persona') {
        if (typeof row.binding !== 'string' || !row.binding) throw Error('未能核实人设绑定，请重新读取。');
        result.binding = row.binding;
    }
    return result;
}

function material(row) {
    return { title: labels[row.kind] + ' · ' + row.title, text: row.text };
}

export function combinedReference(progress, rows, host, active) {
    if (!rows.length) return progress;
    const selected = rows.map(row => copyRow(row.kind, row));
    const items = [...(progress?.items || []), ...selected.map(material)];
    const check = () => { active(); progress?.assertActive(); };
    async function verify(guard = check) {
        check();
        guard();
        // Read only the selected IDs from each explicitly chosen category.
        // Grouping keeps ten rows from the same book to one lookup.
        async function verifyGroup(kind) {
            const group = selected.filter(row => row.kind === kind);
            const current = await host.listSources(kind, group.map(row => row.id));
            check();
            guard();
            for (const row of group) {
                const matches = current.filter(item => item.id === row.id);
                if (matches.length !== 1 || JSON.stringify(copyRow(kind, matches[0])) !== JSON.stringify(row))
                    throw Error('所选' + labels[kind] + '已变化或移除，请重新选择。');
            }
        }
        const kinds = new Set(selected.map(row => row.kind));
        const personaBook = kinds.delete('world-persona');
        for (const kind of kinds) await verifyGroup(kind);
        if (progress) await progress.verify();
        guard();
        check();
        // The user could switch persona while other books or app references
        // are being re-read. Resolve the current binding as the final read.
        if (personaBook) await verifyGroup('world-persona');
    }
    return { items, assertActive: check, verify };
}

export function originalPicker({ add, button }, parent, { host, active, signal, changed, expanded = false }) {
    const chosen = new Map();
    const panel = add(parent, 'details', '', '', 'originals');
    panel.open = expanded;
    const heading = add(panel, 'summary');
    const body = add(panel, 'div', 'stack');
    add(body, 'span', 'muted', '点来源才读取当前原件。仅勾选的标题和正文用于下一次生成。原件不随楼层回退。');
    const controls = add(body, 'div', 'row');
    const chooser = add(body, 'div', 'row');
    const origin = new WeakMap();
    const info = add(body, 'span', 'muted', '', 'originals-status');
    info.setAttribute('role', 'status');
    const search = add(body, 'input', '', '', 'originals-filter');
    search.type = 'search';
    search.placeholder = '筛选标题、来源或正文';
    search.setAttribute('aria-label',search.placeholder);
    const list = add(body, 'div', 'stack');
    list.style.maxHeight = '20rem';
    list.style.overflow = 'auto';
    const selected = add(body, 'div', 'stack', '', 'originals-selected');
    let generation = 0, visible = [];
    function summary() {
        heading.textContent = '酒馆原件 · ' + (chosen.size ? '本次已选 ' + chosen.size + ' 项' : '仅本次参考');
        selected.replaceChildren();
        for (const [i,row] of [...chosen.values()].entries()) {
            const line = add(selected, 'div', 'row');
            add(line, 'span', 'stretch', material(row).title);
            button(line, '移除', 'original-remove-' + i, () => {
                chosen.delete(row.id);
                update();
                draw();
            }, 'quiet');
        }
        selected.hidden = !chosen.size;
    }
    function update() {
        summary();
        changed();
    }
    function draw() {
        list.replaceChildren();
        const query = search.value.trim().toLocaleLowerCase();
        for (const [i,row] of visible.entries()) {
            if (query && ![row.source, row.title, row.text].some(s => s.toLocaleLowerCase().includes(query))) continue;
            const box = add(list, 'div', 'panel stack');
            const label = add(box, 'label', 'check');
            const toggle = add(label, 'input', '', '', 'original-' + row.kind + '-' + i);
            toggle.type = 'checkbox';
            const picked = chosen.get(row.id);
            toggle.checked = !!picked;
            label.append(row.title);
            add(box, 'span', 'muted', row.source);
            const preview = add(box, 'details');
            add(preview, 'summary', '', '查看正文 · ' + row.text.length + ' 字符');
            const text = add(preview, 'div', '', row.text);
            text.style.whiteSpace = 'pre-wrap';
            text.style.overflowWrap = 'anywhere';
            toggle.onchange = () => {
                if (signal.aborted || !list.contains(toggle)) return;
                if (toggle.checked) chosen.set(row.id, row);
                else chosen.delete(row.id);
                update();
            };
        }
        if (query && !list.childElementCount) add(list,'span','muted','没有匹配的项目。');
    }
    function hideList() {
        visible = [];
        search.value = '';
        search.hidden = true;
        list.replaceChildren();
    }
    function offerBooks(kind, books) {
        chooser.hidden = false;
        const select = add(chooser, 'select', 'stretch', '', 'book-select');
        select.setAttribute('aria-label', '选择' + labels[kind]);
        add(select, 'option', '', '选择一本书（共 ' + books.length + ' 本）').value = '';
        for (const book of books) add(select, 'option', '', book.name).value = book.key;
        select.options[0].disabled = true;
        host.mountBookSearch?.(select);
        select.onchange = () => {
            const book = books.find(item => item.key === select.value);
            if (book && chooser.contains(select)) return load(kind, book);
        };
        button(chooser, '读取全部', 'books-all', () => {
            if (!chooser.contains(select)) return;
            select.value = '';
            return load(kind, null);
        }, 'quiet');
        info.textContent = '换书会保留已勾选的条目。';
    }
    async function load(kind, book) {
        if (signal.aborted) return;
        const request = ++generation, subset = !!book;
        hideList();
        info.textContent = '正在读取' + labels[kind] + '…';
        try {
            let items;
            if (book === undefined) {
                chooser.replaceChildren();
                chooser.hidden = true;
                if (kind.startsWith('world') && host.listSourceBooks) {
                    const books = await host.listSourceBooks(kind);
                    if (signal.aborted || request !== generation) return;
                    active();
                    if (books.length > 1) return offerBooks(kind, books);
                    if (!books.length) items = [];
                    else book = books[0];
                }
            }
            items ??= await (book ? host.listSources(kind, undefined, book.key) : host.listSources(kind));
            if (signal.aborted || request !== generation) return;
            active();
            visible = items.map(row => copyRow(kind, row));
            const ids = new Set(visible.map(row => row.id));
            if (ids.size !== visible.length) throw Error('项目编号重复，请检查原件。');
            if (book) for (const row of visible) origin.set(row, book.key);
            const stale = [...chosen.values()].filter(row => row.kind === kind &&
                (!subset || origin.get(row) === book.key || ids.has(row.id)) &&
                !visible.some(v => JSON.stringify(v) === JSON.stringify(row)));
            for (const row of stale) chosen.delete(row.id);
            if (stale.length) update();
            info.textContent = (book?.name || labels[kind]) + ' · ' + items.length + ' 项' +
                (stale.length ? '，已移除变化的项目，请重新勾选。' : '');
            search.hidden = !items.length;
            draw();
        } catch (error) {
            if (signal.aborted || request !== generation) return;
            try { active(); } catch { return; }
            hideList();
            info.textContent = error.message || '读取失败，请重试。';
        }
    }
    for (const [kind,label] of Object.entries(labels)) {
        button(controls, label, 'load-' + kind, () => load(kind), 'quiet');
    }
    function clear() {
        generation++;
        chosen.clear();
        chooser.replaceChildren();
        chooser.hidden = true;
        hideList();
        info.textContent = '';
        summary();
    }
    button(controls, '清空原件', 'originals-clear', () => { clear(); changed(); }, 'quiet');
    search.oninput = draw;
    clear();
    return {
        rows: () => [...chosen.values()],
        items: () => [...chosen.values()].map(material),
        restore(rows) {
            if (signal.aborted || chosen.size) return;
            active();
            for (const row of rows) chosen.set(row.id, row);
            update();
            draw();
        },
        clear,
    };
}
