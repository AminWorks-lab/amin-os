import { checkLive, ensure, uniqueId, untilAborted } from '../core/guard.js';
import { createScanControl } from './world-scan.js';
import { supportsWorldScan } from './prompts.js';

const valid = x => typeof x === 'string' && x.trim() && x.length <= 512 && !/[\x00-\x1f]/.test(x);
const requireData = ok => ensure(ok, 'WORLD_DATA', '世界书标识、条目或版本无效，已停止操作。');
const changed = () => { throw Error('原件、绑定或宿主接口已变化，请刷新后重新核对。'); };
const flag = value => value ? '开' : '关';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const grouped = ctx => ctx.groupId != null && ctx.groupId !== '';

function directory(ctx, wi) {
    const settings = wi?.world_info ?? ctx.worldInfoSettings?.world_info ?? ctx.worldInfoSettings;
    const globals = wi?.selected_world_info ?? ctx.worldInfoSettings?.selected_world_info ?? settings?.globalSelect;
    const names = wi?.world_names ?? ctx.worldNames;
    const books = new Map();
    function add(name, source, card) {
        if (!valid(name)) return;
        const key = JSON.stringify(card ? ['card', card.avatar] : ['file', name]);
        if (!books.has(key)) books.set(key, { key, name, sources: [], embedded: !!card,
            global: !card && Array.isArray(globals) ? globals.includes(name) : null });
        const row = books.get(key);
        if (source && !row.sources.includes(source)) row.sources.push(source);
        if (card) row.original = card.data.character_book;
    }
    add(ctx.chatMetadata?.world_info, '聊天');
    add(ctx.powerUserSettings?.persona_description_lorebook, '人格');
    const group = grouped(ctx) && ctx.groups?.find(g => String(g.id) === String(ctx.groupId));
    const cards = grouped(ctx) ? (ctx.characters ?? []).filter(c => c && Array.isArray(group?.members) &&
        group.members.includes(c.avatar)) : [ctx.characters?.[ctx.characterId]];
    for (const card of cards) {
        if (!valid(card?.avatar)) continue;
        const who = card.name || card.avatar;
        const primary = card.data?.extensions?.world;
        add(primary, '角色 · ' + who);
        const extras = settings?.charLore?.find?.(c => c.name === card.avatar.replace(/\.[^.]+$/, ''))?.extraBooks;
        if (Array.isArray(extras)) for (const name of extras) add(name, '附加 · ' + who);
        if (!primary && card.data?.character_book?.entries) add(card.data.character_book.name || who, '卡内 · ' + who, card);
    }
    if (Array.isArray(globals)) for (const name of globals) add(name);
    if (Array.isArray(names)) for (const name of names) add(name);
    return { books, complete: Array.isArray(names), globalsKnown: Array.isArray(globals) };
}

function control(value) {
    requireData(typeof value?.enabled === 'boolean' && valid(value.revision) &&
        (value.operation === null || valid(value.operation)));
    return { enabled: value.enabled, revision: value.revision, operation: value.operation };
}

function entries(table, transactional, selected) {
    requireData(table && typeof table === 'object' && Object.keys(table).length <= 10000);
    const seen = new Set();
    return Object.entries(table).map(([key, row]) => {
        requireData(row && typeof row === 'object');
        const uid = String(row.uid ?? row.id ?? (Array.isArray(table) && transactional ? '' : key));
        requireData(valid(uid) && !seen.has(uid));
        seen.add(uid);
        const title = String(row.comment || row.name || '条目 ' + uid)
            .replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/gu, ' ').slice(0, 512);
        const keys = row.key ?? row.keys;
        const state = transactional ? control(row) : { enabled: !row.disable && !row.disabled && row.enabled !== false };
        return { uid, title, text: String(row.content ?? ''), keys: Array.isArray(keys) ? keys.join('、') : '',
            ...state, ...(selected?.has(uid) ? { source: row } : {}) };
    });
}

// Stock edit replaces the entire book without a version guard. Never emulate
// conditional writes by racing a second GET against that endpoint.
export function createWorldbooks({ scope, context, assertActive, signal, confirm, scanStore, shelfStorage = () => globalThis.localStorage }) {
    const check = () => { checkLive(signal); assertActive(); };
    const live = () => { check(); return context(); };
    // The shelf is deliberately separate from chat data. Never fall back to
    // a display name, a group member, or an unscoped storage key.
    function character() {
        const ctx=live();
        if(grouped(ctx))return null;
        const card=ctx.characters?.[ctx.characterId];
        if(!valid(card?.avatar))return null;
        let parts;
        try {parts=JSON.parse(scope.key);}catch{return null;}
        if(!Array.isArray(parts))return null;
        const [account,type,owner]=parts;
        if(type!=='character'||owner!==card.avatar||!Array.isArray(account)||
            !['user','profile'].includes(account[0])||!valid(account[1]))return null;
        return {label:card.name||owner,key:'amin.worldbooks.shelf.v1:'+JSON.stringify([account,owner])};
    }
    function shelf() {
        const who=character();
        ensure(who,'WORLD_SCOPE','当前没有可核对的单聊角色。');
        const store=shelfStorage();
        ensure(store,'WORLD_SCOPE','当前浏览器无法使用本机角色组合。');
        const raw=store.getItem(who.key);
        return {who,store,raw};
    }
    function readShelf(){
        return shelf().raw;
    }
    function writeShelf(previous,next){
        const {who,store,raw}=shelf();
        ensure(raw===previous,'WORLD_STALE','另一窗口已修改角色组合，请重新读取。');
        ensure(next===null || (typeof next==='string'&&next.length<=1500000),'WORLD_SIZE','角色组合过大，请精简后保存。');
        if(next===null)store.removeItem(who.key);
        else store.setItem(who.key,next);
        ensure(readShelf()===next,'WORLD_VERIFY','本机组合读回不一致，请重新读取。');
    }
    let wi;
    const bridge = () => {
        const ctx = live(), api = ctx.aminWorldbookTransactionsV1;
        return !grouped(ctx) && typeof api?.read === 'function' && typeof api?.compareAndSet === 'function' &&
            typeof confirm === 'function' ? api : null;
    };
    async function list() {
        const ctx = live();
        if (!ctx.aminPreview && !wi && typeof window !== 'undefined') {
            try { wi = await import('/scripts/world-info.js'); } catch { /* bindings remain readable */ }
        }
        const { books, complete, globalsKnown } = directory(live(), wi);
        return { books: [...books.values()].map(({ original, ...item }) => item), complete, globalsKnown,
            writable: !!bridge(), group: grouped(live()), character:character()?.label };
    }
    async function read(key, selected) {
        const ctx = live(), item = directory(ctx, wi).books.get(key);
        if (!item) changed();
        const { original, ...info } = item;
        if (original) return { ...info, rows: entries(original.entries, false) };
        const api = bridge();
        let data;
        if (api) data = await untilAborted(api.read(item.name, { signal }), signal);
        else if (ctx.aminPreview) data = await untilAborted(ctx.readPreviewWorld(item.name), signal);
        else {
            ensure(typeof ctx.getRequestHeaders === 'function', 'WORLD_READ', '宿主未提供世界书读取接口。');
            const response = await fetch('/api/worldinfo/get', { method: 'POST', headers: ctx.getRequestHeaders(),
                body: JSON.stringify({ name: item.name }), cache: 'no-store', mode: 'same-origin', redirect: 'error', signal });
            ensure(response.ok, 'WORLD_READ', '读取失败，请核对世界书是否仍然存在。');
            check();
            data = await response.json();
        }
        if (api !== bridge() || !same(item, directory(live(), wi).books.get(key))) changed();
        if (api) {
            requireData(data?.name === item.name && valid(data.id));
            return { ...info, id: data.id, global: data.global.enabled, switch: control(data.global), rows: entries(data.entries, true) };
        }
        return { ...info, rows: entries(data?.entries, false, selected) };
    }
    async function inspect(rules, undo, readonly = false) {
        requireData(Array.isArray(rules) && rules.length > 0 && rules.length <= 10000);
        const seen = new Set(), books = new Map(), changes = [], skipped = [];
        for (const rule of rules) {
            const { key, uid } = rule;
            const target = JSON.stringify([key, uid]);
            requireData(!seen.has(target) && (uid === null || valid(uid)));
            seen.add(target);
            if (!books.has(key)) {
                requireData(books.size < 128);
                const data = await read(key);
                books.set(key, { id: data.id, name: data.name, switch: data.switch ?? { enabled: data.global },
                    rows: new Map(data.rows.map(r => [r.uid, { ...controlForPreview(r), title: r.title }])) });
            }
            const book = books.get(key);
            const row = uid === null ? book.switch : book.rows.get(uid);
            const label = book.name + ' · ' + (uid === null ? '全局启用' : '#' + uid + ' ' + (row?.title ?? '条目已移除'));
            if (readonly) {
                requireData(typeof rule.enabled === 'boolean');
                if (!row || row.enabled == null || (rule.id && rule.id !== book.id)) {
                    skipped.push(label + ' · 当前状态无法核实，组合设为' + flag(rule.enabled));
                } else if (row.enabled !== rule.enabled) {
                    changes.push({ label, before: row.enabled, after: rule.enabled });
                }
                continue;
            }
            if (undo && (!row || rule.id !== book.id || row.operation !== rule.operation || row.enabled !== rule.after ||
                (rule.receipt && rule.receipt !== row.revision))) {
                skipped.push(label + ' · 非本次改动，保留现状');
                continue;
            }
            if (!book.id || !row || (rule.id && rule.id !== book.id)) changed();
            const after = undo ? rule.before : rule.enabled;
            requireData(typeof after === 'boolean');
            if (row.enabled === after) continue;
            changes.push({ key, id: book.id, name: book.name, uid, label, revision: row.revision, before: row.enabled, after });
        }
        return { changes, skipped };
    }
    function controlForPreview(row) {
        return { enabled: row.enabled, operation: row.operation, revision: row.revision };
    }
    async function preview(input) {
        const { changes, skipped } = await inspect(structuredClone(input), false, true);
        check();
        return [...changes.map(c => c.label + '　' + flag(c.before) + ' → ' + flag(c.after)), ...skipped];
    }
    async function apply(input, { undo = false, prepare, view } = {}) {
        const api = bridge();
        ensure(api, 'WORLD_READONLY', '当前宿主只读，未修改原件。');
        const rules = structuredClone(input);
        const checkView = () => { checkLive(view); if (bridge() !== api) changed(); };
        checkView();
        const plan = await inspect(rules, undo);
        checkView();
        const { changes, skipped } = plan;
        if (!changes.length && !skipped.length) return { records: [], skipped };
        const approved = await confirm({
            title: undo ? '撤回仍由本聊天接管的开关？' : '临时修改世界书原件？',
            description: scope.label + ' · 修改可能影响其他聊天。切换聊天或卸载不会自动恢复，请回本聊天手动撤回。' +
                (undo ? '跳过项只解除记录，不覆盖外部操作。' : ''),
            preview: [...changes.map(c => c.label + '　' + flag(c.before) + ' → ' + flag(c.after)), ...skipped].join('\n'),
            signal: view ? AbortSignal.any([view, signal]) : signal, dangerous: true, accept: undo ? '确认撤回' : '确认修改原件',
        });
        checkView();
        if (approved !== true) return null;
        if (!same(plan, await inspect(rules, undo))) changed();
        checkView();
        if (!changes.length) return { records: [], skipped };
        const operation = uniqueId();
        const records = changes.map(c => ({ ...c, operation }));
        // Journal before dispatch. Even an interrupted or ambiguous response
        // leaves enough information to check ownership without replaying it.
        await prepare(structuredClone(records));
        checkView();
        const ok = await untilAborted(api.compareAndSet(structuredClone(records), { signal }), signal);
        check();
        ensure(ok === true && bridge() === api, 'WORLD_WRITE', '写入未确认，请核对接管记录。');
        const verified = new Map();
        for (const record of records) {
            if (!verified.has(record.key)) verified.set(record.key, await read(record.key));
            const book = verified.get(record.key);
            const row = record.uid === null ? book.switch : book.rows.find(r => r.uid === record.uid);
            ensure(bridge() === api && book.id === record.id && row?.enabled === record.after &&
                row.operation === operation && row.revision !== record.revision,
                'WORLD_VERIFY', '原件读回不一致，未确认成功，请核对接管记录。');
            record.receipt = row.revision;
        }
        return { records, skipped };
    }
    async function verifyHeld(record,view) {
        const api=bridge();
        ensure(api && valid(record.receipt),'WORLD_READONLY','此项尚未读回，不能转为永久。');
        checkLive(view);
        const {changes,skipped}=await inspect([record],true);
        checkLive(view);
        if(api!==bridge()||changes.length!==1||skipped.length)changed();
    }
    const scan = createScanControl({ scope, store: scanStore, check, signal, confirm, read,
        supported: () => typeof confirm === 'function' && !bridge() && supportsWorldScan(live()) });
    return Object.freeze({ list, read: key => read(key), preview, apply, verifyHeld, readShelf, writeShelf, scan });
}
