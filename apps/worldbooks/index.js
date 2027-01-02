import { manager, editBook, filterRows, parseShare, share, rules, shelfProfiles, updateShelf, readingList, compareSnapshot } from './model.js';

const flag = value => value === null ? '保持' : value ? '开' : '关';
const modes = [['keep', '保持原状'], ['on', '开启'], ['off', '关闭']];
const mode = value => value === null ? 'keep' : value ? 'on' : 'off';
const bool = value => value === 'keep' ? null : value === 'on';

export function activate(ctx) {
    const model = manager(ctx);
    let cleanup;
    return {
        mount(root, { floor } = {}) {
            cleanup?.();
            cleanup = mount(root, ctx, model, floor);
            return cleanup;
        },
        dispose() { cleanup?.(); },
    };
}

function mount(root, ctx, model, floor) {
    const doc = root.ownerDocument;
    const host = ctx.host.worldbooks;
    const view = new AbortController();
    const active = () => { view.signal.throwIfAborted(); ctx.assertActive(); };
    const ask = text => doc.defaultView.confirm(text);
    const selected = new Set();
    const filters = new Map();
    let draft = ctx.scratch.draft?.value ?? model.snapshot().profiles[0] ?? { name: '常用组合', books: [] };
    let catalog, book, nav, busy = false, limit = 40;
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
    if (floor) add(page, 'p', '管理的是当前聊天的世界书组合，不随历史楼层回退。', 'muted');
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
        nav?.select('plan');
    }
    const plan = box(body);
    const name = input(plan, '本聊天的组合名称', 'name');
    name.value = draft.name;
    name.oninput = () => { draft.name = name.value; mark(); };
    const actions = box(plan, 'row');
    async function saveDraft() {
        if (model.snapshot().profiles.some(p => p.name === draft.name) && !ask('覆盖本聊天中的同名组合？')) return;
        await model.save(draft);
        active();
        delete ctx.scratch.draft;
        return '已保存到本聊天，未修改原件。';
    }
    button(actions, '保存组合', saveDraft, 'save', 'primary');
    button(actions, '新建', () => load({ name: '', books: [] }, true), 'new');
    const dirty = add(actions, 'span', '', 'muted');
    const scanHint = box(plan, 'row');
    const profiles = box(plan);
    const saved = add(body, 'details');
    add(saved, 'summary', '分享与导入组合');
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
    const shelf=add(body,'details');
    const shelfTitle=add(shelf,'summary');
    add(shelf,'p','仅本机同账号、同角色文件的单聊可手动取用。只保存组合名、书名、条目编号和开关，不带正文、勾选、接管记录或授权。删除本聊天资料不会清除这些组合。','muted');
    const shelfButtons=box(shelf,'row');
    const shelfRows=box(shelf);
    function showShelf(raw){
        shelfRows.replaceChildren();
        const profiles=shelfProfiles(raw);
        if(!profiles.length)add(shelfRows,'p','这个角色还没有组合。','muted');
        for(const [i,item] of profiles.entries()){
            const row=box(shelfRows,'row');
            add(row,'span',item.name+' · '+item.books.length+' 本');
            button(row,'取用为草稿',()=>{
                if(raw!==host.readShelf())throw Error('角色组合已变化，请重新读取。');
                load(item,true);
            },'take-'+i);
            button(row,'删除角色组合',()=>{
                if(!ask('从这个角色的所有聊天中移除共享组合“'+item.name+'”？已取用的草稿和聊天组合不变。'))return;
                const next=updateShelf(raw,item,true);
                active();host.writeShelf(raw,next);showShelf(next);
            },'drop-'+i);
        }
    }
    button(shelfButtons,'读取角色组合',()=>showShelf(host.readShelf()),'read-shelf');
    button(shelfButtons,'将当前组合存给这个角色',()=>{
        const raw=host.readShelf(),replace=shelfProfiles(raw).some(p=>p.name===draft.name);
        const next=updateShelf(raw,draft);
        if(!ask((replace?'覆盖':'保存')+'角色「'+catalog.character+'」的组合“'+draft.name+'”？其他单聊可以手动取用。'))return;
        active();host.writeShelf(raw,next);showShelf(next);
        return '已核对本机角色组合。本聊天的草稿仍需单独保存。';
    },'save-shelf');
    const summary = box(body, 'panel stack');
    const generation = box(body, 'panel stack');
    const local=box(body,'panel stack');
    const comparison = add(body, 'div', '', 'muted', 'comparison');
    comparison.style.whiteSpace = 'pre-wrap';
    const journal = add(body, 'details');
    const journalTitle = add(journal, 'summary');
    const history = box(journal);
    const browser = box(body, 'stack');
    const directory = box(browser, 'row');
    const range = select(directory, '显示范围', [['all', '全部可见'], ['bound', '当前绑定'], ['global', '全局启用'],
        ['other', '其他书'], ['plan', '当前组合']], 'range');
    const find = input(directory, '搜索书名或绑定来源', 'search');
    const browse = box(browser, 'row');
    const choices = select(browse, '选择要查看的书', [], 'book');
    async function openBook(key, readingMode = false) {
        if (!key || !catalog?.books.some(item => item.key === key)) throw Error('当前目录找不到这本书，请刷新后再试。');
        if (![...choices.options].some(item => item.value === key)) {
            find.value = '';
            range.value = 'all';
            drawChoices();
        }
        choices.value = key;
        const data = await host.read(key);
        active();
        if (choices.value !== key || data.key !== key) throw Error('所选世界书已变化，请重新打开。');
        book = data;
        restoreChecks();
        const previous = filters.get(key);
        query.value = previous && previous.id === book.id ? previous.query : '';
        filter.value = previous && previous.id === book.id ? previous.filter : 'all';
        limit = 40;
        drawEntries();
        nav?.select('browse');
        if (readingMode) {
            const detail = reading.querySelector?.('details');
            if (detail) detail.open = true;
            reading.scrollIntoView?.({ block: 'nearest' });
        }
    }
    button(browse, '打开所选书', () => openBook(choices.value), 'open', 'primary');
    button(browse, '刷新目录', refresh, 'reload');
    const shortList = box(browser, 'row');
    const info = add(browser, 'div', '', 'muted', 'availability');
    range.onchange = find.oninput = drawChoices;
    const editor = box(body);
    const bookHead = box(editor, 'row');
    const heading = add(bookHead, 'strong');
    const quickSave = button(bookHead, '保存组合', () => {
        if (!draft.name.trim()) {
            nav?.select('plan');
            return '请先填写组合名称。';
        }
        return saveDraft();
    }, 'save-current', 'primary');
    const controls = box(editor, 'row');
    const query = input(controls, '搜索标题、编号、关键词或正文', 'query');
    const filter = select(controls, '显示条目', [['all', '全部条目'], ['on', '原件开启'], ['off', '原件关闭'], ['picked', '仅勾选']], 'filter');
    const global = select(controls, '组合中的全局开关', modes, 'global');
    global.onchange = () => run(() => edit(undefined, selected, bool(global.value)));
    filter.onchange = query.oninput = () => {
        if (!book || view.signal.aborted) return;
        filters.set(book.key, { id:book.id, query:query.value, filter:filter.value });
        limit = 40;
        drawEntries();
    };
    button(controls, '重置本书筛选', () => {
        query.value = '';
        filter.value = 'all';
        query.oninput();
    }, 'reset-filter');
    const count = add(editor, 'span', '', 'muted', 'count');
    const reading=box(editor);
    const bulk = box(editor, 'row');
    const list = box(editor);
    nav = ctx.pages?.(body, {
        prefix: 'worldbooks', label: '世界书', initial: 'browse',
        tabs: [
            { key: 'browse', label: '查阅', panel: [browser, editor] },
            { key: 'plan', label: '组合', panel: [plan, summary, comparison] },
            { key: 'scan', label: '生成', panel: generation },
            { key: 'reading', label: '清单', panel: local },
            { key: 'manage', label: '管理', panel: [saved, shelf, journal] },
        ],
        onChange() { if (!busy && !view.signal.aborted) drawSummary(); },
    });
    function drawChoices() {
        const previous = choices.value;
        choices.replaceChildren();
        shortList.replaceChildren();
        const needle = find.value.trim().toLocaleLowerCase();
        for (const item of catalog?.books ?? []) {
            const label = [item.name, ...item.sources, item.global ? '全局' : ''].filter(Boolean).join(' · ');
            if (!label.toLocaleLowerCase().includes(needle)) continue;
            if (range.value === 'bound' && !item.sources.length || range.value === 'global' && !item.global ||
                range.value === 'other' && (item.sources.length || item.global !== false) ||
                range.value === 'plan' && !draft.books.some(b => b.key === item.key)) continue;
            add(choices, 'option', label).value = item.key;
            if (!book && choices.options.length <= 5) {
                button(shortList, label, () => openBook(item.key), 'quick-' + (choices.options.length - 1));
            }
            if (item.key === previous) choices.value = previous;
        }
        if (!choices.options.length) add(choices, 'option', '当前范围没有可见书').value = '';
        shortList.hidden = !!book || !choices.options[0].value;
        info.hidden = !!book;
    }
    async function refresh() {
        comparison.textContent = '';
        const next = await host.list();
        active();
        catalog = next;
        shelf.hidden=!next.character;
        shelfTitle.textContent='同角色组合 · '+(next.character??'仅单聊可用');
        shelfRows.replaceChildren();
        book = undefined;
        selected.clear();
        info.textContent = [
            catalog.books.length + ' 本可查阅。',
            catalog.group ? '群聊原件只读。' : catalog.writable ? '修改原件需确认。' : '原件只读，可保存本聊天组合。',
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
        drawReading();
        const plan = draft.books.find(b => b.key === book.key);
        const replaced = plan?.id && plan.id !== book.id;
        const cfg = replaced ? undefined : plan;
        const desired = new Map(cfg?.entries.map(e => [e.uid, e.enabled]));
        heading.textContent = book.name + (book.embedded ? ' · 卡内只读' : ' · 全局' + (book.global === null ? '未知' : flag(book.global)));
        if (global.parentElement) global.parentElement.hidden = book.embedded;
        global.disabled = book.embedded || !!replaced;
        global.value = mode(cfg?.global ?? null);
        const rows = filterRows(book.rows, query.value, filter.value, selected);
        const hidden = selected.size - rows.filter(row => selected.has(row.uid)).length;
        count.textContent = '匹配 ' + rows.length + ' / ' + book.rows.length + ' · 勾选 ' + selected.size + '，其中筛掉 ' + hidden +
            (replaced ? '。同名书标识已变化。请先从组合移除旧书。' : '');
        bulk.replaceChildren();
        bulk.hidden = book.embedded || !!replaced;
        button(bulk, '勾选全部匹配', () => { rows.forEach(r => selected.add(r.uid)); edit(); }, 'pick');
        const unpick = button(bulk, '取消匹配勾选', () => { rows.forEach(r => selected.delete(r.uid)); edit(); }, 'unpick-matched');
        unpick.hidden = !hidden;
        unpick.disabled = selected.size === hidden;
        button(bulk, '清空勾选', () => { selected.clear(); edit(); }, 'unpick').hidden = !selected.size;
        if (selected.size) {
            const preview = add(bulk, 'details', '', 'stack', 'picked-preview');
            add(preview, 'summary', '查看并复制所选 ' + selected.size + ' 项（含筛掉的 ' + hidden + ' 项）');
            const source = book, picked = book.rows.filter(row => selected.has(row.uid));
            preview.ontoggle = () => {
                if (!preview.open || source !== book || !bulk.contains(preview) || view.signal.aborted ||
                    preview.childElementCount > 1) return;
                const text = add(preview, 'textarea', '', '', 'picked-text');
                text.readOnly = true;
                text.rows = 7;
                text.setAttribute('aria-label', '已勾选的条目正文');
                text.value = picked.map(row => '#' + row.uid + ' ' + row.title + '\n' + row.text).join('\n\n');
                button(preview, '复制已预览内容', async () => {
                    if (source !== book || !bulk.contains(preview)) return;
                    try { await doc.defaultView.navigator.clipboard.writeText(text.value); return '已复制所选条目。'; }
                    catch {
                        active();
                        text.focus();
                        text.select();
                        return '请手动复制已选文字。';
                    }
                }, 'copy-picked');
            };
        }
        for (const [action, label] of modes) {
            const batch = button(bulk, '勾选项' + label, () => edit(bool(action), selected), 'batch-' + action);
            batch.hidden = batch.disabled = !selected.size;
        }
        const whole = add(bulk, 'details', '', '', 'whole-book');
        add(whole, 'summary', '整书操作');
        for (const [action, label] of [...modes, ['only', '仅开启勾选项']]) {
            button(whole, '整书' + label, () => {
                if (!ask('对《' + book.name + '》全部 ' + book.rows.length + ' 项执行“' + label +
                    '”，包含筛掉的 ' + (book.rows.length - rows.length) + ' 项。仅改组合，继续？')) return;
                if (action === 'only') edit('only', selected);
                else edit(bool(action), new Set(book.rows.map(r => r.uid)));
            }, 'all-' + action).disabled = action === 'only' && !selected.size;
        }
        list.replaceChildren();
        if (!rows.length) add(list, 'p', book.rows.length ? '没有匹配的条目，请调整筛选。' : '这本书暂无条目。', 'muted');
        for (const row of rows.slice(0, limit)) {
            const item = box(list, 'panel stack');
            const label = add(item, 'label', '', 'check');
            if (!book.embedded && !replaced) {
                const check = add(label, 'input', '', '', 'pick-' + row.uid);
                check.type = 'checkbox';
                check.checked = selected.has(row.uid);
                check.onchange = () => run(() => { if (check.checked) selected.add(row.uid); else selected.delete(row.uid); edit(); });
            }
            add(label, 'span', '#' + row.uid + ' ' + row.title + ' · 原件' + flag(row.enabled), 'muted');
            if (!book.embedded && !replaced) {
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
    function drawReading(){
        reading.replaceChildren();
        if(!book)return;
        const result=readingList(model.snapshot(),book);
        if(!result)return;
        if(result.stale){add(reading,'p','同名书身份已改变，未套用阅读清单。','notice error');return;}
        const enabled=result.rows.filter(r=>r.enabled);
        const detail=add(reading,'details');
        add(detail,'summary','本地阅读清单 · 全局'+(result.global==null?'未知':flag(result.global))+' · 条目开启 '+enabled.length+' / '+result.rows.length);
        add(detail,'p','显示整书按条目开关筛出的内容，独立于全局开关、关键词触发和下方搜索。缺少 '+result.missing+' 项。请刷新目录并重新打开以读取最新原件。','muted');
        if(!enabled.length)return;
        const excerpt=add(detail,'textarea','','','excerpt');
        excerpt.rows=7;excerpt.readOnly=true;excerpt.setAttribute('aria-label','阅读清单正文');
        let start=0;
        const actions=box(detail,'row');
        function part(){
            const rows=enabled.slice(start,start+20);
            excerpt.value=rows.map(r=>'#'+r.uid+' '+r.title+'\n'+r.text).join('\n\n');
            actions.replaceChildren();
            add(actions,'span',(start+1)+'–'+(start+rows.length)+' / '+enabled.length);
            if(start)button(actions,'上一页',()=>{start-=20;part();},'previous');
            if(start+20<enabled.length)button(actions,'下一页',()=>{start+=20;part();},'next');
            button(actions,'复制本页',async()=>{
                try{await doc.defaultView.navigator.clipboard.writeText(excerpt.value);return '已复制本页。';}
                catch{active();excerpt.focus?.();excerpt.select?.();return '请手动复制已选文字。';}
            },'copy-list');
        }
        part();
    }
    let scanActions;
    const unknownSwitches = '开关明细不足，请重新预览核对';
    function jumpToScan(parent, id, label) {
        const link = add(parent, 'button', label, 'quiet', id);
        link.type = 'button';
        // Focus the group, never an action. This must not request or revoke a grant.
        link.onclick = () => {
            if (busy || view.signal.aborted) return;
            try { active(); } catch { return; }
            if (!nav?.select('scan')) drawSummary();
            const target = scanActions ?? generation;
            target.tabIndex = -1;
            target.focus?.({ preventScroll: true });
            target.scrollIntoView?.({ block: 'center' });
        };
    }
    function drawLocal(data, snapshot){
        local.replaceChildren();
        const current=data.temporary??data.local;
        add(local,'strong','本聊天阅读清单'+(current?' · '+(data.suspended?'已暂停':data.temporary?'临时':'固定')+' · '+current.name:''));
        if (snapshot) {
            const state = !current ? '未使用清单' : data.suspended ? '清单已暂停' : '清单仅供阅读';
            add(local, 'p', state + '，生成快照「' + snapshot.name + '」仍获授权。' +
                (current ? '清单对照快照 · ' + (compareSnapshot(snapshot, current, '清单') ?? unknownSwitches) + '。' : '') +
                '暂停或移除清单不会撤销授权。', 'muted', 'scan-reading');
        } else add(local,'p','仅在这里筛选可阅读和复制的条目。不会更改原件、酒馆触发规则或正文提示。临时清单保留至撤销。','muted');
        const row=box(local,'row');
        const update=async action=>{await action();active();drawReading();};
        button(row,'临时使用当前组合',()=>{
            if(data.temporary&&!ask('替换现有临时清单？原先固定的清单仍保留。'))return;
            return update(()=>model.trial(draft));
        },'trial').disabled=!draft.books.length;
        if (snapshot) jumpToScan(row, 'scan-reading-jump', '查看替换或撤销入口');
        if(!current)return;
        button(row,'取回组合',()=>load(current,true),'reuse');
        button(row,data.suspended?'继续使用':'暂停清单',()=>update(model.suspend),'suspend');
        if(data.temporary)button(row,'转为固定清单',()=>{
            if(ask('固定“'+current.name+'”为本聊天的阅读清单？将替换此前固定的清单，世界书原件不变。'))return update(model.promote);
        },'promote');
        button(row,data.temporary?'撤销临时清单':'解除固定',()=>{
            if(ask('移除“'+current.name+'”？'+(data.local&&data.temporary?'将恢复“'+data.local.name+'”。':'')+'已保存的组合不变。'))return update(model.withdraw);
        },'withdraw-list');
        if (!data.suspended) {
            const books = box(local, 'row');
            current.books.forEach((item, index) => {
                button(books, '阅读 · ' + item.name, () => openBook(item.key, true), 'read-book-' + index);
            });
        }
    }
    function drawGeneration() {
        generation.replaceChildren();
        scanHint.replaceChildren();
        scanHint.hidden = true;
        scanActions = null;
        add(generation, 'strong', '本聊天生成 · 条目开关');
        const scan = host.scan;
        if (!scan?.supported) {
            add(generation, 'p', '当前宿主或聊天不支持生成快照。保存组合、使用阅读清单都不会改变生成。', 'muted');
            return;
        }
        let current;
        scanHint.hidden = false;
        try { current = scan.current(); }
        catch (error) {
            add(scanHint, 'span', '生成授权状态未知，请刷新核对。', 'muted', 'scan-status');
            add(generation, 'p', '无法核对生成授权，请刷新后重试。' + error.message, 'notice error');
            return;
        }
        const switchSummary = current && compareSnapshot(current, draft);
        add(scanHint, 'span', current ?
            '生成已授权「' + current.name + '」。当前组合对照快照 · ' + (switchSummary ?? unknownSwitches) +
            '。修改、保存或删除组合不会同步到快照。' : '生成未授权。保存组合不会改变酒馆生成。', 'muted', 'scan-status');
        jumpToScan(scanHint, 'scan-jump', current ? '查看替换或撤销入口' : '查看生成预览入口');
        add(generation, 'p', current ?
            '已授权快照「' + current.name + '」 · ' + current.books + ' 本 · ' + current.count + ' 项（开 ' +
            current.enabled + '，关 ' + current.disabled + '） · ' + new Date(current.at).toLocaleString() :
            '未授权，沿用酒馆原有设置。', '', 'scan-current');
        if (switchSummary) {
            const details = add(generation, 'details', '', '', 'scan-details');
            add(details, 'summary', '查看已授权的条目');
            const groups = new Map();
            for (const { world, uid, enabled } of current.switches) {
                if (!groups.has(world)) groups.set(world, { name: world, key: JSON.stringify(['file', world]),
                    global: null, entries: [] });
                groups.get(world).entries.push({ uid, enabled });
            }
            for (const item of groups.values()) {
                add(details, 'p', item.name + ' · ' + item.entries.map(e => '#' + e.uid + ' ' + flag(e.enabled)).join('、'), 'muted');
            }
            button(details, '取回开关为草稿', () => load({ name: current.name, books: [...groups.values()] }, true),
                'scan-to-draft');
        }
        add(generation, 'p', '仅在酒馆正常生成时，对正在扫描且身份、原文仍匹配的条目使用快照。「开」仍需满足关键词等触发条件。不接管整书全局开关，不额外加载书，不修改原件。', 'muted');
        const count = draft.books.reduce((n, item) => n + item.entries.length, 0);
        add(generation, 'p', count ? '将预览「' + (draft.name || '未命名组合') + '」的 ' + count + ' 个条目开关，包括未保存的改动。' :
            '请先在书中将至少一个条目设为开启或关闭。仅勾选或设置全局开关无效。', 'muted');
        const row = box(generation, 'row');
        scanActions = row;
        row.dataset.testid = 'worldbooks-scan-actions';
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', '本聊天生成快照操作');
        button(row, current ? '预览并替换生成快照' : '预览并用于本聊天生成', async () => {
            const applied = await scan.set(draft.name, rules(draft), view.signal);
            return applied ? '已授权生成快照，未改写原件。' : '已取消，生成授权未变。';
        }, 'scan-set', 'primary').disabled = !count;
        if (current) button(row, '撤销生成授权', async () => {
            await scan.revoke();
            return '已撤销生成授权，组合和阅读清单保留。';
        }, 'scan-revoke');
        add(generation, 'p', '停用或卸载应用也会撤销授权。', 'muted');
        return current;
    }
    function drawSummary() {
        const data = model.snapshot();
        const snapshot = drawGeneration();
        drawLocal(data, snapshot);
        dirty.textContent = ctx.scratch.draft ? '未保存' : '';
        quickSave.hidden = !nav || !ctx.scratch.draft || !book || book.embedded;
        quickSave.textContent = draft.name.trim() ? '保存组合 · ' + draft.name : '填写组合名称';
        profiles.replaceChildren();
        if (data.profiles.length) add(profiles, 'strong', '切换已存组合');
        for (const p of data.profiles) {
            const row = box(profiles, 'row');
            button(row, p.name + ' · ' + p.books.length + ' 本', () => load(p, false));
            button(row, '删除', () => { if (ask('删除组合“' + p.name + '”？原件及接管记录不变。')) return model.remove(p.name); });
        }
        summary.replaceChildren();
        add(summary, 'strong', '组合范围 · ' + draft.books.length + ' 本');
        if (!draft.books.length) add(summary, 'span', '打开一本书后设置开关。筛选与勾选不会修改原件。', 'muted');
        for (const [index, item] of draft.books.entries()) {
            const row = box(summary, 'row');
            button(row, item.name, () => openBook(item.key), 'plan-book-' + index);
            add(row, 'span', '全局' + flag(item.global) + ' · ' + item.entries.length + ' 项', 'muted');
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
            add(summary, 'strong', '原件写入 · 需要版本核对，可能影响其他聊天');
            const row = box(summary, 'row');
            button(row, '预览并临时接管', () => execute(draft), 'apply', 'primary').disabled =
                data.paused || !!data.held.length || !draft.books.length;
            button(row, data.paused ? '恢复手动应用' : '暂停应用', model.pause, 'pause');
            add(summary, 'p', '暂停只阻止新接管，不暂停生成快照。切换聊天或卸载前请手动撤回原件修改。', 'muted');
        }
        journalTitle.textContent = '接管记录 ' + data.held.length + ' · 操作日志';
        if (nav && data.held.length) journal.open = true;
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
            if(catalog?.writable && record.receipt)button(row, '核对并转为永久', () => {
                if (ask('确认保留“'+record.label+'”的原件修改？可能影响其他聊天。核对后删除本项撤回记录，不再从这里恢复。')) return model.keep(i,view.signal);
            }, 'keep-' + i);
            button(row,'仅清除记录',()=>{
                if(ask('仅清除“'+record.label+'”的撤回记录？不会核对或修改原件，也无法再从这里撤回。'))return model.forget(i);
            },'forget-'+i);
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
