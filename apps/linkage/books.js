const labels = { world: '本聊天绑定书', 'world-global': '全局已启用书' };
const same = (a,b) => a.id === b.id && a.title === b.title && a.text === b.text && a.source === b.source;

// Verification narrows the host query to IDs explicitly selected in this
// window. IDs cannot cause the host to open an unbound file.
export async function verifyWorld(host, selected, check) {
    check();
    for (const kind of new Set(selected.map(item => item.kind))) {
        const group = selected.filter(item => item.kind === kind);
        const rows = await host.listSources(kind, group.map(item => item.id));
        check();
        for (const item of group) {
            const current = rows.filter(row => row.id === item.id);
            if (current.length !== 1 || !same(current[0], item))
                throw Error('所选世界书条目已变化或停用，请重新选择。');
        }
    }
}

export function worldPicker(parent, ui, host, check, changed, { boundOnly = false } = {}) {
    const { add, run, flag } = ui;
    const chosen = new Map();
    if (!host.listSources) return { read: () => [], clear() {} };
    const panel = add(parent,'details','','stack','books');
    const summary = add(panel,'summary');
    add(panel,'small','仅在点击来源后读取当前启用的条目。勾选后只带入标题和正文，仅供本次核对，不改原件。','muted');
    const bar = add(panel,'div','','row');
    const chooser = add(panel,'div','','row');
    const origin = new WeakMap();
    const status = add(panel,'small','','muted','book-status');
    const search = add(panel,'input',undefined,'','book-filter');
    search.type = 'search';
    search.placeholder = '查标题、来源、正文';
    search.setAttribute('aria-label',search.placeholder);
    const list = add(panel,'div','','stack');
    list.style.maxHeight = '20rem';
    list.style.overflow = 'auto';
    const selected = add(panel,'div','','stack');
    let epoch = 0, rows = [];
    function reflect() {
        summary.textContent = '本次世界书 · 已选 ' + chosen.size + ' 项';
        selected.replaceChildren();
        for (const [i,item] of [...chosen.values()].entries()) {
            const row = add(selected,'div','','row');
            add(row,'span',item.title + ' · ' + item.source,'stretch');
            run(row,'book-remove-' + i,'移除',() => {
                chosen.delete(item.id);
                render();
                reflect();
                changed();
            },'quiet');
        }
    }
    function render() {
        list.replaceChildren();
        const needle = search.value.trim().toLocaleLowerCase();
        for (const [i,item] of rows.entries()) {
            if (![item.title,item.source,item.text].some(t => t.toLocaleLowerCase().includes(needle))) continue;
            const card = add(list,'div','','panel');
            const box = flag(card,'book-' + i,item.title,chosen.has(item.id));
            const detail = add(card,'details');
            add(detail,'summary',item.source + ' · ' + item.text.length + ' 字符');
            add(detail,'div',item.text).style.whiteSpace = 'pre-wrap';
            box.onchange = () => {
                if (!list.contains(box)) return;
                if (box.checked) chosen.set(item.id,item);
                else chosen.delete(item.id);
                reflect();
                changed();
            };
        }
    }
    function clear() {
        epoch++;
        chooser.replaceChildren();
        chooser.hidden = true;
        rows = [];
        search.value = '';
        search.hidden = true;
        status.textContent = '';
        chosen.clear();
        reflect();
        render();
    }
    function offerBooks(kind, books) {
        chooser.hidden = false;
        const select = add(chooser,'select',undefined,'stretch','book-select');
        select.setAttribute('aria-label', '选择' + labels[kind]);
        add(select,'option','选择一本书（共 ' + books.length + ' 本）').value = '';
        for (const book of books) add(select,'option',book.name).value = book.key;
        select.options[0].disabled = true;
        host.mountBookSearch?.(select);
        select.onchange = () => {
            const book = books.find(item => item.key === select.value);
            if (book && chooser.contains(select)) return load(kind, book);
        };
        run(chooser,'books-all','读取全部',() => {
            if (!chooser.contains(select)) return;
            select.value = '';
            return load(kind, null);
        },'quiet');
        status.textContent = '换书会保留已勾选的条目。';
    }
    async function load(kind, book) {
        const request = ++epoch, subset = !!book;
        try {
            check();
            status.textContent = '正在读取…';
            rows = [];
            search.value = '';
            search.hidden = true;
            render();
            let items;
            if (book === undefined) {
                chooser.replaceChildren();
                chooser.hidden = true;
                if (host.listSourceBooks) {
                    const books = await host.listSourceBooks(kind);
                    if (request !== epoch) return;
                    check();
                    if (books.length > 1) return offerBooks(kind, books);
                    if (!books.length) items = [];
                    else book = books[0];
                }
            }
            items ??= await (book ? host.listSources(kind, undefined, book.key) : host.listSources(kind));
            if (request !== epoch) return;
            check();
            const seen = new Set();
            rows = items.map(({id,title,text,source}) => {
                if (![id,title,text,source].every(v=>typeof v === 'string' && v.trim()) || seen.has(id))
                    throw Error('世界书编号重复或内容异常。');
                seen.add(id);
                return {kind,id,title,text,source};
            });
            if (book) for (const row of rows) origin.set(row, book.key);
            let stale = 0;
            for (const [id,item] of chosen) {
                if (item.kind === kind && (!subset || origin.get(item) === book.key || seen.has(id)) &&
                    !rows.some(row => same(row,item))) {
                    chosen.delete(id);
                    stale++;
                }
            }
            search.hidden = !rows.length;
            status.textContent = (book?.name || labels[kind]) + ' · ' + rows.length + ' 项' +
                (stale ? '，已移除 ' + stale + ' 个失效选择。' : '');
            reflect();
            render();
            if (stale) changed();
        } catch (error) {
            if (request !== epoch || panel.isConnected === false) return;
            try { check(); } catch { return; }
            status.textContent = error.message;
        }
    }
    for (const [kind,label] of Object.entries(labels)) {
        if (boundOnly && kind !== 'world') continue;
        run(bar,'load-' + kind,label,() => load(kind),'quiet');
    }
    run(bar,'books-clear','全部移除',() => { clear(); changed(); },'quiet');
    search.oninput = render;
    clear();
    return { clear, read: () => [...chosen.values()] };
}
