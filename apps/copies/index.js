import { copyOf, kinds, modified, sourcesOf, subject } from './model.js';
import { createSheet } from './tree.js';
import { privateCopies, ruleFor, roles } from './rules.js';
import { panel } from './panel.js';

const sameSource = (item, row) => item.origin.source === row.source &&
    item.baseline.title === row.title && item.baseline.text === row.text;
const sameRow = (a, b) => a && b && a.title === b.title && a.text === b.text && a.source === b.source;
const excerpt = text => text.length > 48 ? text.slice(0, 48) + '…' : text;
const nameOf = item => item.title.trim() || '未命名' + kinds[item.kind];
const preview = item => item.title + '\n\n' + item.text;
// Keep typed instructions only while the same candidate is open. Reference
// grants and source material must never enter this redraw cache.
const panels = new WeakMap();

export function mountEditor(root, options) {
    const { value, readOnly, change, signal, host, confirm, notice, newId, preferences } = options;
    if (signal.aborted) return () => {};
    const requests = new AbortController();
    const doc = root.ownerDocument, items = value.items;
    const jump = options.focusId;
    if (jump) options.assertActive?.();
    const settings = preferences?.read()?.value;
    const scope = options.draftScope?.key;
    const cached = panels.get(root);
    const prior = !readOnly && !jump && options.panelRole === undefined &&
        cached?.signal === signal && cached.scope === scope ? cached : undefined;
    const inputs = prior?.inputs ?? new Map(), grants = new Map();
    if (!prior) {
        cached?.inputs.clear();
        panels.delete(root);
    }
    let mode = prior?.mode ?? (!readOnly && !jump && Object.hasOwn(roles, options.panelRole) ? options.panelRole : '');
    const matches = (item, prefs = settings) => !mode || ruleFor(item, prefs).role === mode;
    const remembered = !readOnly && settings?.focus;
    const linked = jump && privateCopies(settings)?.has(jump) === false &&
        (options.saved ?? value).items.some(item => item.id === jump) && items.find(item => item.id === jump);
    const first = jump ? linked : items.find(item => item.id === remembered && matches(item)) || items.find(matches);
    const expanded = new Set(prior ? items.filter(item => prior.expanded.has(item.id)).map(item => item.id) : []);
    if (first && !items.some(item => matches(item) && expanded.has(item.id))) expanded.add(first.id);
    let disposed = false, edition = 0, renderId = 0, searchId = 0, pending = false, picker;
    let connected = root.isConnected === true;
    const live = () => {
        if (root.isConnected) connected = true;
        if (disposed || signal.aborted || (connected && !root.isConnected) || !root.contains(page)) return false;
        try { options.assertActive?.(); options.floor?.assertActive?.(); }
        catch { return false; }
        return true;
    };
    function add(parent, tag, text, css, id) {
        const el = doc.createElement(tag);
        if (css) el.className = css;
        if (id) el.dataset.testid = 'copies-' + id;
        if (text !== undefined) el.textContent = text;
        parent.append(el);
        return el;
    }
    function button(parent, text, id, action, css) {
        const el = add(parent, 'button', text, css, id);
        el.type = 'button';
        el.onclick = async () => {
            if (!live() || readOnly || el.disabled || !page.contains(el)) return;
            try { await action(); }
            catch (error) { if (live() && page.contains(el)) notice(error?.message || '操作未完成，请重试。', true); }
        };
        return el;
    }
    function block(parent, text, css = 'sub') {
        const el = add(parent, 'p', text, css);
        el.style.whiteSpace = 'pre-wrap';
    }
    function update() {
        edition++;
        change(value);
    }
    function closeSearch() {
        searchId++;
        picker = undefined;
        if (paged) resumePicker.hidden = true;
        selection.hidden = true;
        selection.replaceChildren();
    }
    function insert(item) {
        if (items.some(other => other.id === item.id)) throw Error('副本编号重复，请重新操作。');
        items.push(item);
        expanded.add(item.id);
        if (item.origin || !nav) closeSearch();
        update();
        if (live()) render(item);
    }
    async function approve(options) {
        if (pending) return false;
        pending = true;
        const version = edition;
        try {
            const allowed = await confirm(options);
            if (!live() || allowed !== true) return false;
            if (version === edition) return true;
            notice('资料已被修改，请重新核对。', true);
            return false;
        } finally { pending = false; }
    }

    const page = add(root, 'section', undefined, 'stack', 'editor');
    const paged = !readOnly && typeof options.pages === 'function' && typeof host?.listSources === 'function' && !!page.prepend;
    const tabs = add(page, 'div', undefined, 'row');
    const tabsByMode = new Map(), actions = new Map(), importsByMode = new Map(), views = new Map();
    for (const [role, label] of Object.entries(readOnly ? {} : { '': '全部副本', ...roles })) {
        const tab = add(tabs, 'button', label, 'quiet stretch', 'view-' + (role || 'all'));
        tab.type = 'button';
        tabsByMode.set(role, tab);
        tab.onclick = () => selectPanel(role, false);
    }
    function selectPanel(role, direct = true) {
        if (!live() || !tabsByMode.has(role)) return;
        if (direct) nav?.select('view');
        mode = role;
        browse(true);
    }
    const switcher = add(page, 'select', undefined, undefined, 'switch');
    switcher.setAttribute('aria-label', '定位已有资料');
    switcher.onchange = () => {
        if (!live()) return;
        const view = views.get(switcher.value);
        if (view && !view.card.hidden) locate(view);
        switcher.value = '';
    };
    function locate(view) {
        nav?.select('view');
        view.open();
        view.card.scrollIntoView?.({ block: 'start' });
    }
    function browse(openFirst = false) {
        if (!readOnly) panels.set(root, { signal, mode, expanded, scope, inputs });
        for (const [role, tab] of tabsByMode) tab.setAttribute('aria-pressed', String(mode === role));
        for (const [role, row] of actions) row.hidden = role !== mode;
        for (const [role, row] of importsByMode) row.hidden = role !== mode;
        switcher.replaceChildren();
        add(switcher, 'option', '定位已有' + (roles[mode] || '资料')).value = '';
        const visible = [], prefs = preferences?.read()?.value;
        for (const item of items) {
            const view = views.get(item.id);
            if (!view) continue;
            view.card.hidden = !matches(item, prefs);
            if (view.manage) view.manage.hidden = view.card.hidden;
            if (view.card.hidden) continue;
            visible.push(view);
            view.option = add(switcher, 'option', view.label());
            view.option.value = item.id;
        }
        switcher.hidden = !visible.length;
        if (paged) {
            empty.hidden = manageEmpty.hidden = !!visible.length;
            manageEmpty.textContent = '暂无可管理的' + (roles[mode] || '资料') + '。';
            selection.hidden = !picker || picker.role !== mode;
            resumePicker.hidden = !selection.hidden || !picker?.picks.size;
            if (!resumePicker.hidden) resumePicker.textContent = '回到' + (roles[picker.role] || '全部副本') +
                ' · 已勾选 ' + picker.picks.size + ' 项';
        }
        if (openFirst && !visible.some(v => v.card.open)) visible[0]?.open();
    }
    const creation = paged ? add(page, 'div', undefined, 'stack') : page;
    const imports = paged ? add(page, 'div', undefined, 'stack') : page;
    if (!readOnly) {
        const all = add(creation, 'div', undefined, 'stack');
        actions.set('', all);
        const create = add(all, 'div', undefined, 'row');
        const load = add(paged ? imports : all, 'div', undefined, 'row');
        if (paged) importsByMode.set('', load);
        for (const [kind, label] of Object.entries(kinds)) {
            button(create, '新建' + label, 'add-' + kind, () => {
                insert({ id: newId(), kind, title: '', text: '', origin: null, baseline: null });
            }, 'stretch');
            if (typeof host?.listSources === 'function') {
                button(load, '导入' + (kind === 'character' ? '角色卡' : label), 'import-' + kind,
                    () => search(kind), 'quiet stretch');
            }
        }
        load.hidden = !load.childElementCount;
        for (const [role, label] of Object.entries(roles)) {
            const bar = add(creation, 'div', undefined, 'row');
            actions.set(role, bar);
            button(bar, '新建' + label, 'new-panel-' + role, () => {
                insert({ id:newId(), kind:role, title:'', text:'', origin:null, baseline:null, sheet:createSheet('', newId) });
            }, 'stretch');
            if (!host?.listSources) continue;
            const from = paged ? add(imports, 'div', undefined, 'row') : bar;
            if (paged) importsByMode.set(role, from);
            if (role === 'character') button(from, '从角色卡建面板', 'panel-card', () => search('character', role), 'quiet');
            button(from, '从世界书建' + label, 'panel-book-' + role, () => search('world', role), 'quiet');
        }
        add(imports, 'p', '仅修改本聊天的副本，不会改写原卡或世界书。', 'muted');
    }
    const resumePicker = paged && button(imports, '', 'resume-import', () => {
        if (picker) selectPanel(picker.role, false);
    }, 'quiet');
    const selection = add(imports, 'section', undefined, 'panel stack', 'sources');
    selection.hidden = true;
    const cards = add(page, 'div', undefined, 'stack', 'cards');
    const empty = paged && button(creation, '从原卡或世界书导入', 'start-import', () => nav.select('import'), 'quiet');
    const management = paged && add(page, 'div', undefined, 'stack', 'manage');
    const manageEmpty = paged && add(management, 'p', '', 'muted');
    const records = paged && add(management, 'div', undefined, 'stack');
    const nav = paged ? options.pages(page, {
        prefix: 'copies', label: '资料', initial: 'view', tabs: [
            { key: 'view', label: '资料', panel: [switcher, creation, cards] },
            { key: 'import', label: '导入', panel: imports },
            { key: 'manage', label: '管理', panel: management },
        ],
    }) : undefined;
    if (jump || options.panelRole) nav?.select('view');

    function findCopy(row) {
        return items.find(item => item.kind === row.kind && item.origin?.id === row.id);
    }
    async function list(kind, ids, book) {
        const rows = book ? await host.listSources(kind, undefined, book.key)
            : await (ids ? host.listSources(kind, ids) : host.listSources(kind));
        return sourcesOf(rows, kind);
    }
    async function refreshMatch(item) {
        const version = edition;
        const find = async () => (await list(item.kind, [item.origin.id])).find(row => row.id === item.origin.id);
        const row = await find();
        if (!live() || version !== edition) return;
        if (!row) throw Error('本聊天已找不到此来源，保留原有副本。');
        const old = item.matching ?? item.baseline.text;
        if (old === row.text) { notice('匹配原文与当前来源一致。'); return; }
        const ok = await approve({ title: '仅刷新匹配原文？', description: '保留所有本地手改、分区和导入时的原文。仅更换在提示里查找的内容。',
            preview: row.source + '\n原匹配内容\n' + old + '\n\n新匹配内容\n' + row.text, accept: '刷新匹配原文' });
        if (!ok || !live()) return;
        const fresh = await find();
        if (!live()) return;
        if (version !== edition || !sameRow(row, fresh)) throw Error('来源或草稿已变化，未更新。');
        item.matching = row.text;
        update();
        if (live()) render();
    }
    async function search(kind, role = '') {
        if (picker?.picks.size) {
            if (picker.role === role && picker.kind === kind) {
                selection.scrollIntoView?.({ block:'start' });
                return;
            }
            const before = picker, ids = [...before.picks.keys()];
            if (!await approve({title:'切换导入来源？', description:'将清空当前批次的 ' + ids.length +
                ' 条勾选。已加入草稿的内容保留。', accept:'切换来源'})) return;
            if (picker !== before || picker.picks.size !== ids.length || ids.some(id => !picker.picks.has(id))) return;
        }
        const ticket = ++searchId;
        const current = () => live() && ticket === searchId;
        if (paged) resumePicker.hidden = true;
        selection.replaceChildren();
        selection.hidden = false;
        const bar = add(selection, 'div', undefined, 'row');
        add(bar, 'h3', '选择' + (kind === 'world' ? '世界资料' : '角色卡') + (role ? ' · 创建' + roles[role] : ''), 'stretch');
        button(bar, '取消', 'cancel-import', closeSearch, 'quiet');
        const results = add(selection, 'div', undefined, 'stack');
        const tip = add(results, 'p', '正在读取本聊天的来源…', 'muted');
        const chooser = add(results, 'div', undefined, 'row');
        chooser.hidden = true;
        const filter = add(results, 'input', undefined, undefined, 'filter');
        filter.type = 'text';
        filter.placeholder = '搜索名称、来源或正文';
        filter.setAttribute('aria-label', filter.placeholder);
        filter.hidden = true;
        const picks = new Map(), people = new Set(), origin = new WeakMap(), queries = new Map();
        picker = { kind, role, picks, refresh() { if (rows.length) fill(); } };
        const batch = kind === 'world' && button(results, '批量预览', 'batch', importBatch);
        if (batch) batch.disabled = true;
        const bulk = batch && add(results, 'div', undefined, 'row');
        const count = batch && add(results, 'small', '', 'muted', 'pick-count');
        const options = add(results, 'div', undefined, 'stack');
        let limit = 20, rows = [], epoch = 0, activeBook = '';
        const isPerson = row => kind === 'world' && (role === 'character' || people.has(row.id));
        const matchesFilter = row => {
            const term = filter.value.trim().toLowerCase();
            return !term || [row.title, row.source, row.text].some(part => part.toLowerCase().includes(term));
        };
        if (batch) {
            button(bulk, '勾选全部匹配', 'pick-all', () => {
                for (const row of rows) if (matchesFilter(row) && !findCopy(row)) picks.set(row.id, row);
                fill();
            }, 'quiet');
            button(bulk, '取消匹配勾选', 'pick-remove', () => {
                for (const row of rows) if (matchesFilter(row)) picks.delete(row.id);
                fill();
            }, 'quiet');
            button(bulk, '清空勾选', 'pick-clear', () => { picks.clear(); fill(); }, 'quiet');
        }
        function countPicks() {
            if (!batch) return;
            batch.textContent = '批量预览 · ' + picks.size;
            batch.disabled = !picks.size;
            const matching = rows.filter(matchesFilter);
            const hidden = picks.size - matching.filter(row => picks.has(row.id)).length;
            count.textContent = '匹配 ' + matching.length + ' / ' + rows.length + ' · 已选 ' + picks.size +
                '，其中其他书或已筛掉 ' + hidden + ' 项';
        }
        async function openBook(book) {
            if (!current()) return;
            const request = ++epoch;
            activeBook = book?.key ?? '';
            filter.value = queries.get(activeBook) ?? '';
            filter.hidden = true;
            rows = [];
            limit = 20;
            options.replaceChildren();
            countPicks();
            tip.textContent = '正在读取来源…';
            let pageRows;
            try { pageRows = await list(kind, undefined, book); }
            catch (error) {
                if (current() && request === epoch) tip.textContent = error?.message || '暂时无法读取来源。';
                return;
            }
            if (!current() || request !== epoch) return;
            rows = pageRows;
            const byId = new Map(rows.map(row => [row.id, row]));
            if (book) for (const row of rows) origin.set(row, book.key);
            let stale = 0;
            for (const [id, row] of picks) {
                if (book && !byId.has(id) && origin.get(row) !== book.key) continue;
                if (sameRow(row, byId.get(id))) continue;
                picks.delete(id);
                people.delete(id);
                stale++;
            }
            countPicks();
            tip.textContent = (book ? book.name + ' · ' : '') +
                (rows.length ? '点选来源可预览全文，确认后加入草稿。' : '没有可导入的' + kinds[kind] + '。') +
                (stale ? '已移除 ' + stale + ' 个失效选择。' : '');
            filter.hidden = !rows.length;
            if (rows.length) fill();
        }
        async function start() {
            if (kind !== 'world' || !host.listSourceBooks) return openBook();
            let books;
            try { books = await host.listSourceBooks(kind); }
            catch (error) {
                if (current()) tip.textContent = error?.message || '暂时无法读取书名。';
                return;
            }
            if (!current()) return;
            if (!books.length) { tip.textContent = '当前聊天没有绑定世界书。'; return; }
            if (books.length === 1) return openBook(books[0]);
            tip.textContent = '选择一本世界书。换书会保留已勾选的条目。';
            chooser.hidden = false;
            const select = add(chooser, 'select', undefined, 'stretch', 'book-select');
            select.setAttribute('aria-label', '选择本聊天绑定书');
            add(select, 'option', '选择一本书（共 ' + books.length + ' 本）').value = '';
            for (const book of books) add(select, 'option', book.name).value = book.key;
            select.options[0].disabled = true;
            host.mountBookSearch?.(select);
            select.onchange = () => {
                const book = books.find(item => item.key === select.value);
                if (book) return openBook(book);
            };
            button(chooser, '读取全部', 'books-all', () => {
                select.value = '';
                return openBook();
            }, 'quiet');
        }
        function fill() {
            if (!current()) return;
            options.replaceChildren();
            countPicks();
            let count = 0;
            for (const [index, row] of rows.entries()) {
                if (!matchesFilter(row)) continue;
                if (++count > limit) {
                    button(options, '显示更多', 'more', () => { limit += 20; fill(); }, 'quiet');
                    break;
                }
                const known = findCopy(row);
                const entry = batch && !known ? add(options, 'div', undefined, 'stack') : options;
                if (batch && !known) {
                    const actions = add(entry, 'div', undefined, 'row');
                    const wrap = add(actions, 'label', undefined, 'check');
                    const tick = add(wrap, 'input', undefined, undefined, 'pick-source-' + index);
                    tick.type = 'checkbox';
                    tick.checked = picks.has(row.id);
                    add(wrap, 'span', '选入批次 · ' + row.title);
                    tick.onchange = () => {
                        if (!current() || !options.contains(tick)) return;
                        if (tick.checked) picks.set(row.id, row);
                        else picks.delete(row.id);
                        countPicks();
                    };
                    if (!role) {
                        const wrap = add(actions, 'label', undefined, 'check');
                        const person = add(wrap, 'input', undefined, undefined, 'as-person-' + index);
                        person.type = 'checkbox';
                        person.setAttribute('aria-label', row.source + ' · ' + row.title + '作为人物面板');
                        person.checked = people.has(row.id);
                        add(wrap, 'span', '作为人物面板');
                        person.onchange = () => {
                            if (!current() || !options.contains(person)) return;
                            if (person.checked) people.add(row.id);
                            else people.delete(row.id);
                        };
                    }
                }
                const duplicate = known && sameSource(known, row);
                const label = duplicate ? '已导入' : known ? '来源有更新' : '预览';
                const buttonRow = button(entry, undefined, 'source-' + index, () => choose(row, known), 'stack');
                buttonRow.style.textAlign = 'left';
                buttonRow.style.alignItems = 'stretch';
                add(buttonRow, 'span', row.title + ' · ' + label);
                add(buttonRow, 'span', row.source + ' · ' + excerpt(row.text), 'muted');
                buttonRow.disabled = !!duplicate || (!!role && !!known);
                if (role && known) button(entry, '查看已有副本', 'existing-' + index, () => {
                    const view = views.get(known.id);
                    if (!view || !items.includes(known)) return;
                    mode = ruleFor(known, preferences?.read()?.value).role;
                    browse();
                    locate(view);
                }, 'quiet');
            }
            if (!count) add(options, 'p', '没有匹配的来源。', 'muted');
        }
        filter.oninput = () => {
            queries.set(activeBook, filter.value);
            limit = 20;
            fill();
        };
        await start();

        function personSheet(row) {
            try { return createSheet(row.text, newId); }
            catch (error) {
                throw Error('“' + row.title + '”无法分区。' + error.message + ' 可在全部副本中先导入纯文本。');
            }
        }
        function asCopy(row, sheet) {
            const item = copyOf(row, newId());
            if (sheet) item.sheet = sheet;
            if (isPerson(row)) item.asPerson = true;
            return item;
        }
        async function importBatch() {
            const version = edition, request = epoch, chosen = [...picks.values()];
            const sheets = new Map(chosen.filter(row => role || isPerson(row)).map(row => [row, personSheet(row)]));
            if (!chosen.length || !await approve({ title: '导入 ' + chosen.length + ' 份世界资料？',
                description: '全部核对无误后一起加入草稿。保留世界书来源，面板默认不参与联动。',
                preview: chosen.map(row => (roles[role] || (sheets.has(row) ? '人物面板' : '世界资料')) + ' · ' +
                    row.source + '\n' + preview(row)).join('\n\n'), accept: '批量导入' })) return;
            if (!current() || request !== epoch) return;
            let verified;
            try { verified = await list(kind, chosen.map(row => row.id)); }
            catch (error) {
                if (current() && request === epoch) throw error;
                return;
            }
            if (!current() || request !== epoch) return;
            const fresh = new Map(verified.map(row => [row.id, row]));
            if (version !== edition || chosen.length !== picks.size ||
                chosen.some(row => picks.get(row.id) !== row || (!role && people.has(row.id) !== sheets.has(row)) ||
                    findCopy(row) || !sameRow(row, fresh.get(row.id))))
                throw Error('所选资料或来源变化，整批未导入。');
            const added = chosen.map(row => asCopy(row, sheets.get(row)));
            const all = [...items, ...added];
            if (new Set(all.map(item => item.id)).size !== all.length) throw Error('副本编号重复，整批未导入。');
            items.push(...added);
            expanded.add(added[0].id);
            closeSearch();
            update();
            if (live()) render(added[0]);
        }

        async function choose(row, known) {
            const version = edition, request = epoch;
            const person = isPerson(row);
            const sheet = role || person ? personSheet(row) : null;
            const allowed = await approve({
                title: known ? '更新这份副本？' : role ? '创建' + roles[role] + '？' : person ? '从世界书创建人物面板？' : '导入' + kinds[kind] + '副本？',
                description: row.source + (known
                    ? '。更新将替换本地内容、分区和导入时的原文。若要保留手改，请在副本中仅刷新匹配原文。'
                    : sheet ? '。创建面板分区，保留原件来源。联动默认关闭，不会修改原件。'
                    : '。保存下方名称、正文和来源信息。后续修改不会自动同步。'),
                preview: known ? '目前的副本\n' + preview(known) + '\n\n新的原文\n' + preview(row) : preview(row),
                dangerous: !!known, accept: known ? '替换副本' : '加入草稿',
            });
            if (!allowed || !current() || request !== epoch) return;
            if (isPerson(row) !== person) throw Error('资料用途已变化，请重新核对。');
            // Confirmation is only valid for the exact source displayed. Reordering is harmless.
            const check = ++epoch;
            const valid = () => current() && check === epoch;
            options.replaceChildren();
            tip.textContent = '正在核对原件…';
            let fresh;
            try { fresh = (await list(kind, [row.id])).find(candidate => candidate.id === row.id); }
            catch (error) {
                if (valid()) {
                    tip.textContent = error?.message || '核对失败，未导入。';
                    fill();
                }
                return;
            }
            if (!valid()) return;
            if (!fresh || fresh.title !== row.title || fresh.text !== row.text || fresh.source !== row.source ||
                version !== edition || findCopy(row) !== known) {
                closeSearch();
                notice('来源或草稿已经变化，未导入。请重新选择。', true);
                return;
            }
            if (!known) { insert(asCopy(row, sheet)); return; }
            delete known.sheet;
            delete known.matching;
            Object.assign(known, copyOf(row, known.id));
            expanded.add(known.id);
            closeSearch();
            update();
            if (live()) render(known);
        }
    }

    async function editRecord(item, remove) {
        const restore = !remove;
        const allowed = await approve({
            title: (remove ? '删除' : '还原') + '“' + nameOf(item) + '”？',
            description: remove ? '将从当前草稿中移除这份资料，保留原件。' :
                '名称和正文将替换为下方导入时的内容，移除当前分区和改动记录。不会读取或改写现在的原件。',
            preview: preview(restore ? item.baseline : item), dangerous: true,
            accept: remove ? '从草稿删除' : '还原到导入时',
        });
        if (!allowed || !live() || !items.includes(item)) return;
        if (restore) {
            delete item.sheet;
            Object.assign(item, item.baseline);
        }
        else {
            items.splice(items.indexOf(item), 1);
            expanded.delete(item.id);
        }
        if (!nav) closeSearch();
        else picker?.refresh();
        update();
        if (live()) render();
    }
    function render(focus) {
        if (focus) nav?.select('view');
        const mount = ++renderId;
        const prefs = preferences?.read()?.value;
        const current = () => live() && mount === renderId;
        cards.replaceChildren();
        if (paged) records.replaceChildren();
        views.clear();
        const retained = new Set(items.map(item => item.id));
        for (const id of inputs.keys()) if (!retained.has(id)) {
            inputs.delete(id);
            grants.delete(id);
        }
        if (focus && !matches(focus, prefs)) mode = '';
        if (mount === 1 && jump && !linked) {
            add(cards, 'p', '该副本已不存在或不再允许从桌面查看，请重新选择。', 'notice', 'missing-focus');
        }
        if (!items.length) add(cards, 'p', '暂无角色或世界资料。', 'muted');
        items.forEach((item, i) => {
            const type = item.sheet && item.kind === 'world' && item.origin
                ? roles[ruleFor(item, prefs).role] + '（世界书）' : subject(item);
            const card = add(cards, 'details', undefined, 'panel', 'card-' + i);
            const summary = add(card, 'summary', undefined, undefined, 'toggle-' + i);
            const body = add(card, 'div', undefined, 'stack');
            const manage = paged && add(records, 'details', undefined, 'panel', 'manage-' + i);
            const heading = paged && add(manage, 'summary');
            const tools = paged ? add(manage, 'div', undefined, 'stack') : body;
            const view = {
                card, manage,
                label: () => (i + 1) + ' · ' + nameOf(item) + ' · ' + (item.origin?.source || type),
                open() {
                    expanded.add(item.id);
                    card.open = true;
                    if (manage) manage.open = true;
                    draw();
                },
            };
            views.set(item.id, view);
            let title, text, restore, hint;
            function refresh() {
                if (view.option) view.option.textContent = view.label();
                const pending = item.pending && item.pending.key === options.draftScope?.key;
                summary.textContent = type + ' · ' + nameOf(item) + (paged && item.origin ? ' · ' + item.origin.source : '') +
                    (modified(item) ? ' · 已改动' : '') +
                    (pending ? ' · 有待核对结果' : '');
                if (heading) heading.textContent = summary.textContent;
                if (hint) {
                    const changes = ['title', 'text'].filter(key => item[key] !== item.baseline[key]);
                    hint.textContent = changes.length ? changes.map(key => key === 'title' ? '名称' : '正文').join('和') +
                        '与导入时不同' : '与导入时一致';
                }
                if (restore) restore.hidden = !modified(item);
            }
            function draw() {
                if (!current() || body.childElementCount) return;
                if (!paged) add(body, 'p', item.origin ? '来自 ' + item.origin.source : '本聊天自建', 'muted');
                if (readOnly) {
                    const raw = item.sheet ? add(body, 'details') : body;
                    if (item.sheet) add(raw, 'summary', '查看分区正文');
                    block(raw, item.text || '正文为空');
                }
                else {
                    const name = add(body, 'label', '名称', 'field');
                    title = add(name, 'input', undefined, undefined, 'title-' + i);
                    title.type = 'text';
                    title.placeholder = item.kind === 'character' || item.asPerson ? '角色名' : '例如 车站时刻表';
                    title.value = item.title;
                    const area = item.sheet ? add(body, 'details') : body;
                    if (item.sheet) add(area, 'summary', '查看分区正文');
                    const content = add(area, 'label', '正文', 'field');
                    text = add(content, 'textarea', undefined, undefined, 'text-' + i);
                    text.rows = 5;
                    text.value = item.text;
                    text.readOnly = !!item.sheet;
                    for (const [key, el] of [['title', title], ['text', text]]) {
                        el.oninput = () => {
                            if (!current() || el.readOnly) return;
                            item[key] = el.value;
                            refresh();
                            update();
                        };
                    }
                }
                if (paged) button(tools, '查看资料', 'locate-' + i, () => locate(view), 'quiet');
                panel(body, { ...options, settingsParent: tools, inputs, grants, signal: requests.signal, add, button, block, approve, item, index: i, active: current, update,
                    redraw: () => render(), edition: () => edition, refreshText() {
                        if (text) text.value = item.text;
                        refresh();
                    } });
                if (item.baseline) {
                    const source = add(tools, 'details');
                    add(source, 'summary', '查看导入原文', undefined, 'baseline-' + i);
                    hint = add(source, 'p', '', 'muted');
                    block(source, preview(item.baseline));
                    if (item.matching !== undefined) block(source, '匹配原文\n' + item.matching);
                    if (!readOnly && host?.listSources) button(source, '核对并仅刷新匹配原文', 'match-' + i, () => refreshMatch(item));
                }
                if (!readOnly) {
                    const controls = add(tools, 'div', undefined, 'row');
                    if (preferences) button(controls, '下次先看这份', 'focus-' + i, async () => {
                        const snapshot = preferences.read();
                        await preferences.write({ ...snapshot.value, focus: item.id }, snapshot.version);
                        if (current()) { notice('下次打开本聊天时先看这份资料。'); render(); }
                    }, 'quiet');
                    if (item.baseline) restore = button(controls, '还原到导入时', 'restore-' + i, () => editRecord(item, false));
                    button(controls, '删除', 'delete-' + i, () => editRecord(item, true), 'danger-text');
                }
                refresh();
            }
            card.open = expanded.has(item.id);
            if (manage) {
                manage.open = card.open;
                manage.ontoggle = () => { if (manage.open) draw(); };
            }
            card.ontoggle = () => {
                if (!current()) return;
                if (card.open) { expanded.add(item.id); draw(); }
                else expanded.delete(item.id);
            };
            refresh();
            if (card.open) draw();
            if (mount === 1 && item === linked) {
                const marker = add(summary, 'span', '已定位', 'badge', 'focus');
                marker.scrollIntoView?.({ block: 'center' });
            }
            if (item === focus) title?.focus();
        });
        browse();
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        requests.abort();
        grants.clear();
        if (signal.aborted && panels.get(root)?.inputs === inputs) {
            inputs.clear();
            panels.delete(root);
        }
        signal.removeEventListener('abort', dispose);
        nav?.dispose?.();
        page.remove();
    }
    dispose.selectPanel = selectPanel;
    signal.addEventListener('abort', dispose, { once: true });
    render();
    return dispose;
}
