// Keep the checked directory and reviewed entries inside this one editor.
// Loading a directory may read the active card and persona, never a book body.
const linked = book => book.labels.some(label => ['主书', '附加', '卡内'].includes(label));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const normalized = text => text.normalize('NFKC').trim().toLowerCase();
const unique = items => items.length === 1 ? items[0].item.title : '';

export function mountMaterials({ root, host, add, button, check, control, bind, show,
    active, floor, invalidate, names }) {
    const area = add(root, 'section', 'status-materials stack', 'materials');
    const line = add(area, 'div', 'row');
    const count = add(line, 'strong', 'stretch', 'materials-count', '设定资料');
    const toggle = button(line, '清空', 'materials-toggle', () => {
        invalidate();
        const clear = selected().length > 0;
        for (const row of rows) {
            row.box.checked = !clear && row.recommended;
            row.reset?.();
        }
        update();
    }, 'quiet');
    button(line, '重读', 'materials-reload', () => { invalidate(); return load(); }, 'quiet', '重读当前角色、用户和绑定书目');
    const content = add(area, 'div', 'stack status-material-list');
    let ready, failure, directory, epoch = 0, rows = [];
    const selected = kind => rows.filter(row => (!kind || row.kind === kind) && row.box.checked);
    function update() {
        const n = selected().length;
        count.textContent = '设定资料 · ' + n + ' 项';
        toggle.textContent = n ? '清空' : '恢复默认';
        toggle.setAttribute('aria-label', n ? '取消所有设定资料' : '恢复设定资料的默认勾选');
        toggle.disabled = rows.length === 0;
        names(unique(selected('character')), unique(selected('persona')));
    }
    function profile(kind, item, i, title, prior) {
        const key = 'default-' + kind + '-' + i;
        const group = add(content, 'div', 'stack');
        const line = add(group, 'div', 'row');
        const box = check(line, title + ' · ' + item.title, key, prior ? prior.box.checked : true);
        const body = show(group, item.text, key + '-body');
        body.hidden = true;
        const inspect = button(line, '查看', key + '-open', () => {
            body.hidden = !body.hidden;
            inspect.textContent = body.hidden ? '查看' : '收起';
            inspect.setAttribute('aria-expanded', String(!body.hidden));
        }, 'quiet', '查看' + title + ' · ' + item.title);
        inspect.setAttribute('aria-expanded', 'false');
        rows.push({ box, kind, item, recommended: true });
        bind(box, 'onchange', () => { invalidate(); update(); });
    }

    function book(parent, item, i, prior) {
        const group = add(parent, 'div', 'stack');
        const line = add(group, 'div', 'row');
        const key = 'default-book-' + i;
        const recommended = linked(item);
        const title = recommended ? '角色世界书' : item.labels.includes('本聊天') ? '聊天世界书' : '用户世界书';
        const box = check(line, title, key, prior ? prior.box.checked : recommended);
        box.setAttribute('aria-label', title + ' · ' + item.name);
        const open = button(line, item.name + ' ▾', key + '-open', inspect, 'quiet stretch', item.name);
        open.title = item.labels.join('、') + ' · 选择条目';
        open.setAttribute('aria-expanded', 'false');
        const summary = add(line, 'span', 'muted', key + '-count');
        const detail = add(group, 'div', 'stack status-book-detail', key + '-detail');
        detail.hidden = true;
        const row = { box, group, kind: 'book', item, recommended, reset, read, chosen, loaded: () => !!items || !!pending };
        rows.push(row);
        let items, pending, parts = [], subset = prior?.subset?.();
        row.subset = () => subset && new Set(subset);
        // After an explicit reload a partial selection remains partial. Never
        // silently turn it into a selection of the entire updated book.
        async function read() {
            if (items) return items;
            if (!pending) pending = host.listSources(item.kind, undefined, item.key);
            try {
                const result = await pending;
                if (!active() || !rows.includes(row)) throw Error('书目已更新。');
                floor?.assertActive?.();
                return items = result;
            } catch (error) {
                throw Error('《' + item.name + '》读取失败。' + error.message + ' 可取消勾选后继续。');
            } finally { pending = null; }
        }
        function chosen(list) { return subset ? list.filter(entry => subset.has(entry.id)) : list; }
        function paint() {
            box.indeterminate = !!(box.checked && subset);
            summary.textContent = subset ? '选了 ' + subset.size + ' 条' : box.checked ? '全部启用项' : '不使用';
            for (const part of parts) part.node.checked = box.checked && (!subset || subset.has(part.item.id));
        }
        function reset() { subset = undefined; paint(); }
        bind(box, 'onchange', () => { invalidate(); reset(); update(); });
        function change() {
            invalidate();
            const checked = parts.filter(part => part.node.checked);
            box.checked = checked.length > 0;
            subset = !box.checked || checked.length === parts.length ? undefined : new Set(checked.map(part => part.item.id));
            paint();
            update();
        }
        async function inspect() {
            detail.hidden = !detail.hidden;
            open.setAttribute('aria-expanded', String(!detail.hidden));
            if (detail.hidden || parts.length) return;
            open.disabled = true;
            detail.replaceChildren();
            add(detail, 'span', 'muted', '', '正在读取…');
            try {
                const list = await read();
                if (!active() || !rows.includes(row)) return;
                detail.replaceChildren();
                if (!list.length) return add(detail, 'span', 'muted', '', '没有可用的已启用条目。');
                const filter = control(detail, '筛选条目', key + '-search');
                filter.type = 'search';
                const actions = add(detail, 'div', 'row');
                const counter = add(actions, 'span', 'muted stretch', key + '-matches');
                for (const select of [true, false]) button(actions, select ? '全选匹配' : '取消匹配',
                    key + (select ? '-all' : '-none'), () => {
                        for (const part of parts) if (!part.entry.hidden) part.node.checked = select;
                        change();
                    }, 'quiet');
                const entries = add(detail, 'div', 'stack status-copy');
                parts = list.map((entry, n) => {
                    const group = add(entries, 'div', 'stack');
                    const node = check(group, entry.title, key + '-entry-' + n);
                    const more = add(group, 'details');
                    add(more, 'summary', '', '', '查看原文');
                    show(more, entry.text);
                    bind(node, 'onchange', change);
                    return { item: entry, entry: group, node };
                });
                function filterEntries() {
                    const query = normalized(filter.value);
                    let total = 0;
                    for (const part of parts) {
                        part.entry.hidden = !!query && !normalized(part.item.title + '\n' + part.item.text).includes(query);
                        if (!part.entry.hidden) total++;
                    }
                    counter.textContent = '匹配 ' + total + ' / ' + list.length;
                }
                bind(filter, 'oninput', filterEntries);
                filterEntries();
                paint();
            } catch (error) {
                if (!active() || !rows.includes(row)) return;
                detail.replaceChildren();
                add(detail, 'p', 'notice error', '', error.message);
                button(detail, '重试', key + '-retry', () => { detail.hidden = true; return inspect(); });
            } finally { open.disabled = false; }
        }
        paint();
    }
    function load() {
        const token = ++epoch, old = rows;
        const prior = (kind, key) => old.find(row => row.kind === kind && (row.item.id ?? row.item.key) === key);
        content.inert = toggle.disabled = true;
        count.textContent = '正在读取资料…';
        ready = (async () => {
            try {
                const dir = await host.statusContext();
                if (!active() || token !== epoch) return;
                floor?.assertActive?.();
                directory = dir;
                rows = [];
                content.replaceChildren();
                failure = null;
                for (const warning of dir.notices ?? []) add(content, 'p', 'notice', '', warning);
                dir.characters.forEach((item, i) => profile('character', item, i, '角色资料', prior('character', item.id)));
                dir.personas.forEach((item, i) => profile('persona', item, i, '用户资料', prior('persona', item.id)));
                if (dir.books.length) {
                    const sorted = [...dir.books].sort((a,b) => Number(linked(b)) - Number(linked(a)));
                    if (sorted.length > 8) {
                        const search = control(content, '查找书名', 'book-search');
                        search.type = 'search';
                        bind(search, 'oninput', () => {
                            const q = normalized(search.value);
                            for (const row of rows) if (row.kind === 'book') row.group.hidden = !normalized(row.item.name).includes(q);
                        });
                    }
                    const list = add(content, 'div', 'stack status-book-list');
                    sorted.forEach((item, i) => book(list, item, i, prior('book', item.key)));
                }
                if (!rows.length) add(content, 'span', 'muted', '', '没有可用的角色、用户或绑定书，可直接填写本次要求。');
                update();
            } catch (error) {
                if (!active() || token !== epoch) return;
                failure = error;
                count.textContent = '资料未就绪';
                content.replaceChildren();
                add(content, 'span', 'notice error', '', error.message);
                button(content, '本次不用酒馆资料', 'materials-skip', () => {
                    invalidate();
                    rows = [];
                    failure = null;
                    content.replaceChildren();
                    update();
                });
            } finally { if (token === epoch) content.inert = false; }
        })();
        return ready;
    }
    const open = () => ready ?? load();
    async function snapshot(assertActive) {
        await open();
        assertActive();
        if (failure) throw Error('资料未就绪，请重读或选择本次不用酒馆资料。');
        const picks = selected(), sources = [], books = [], ids = new Set();
        const original = directory, selection = {
            characters: selected('character').map(row => row.item.id),
            personas: selected('persona').map(row => row.item.id),
            books: selected('book').map(row => row.item.key),
        };
        function check() {
            assertActive();
            if (picks.length) original.assertCurrent?.(selection);
        }
        check();
        let length = 0;
        function include(title, text) {
            sources.push({ title, text });
            length += title.length + text.length;
        }
        for (const row of picks) {
            const { kind, item } = row;
            if (kind !== 'book') {
                include((kind === 'character' ? '角色资料' : '用户资料') + ' · ' + item.title, item.text);
                continue;
            }
            assertActive();
            const loaded = row.loaded();
            const list = await row.read();
            assertActive();
            const entries = row.chosen(list);
            if (row.subset() && row.subset().size !== entries.length) throw Error('《' + item.name + '》所选条目发生变化，请重新勾选。');
            books.push({ item, entries, chosen: row.chosen, loaded });
            for (const entry of entries) {
                if (ids.has(entry.id)) continue;
                ids.add(entry.id);
                include('世界书 ' + books.length + ' · ' + entry.title, entry.text);
                if (length > 2000000) throw Error('所选资料过长，请减少勾选的世界书或条目。');
            }
        }
        let first = true;
        async function verify() {
            check();
            if (!picks.length) return;
            const fresh = first;
            first = false;
            for (const { item, entries, chosen, loaded } of books) {
                // Snapshot already read unopened books for the first preview.
                // Consent, receipt and application each require a fresh read.
                if (fresh && !loaded) continue;
                assertActive();
                const current = await host.listSources(item.kind, undefined, item.key);
                assertActive();
                if (!same(chosen(current), entries)) throw Error('《' + item.name + '》条目已变化，请点「重读」后核对。');
            }
            if (!original.assertCurrent) {
                const latest = await host.statusContext();
                assertActive();
                for (const { kind, item } of picks) {
                    const list = kind === 'character' ? latest.characters : kind === 'persona' ? latest.personas : latest.books;
                    if (!list.some(next => same(next, item))) throw Error('角色、用户资料或世界书绑定已变化，请点「重读」后核对。');
                }
            }
            check();
        }
        return { sources, ids, verify, check };
    }
    return { open, snapshot };
}
