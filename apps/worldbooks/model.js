const text = value => typeof value === 'string' && value.trim() && value.length <= 512 && !/[\x00-\x1f]/.test(value);
const valid = ok => { if (!ok) throw Error('组合格式无效、编号重复或范围过大，请检查后重试。'); };
export const empty = () => ({ profiles: [], held: [], paused: false, log: [] });

// A transferable combination has no host operation ids, source text, access
// grants or chat identifiers. Imported switches always start as local edits.
export function profile(input, portable = false) {
    valid(text(input?.name) && Array.isArray(input.books) && input.books.length <= 128);
    const seen = new Set();
    let count = 0;
    const books = input.books.map(book => {
        valid(text(book?.name) && book.key === JSON.stringify(['file', book.name]) && !seen.has(book.key) &&
            (book.global === null || typeof book.global === 'boolean') && Array.isArray(book.entries));
        seen.add(book.key);
        const ids = new Set();
        const entries = book.entries.map(entry => {
            valid(text(entry?.uid) && !ids.has(entry.uid) && typeof entry.enabled === 'boolean' && ++count <= 10000);
            ids.add(entry.uid);
            return { uid: entry.uid, enabled: entry.enabled };
        });
        const copy = { key: book.key, name: book.name, global: book.global, entries };
        if (!portable && book.picked != null) {
            valid(Array.isArray(book.picked) && book.picked.every(text) && book.picked.length <= 10000);
            copy.picked = [...new Set(book.picked)];
        }
        if (!portable && book.id != null) {
            valid(text(book.id));
            copy.id = book.id;
        }
        return copy;
    });
    return { name: input.name, books };
}

export const share = value => JSON.stringify({ format: 'amin-worldbooks/1', profile: profile(value, true) }, null, 2);
export function parseShare(raw) {
    valid(typeof raw === 'string' && raw.length <= 1500000);
    const value = JSON.parse(raw);
    valid(value?.format === 'amin-worldbooks/1');
    return profile(value.profile, true);
}

export function shelfProfiles(raw) {
    if(raw===null)return [];
    valid(typeof raw==='string' && raw.length<=1500000);
    const data=JSON.parse(raw);
    valid(data?.format==='amin-character-worldbooks/1' && Array.isArray(data.profiles) && data.profiles.length<=64);
    const items=data.profiles.map(item=>profile(item,true));
    valid(items.length===new Set(items.map(p=>p.name)).size);
    return items;
}
export function updateShelf(raw,input,remove=false) {
    const items=shelfProfiles(raw).filter(p=>p.name!==input.name);
    if(!remove)items.unshift(profile(input,true));
    valid(items.length<=64);
    const next=items.length?JSON.stringify({format:'amin-character-worldbooks/1',profiles:items}):null;
    valid(!next||next.length<=1500000);
    return next;
}

// These switches project a separate local reading list. They never become
// host operations, prompt injections or world-info activation decisions.
export function readingList(value,book) {
    const active=value.temporary??value.local;
    if(!active || value.suspended || book.embedded)return null;
    const cfg=active.books.find(entry=>entry.key===book.key);
    if(!cfg)return null;
    if(cfg.id && cfg.id!==book.id)return {stale:true};
    const switches=new Map(cfg.entries.map(item=>[item.uid,item.enabled]));
    const rows=book.rows.map(item=>({...item,enabled:switches.get(item.uid)??item.enabled}));
    const ids=new Set(rows.map(item=>item.uid));
    return {global:cfg.global??book.global,rows,missing:cfg.entries.filter(item=>!ids.has(item.uid)).length};
}

export function rules(value) {
    return profile(value).books.flatMap(({ key, id, global, entries }) => [
        ...(global === null ? [] : [{ key, id, uid: null, enabled: global }]),
        ...entries.map(entry => ({ key, id, ...entry })),
    ]);
}

// A scan exposes switch identities, not its source signatures. Comparing these
// cannot establish that the current book or its contents are still the same.
export function compareSnapshot(current, combination, label = '组合') {
    const switches = current?.switches;
    if (!Array.isArray(switches) || !switches.length || switches.length !== current.count) return null;
    const remaining = new Map();
    for (const item of switches) {
        if (!text(item?.world) || !text(item.uid) || typeof item.enabled !== 'boolean') return null;
        const key = JSON.stringify([item.world, item.uid]);
        if (remaining.has(key)) return null;
        remaining.set(key, item.enabled);
    }
    let extra = 0, changed = 0;
    for (const book of combination.books) {
        for (const item of book.entries) {
            const key = JSON.stringify([book.name, item.uid]);
            if (!remaining.has(key)) extra++;
            else if (remaining.get(key) !== item.enabled) changed++;
            remaining.delete(key);
        }
    }
    return [
        extra && '仅' + label + '有 ' + extra + ' 项',
        remaining.size && '仅快照有 ' + remaining.size + ' 项',
        changed && '开关不同 ' + changed + ' 项',
    ].filter(Boolean).join('、') || '书名、条目编号和开关相同，未核对原件';
}

export function editBook(value, book, global, selected, action, picked = selected) {
    if (book.embedded) throw Error('卡内世界书仅供查看。');
    const old = value.books.find(b => b.key === book.key);
    if (old?.id && old.id !== book.id) throw Error('同名书的标识已变化，请移除旧书后重新选择。');
    const settings = new Map(old?.entries.map(e => [e.uid, e.enabled]));
    if (action === 'only') {
        if (!selected.size || !book.rows.some(r => selected.has(r.uid))) throw Error('请先勾选要开启的条目。');
        settings.clear();
        for (const row of book.rows) settings.set(row.uid, selected.has(row.uid));
    } else if (action !== undefined) {
        for (const uid of selected) {
            if (action === null) settings.delete(uid);
            else settings.set(uid, action);
        }
    }
    const item = { key: book.key, name: book.name, global, picked: [...picked],
        entries: [...settings].map(([uid, enabled]) => ({ uid, enabled })) };
    if (book.id) item.id = book.id;
    return [...value.books.filter(b => b.key !== book.key), item];
}

export function filterRows(rows, query, mode, selected) {
    const needle = query.trim().toLocaleLowerCase();
    return rows.filter(row => (mode === 'all' || (mode === 'picked' ? selected.has(row.uid) : row.enabled === (mode === 'on'))) &&
        [row.uid, row.title, row.keys, row.text].some(field => field.toLocaleLowerCase().includes(needle)));
}

export function manager(ctx) {
    const host = ctx.host.worldbooks;
    let { value, version } = ctx.store.read();
    value ??= empty();
    valid(Array.isArray(value.profiles) && Array.isArray(value.held) && Array.isArray(value.log) && typeof value.paused === 'boolean');
    value.profiles.forEach(p => profile(p));
    for(const selection of [value.temporary,value.local])if(selection!=null)profile(selection);
    valid(value.suspended===undefined||typeof value.suspended==='boolean');
    let running = false;
    async function persist(patch, detail) {
        ctx.assertActive();
        const log = [{ at: new Date().toISOString(), detail }, ...value.log].slice(0, 50);
        const next = { ...value, ...patch, log };
        const saved = await ctx.store.write(next, version);
        ctx.assertActive();
        version = saved.version;
        value = next;
    }
    async function run(fn) {
        if (running) throw Error('请等待上一项操作完成。');
        running = true;
        try { return await fn(); } finally { running = false; }
    }
    return {
        snapshot: () => structuredClone(value),
        trial: input=>run(()=>{
            const temporary=profile(input);
            valid(temporary.books.length);
            return persist({temporary,suspended:false},'试用本聊天阅读清单 · '+temporary.name);
        }),
        suspend: ()=>run(()=>persist({suspended:!value.suspended},value.suspended?'继续使用阅读清单':'暂停阅读清单')),
        promote: ()=>run(()=>{
            valid(value.temporary);
            return persist({local:value.temporary,temporary:null},'固定本聊天阅读清单 · '+value.temporary.name);
        }),
        withdraw: ()=>run(()=>persist(value.temporary?{temporary:null}:{local:null,suspended:false},
            value.temporary?'撤销临时阅读清单':'解除固定阅读清单')),
        save: input => run(() => {
            const next = profile(input);
            return persist({ profiles: [next, ...value.profiles.filter(p => p.name !== next.name)] }, '保存组合 · ' + next.name);
        }),
        remove: name => run(() => persist({ profiles: value.profiles.filter(p => p.name !== name) }, '删除组合 · ' + name)),
        pause: () => run(() => persist({ paused: !value.paused }, value.paused ? '允许手动应用' : '暂停手动应用')),
        keep: (index,view) => run(async () => {
            const record = value.held[index];
            valid(record);
            await host.verifyHeld(record,view);
            return persist({ held: value.held.filter(item => item !== record) }, '已核对，转为永久 · ' + record.label);
        }),
        forget: index=>run(()=>{
            const record=value.held[index];
            valid(record);
            return persist({held:value.held.filter(item=>item!==record)},'仅清除本地撤回记录 · '+record.label);
        }),
        change: (input, view, index) => run(async () => {
            const undo = input === null;
            if (!undo && (value.paused || value.held.length)) throw Error('请先解除暂停，并处理现有接管记录。');
            const targets = undo ? value.held.filter((_, i) => index == null || index === i) : rules(input);
            if (!targets.length) throw Error('尚未指定任何开关。');
            const action = undo ? '撤回' : '接管';
            const result = await host.apply(targets, { undo, view, prepare: records => persist(
                undo ? {} : { held: records }, action + '待核对 · ' + records.length + ' 项') });
            if (!result) return '已取消，未发出写入。';
            const { records, skipped } = result;
            const count = records.length;
            if (!count && !skipped.length) return '原件已符合组合，无需修改。';
            const detail = action + '已读回 ' + count + ' 项，跳过 ' + skipped.length + ' 项。';
            await persist({ held: undo ? value.held.filter(item => !targets.includes(item)) : records },
                detail + [...records.map(r => r.label), ...skipped].slice(0, 6).join('、').slice(0, 600));
            return detail;
        }),
    };
}
