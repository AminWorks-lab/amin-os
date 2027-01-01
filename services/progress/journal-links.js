import { checkLive, connect, ensure, failure, untilAborted } from '../../core/guard.js';
import { selection } from '../../host/selection.js';

const kinds = new Map([['person', '人物'], ['place', '地点'], ['item', '物品']]);
const expired = '聊天、候选或关联来源已变化，请重新核对。';
const missing = '此关联在当前候选中不可用，请检查来源应用和已保存的资料。';
const line = (s, max) => typeof s === 'string' && s.length <= max && s.trim() && !/[\p{Cc}\u2028\u2029]/u.test(s);
const key = row => row.kind + ':' + row.id;
const valid = row => kinds.has(row?.kind) && line(row.id, 160) && line(row.label, 320);

function copyLinks(rows) {
    ensure(Array.isArray(rows) && rows.length <= 96, 'DENIED', '最多关联 96 项。');
    const seen = new Set(), counts = new Map();
    const copy = [];
    for (const row of rows) {
        ensure(valid(row) && !seen.has(key(row)), 'DENIED', '关联无效或重复。');
        seen.add(key(row));
        const { kind, id, label } = row;
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
        ensure(counts.get(kind) <= 32, 'LIMIT', '每种来源最多关联 32 项。');
        copy.push({ kind, id, label });
    }
    return copy;
}

function project(entries, providers) {
    const available = new Map();
    for (const [kind, source] of providers) {
        const { value } = entries.get(source);
        const rows = kind === 'person' ? value.people : kind === 'place' ? value.places : value.items;
        for (const row of rows) {
            const label = kind === 'item' ? row.owner + ' · ' + row.name : row.name.trim();
            const link = { kind, id: row.id, label };
            if (!valid(link)) continue;
            ensure(!available.has(key(link)), 'UNAVAILABLE', missing);
            available.set(key(link), link);
        }
    }
    return available;
}

// An unavailable link stays selected with its saved label. Never substitute a
// same-name entry. A rename is shown before the user accepts the updated label.
function optionsFor(saved, available) {
    const options = [];
    function append(link, note, checked) {
        const category = kinds.get(link.kind);
        options.push({ link, choice: { title: link.label, category, checked,
            text: category + ' · 编号 ' + link.id + note } });
    }
    for (const prior of saved) {
        const live = available.get(key(prior));
        append(live ?? prior, !live ? ' · 来源不可用，保留原关联' :
            live.label !== prior.label ? ' · 原名称：' + prior.label : '', true);
        available.delete(key(prior));
    }
    for (const link of available.values()) append(link, '', false);
    return options;
}

// Only the platform can inspect the full choice list. The editor receives
// selected identity/label triples, never raw source records or model errors.
async function read(action) {
    try { return await action(); }
    catch (error) {
        if (error?.code === 'EXPIRED' || error?.code === 'CONFLICT') throw failure('EXPIRED', expired);
        if (error?.code === 'DIRTY') throw failure('DIRTY', '请先保存或放弃档案与来源中的编辑。');
        throw failure('UNAVAILABLE', missing);
    }
}

export function createJournalLinks({ directory, scope, drafts, inspect, confirm, openApp, current, enabled }) {
    const pending = new WeakMap(), origins = new WeakMap();
    function issue(task) {
        const handle = Object.freeze({ check() {
            const active = pending.get(handle);
            ensure(active, 'EXPIRED', expired);
            active.ready();
            return active.returnTo;
        } });
        pending.set(handle, task);
        return handle;
    }
    function bind(owner, checkView, life, floor) {
        if (!enabled || !current) return;
        const m = directory.get(owner).manifest;
        if (m.journalLinks !== true || !m.permissions.includes('references')) return;
        async function use(caller, kind, perform) {
            checkView();
            checkLive(caller);
            const ticket = selection(scope);
            ensure(!ticket.readOnly && (!floor || floor.index === ticket.end), 'READ_ONLY', '请在当前进度操作。');
            const base = current(), providers = new Map();
            for (const type of kind ? [kind] : kinds.keys()) {
                const targets = directory.list().filter(other => other.id !== owner && other.journalSource === type &&
                    other.permissions.includes('references') && other.stores.includes('progress'));
                if (targets.length === 1 && enabled(targets[0].id) && base.progress?.owners?.[targets[0].id])
                    providers.set(type, targets[0].id);
            }
            if (kind) ensure(providers.has(kind) && openApp, 'UNAVAILABLE', missing);
            const ids = [owner, ...providers.values()];
            const check = () => {
                ensure(current() === base && ids.every(enabled), 'EXPIRED', expired);
                if (kind) for (const id of ids) ensure(!drafts.get(id)?.memory.draft?.entries?.[ticket.key],
                    'DIRTY', '请先保存或放弃“' + directory.get(id).manifest.name + '”的编辑。');
            };
            const matches = record => record.token === base.token && ids.every(id => record.apps[id]?.enabled &&
                record.apps[id].instance === base.apps[id].instance &&
                record.preferences?.[id]?.version === base.preferences?.[id]?.version);
            check();
            const controller = new AbortController(), signal = controller.signal;
            const detach = [connect(life, controller), connect(caller, controller)];
            try {
                const frame = await read(() => inspect(ids, check, { ticket, matches }));
                const ready = () => {
                    checkLive(life);
                    checkLive(caller);
                    checkView();
                    frame.check();
                };
                await read(frame.verify);
                ready();
                const available = project(frame.entries, providers);
                return await perform({ frame, providers, available, signal, ready });
            } finally { for (const remove of detach) remove(); }
        }

        async function pickLinks({ current: existing = [], signal: caller } = {}) {
            const saved = copyLinks(existing);
            return use(caller, null, async ({ frame, available, signal, ready }) => {
                const options = optionsFor(saved, available);
                ensure(options.length, 'EMPTY', '请先在当前候选保存人物、场景地点或背包物品。');
                const selected = await untilAborted(confirm({
                    title: '关联人物、地点和物品', description: scope.label + ' · ' + frame.label +
                        '。仅将勾选项的类别、编号和名称填入档案草稿。每类最多 32 项，取消勾选可移除关联。',
                    choices: options.map(row => row.choice), linkChoices: true, signal, accept: '应用关联',
                }), signal);
                if (selected === false || selected == null) return null;
                ensure(Array.isArray(selected) && (saved.length || selected.length) && selected.length <= 96 &&
                    Array.from(selected).every(i => Number.isSafeInteger(i) && i >= 0 && i < options.length),
                    'DENIED', '请选择有效的关联。');
                const links = copyLinks(selected.map(i => options[i].link));
                await read(frame.verify);
                ready();
                return { links, verify: ready };
            });
        }

        async function openLink(request, { recordId, signal: caller } = {}) {
            const [link] = copyLinks([request]);
            ensure(line(recordId, 160), 'DENIED', '请从已保存的档案记录打开关联。');
            return use(caller, link.kind, async ({ frame, providers, available, signal, ready }) => {
                const { model, value } = frame.entries.get(owner);
                const stored = model.journalLinks(value, recordId);
                ensure(stored.some(row => key(row) === key(link) && row.label === link.label),
                    'DENIED', '请先保存这条档案关联。');
                const live = available.get(key(link));
                ensure(live, 'UNAVAILABLE', missing);
                const target = providers.get(link.kind);
                if (live.label !== link.label) {
                    const yes = await untilAborted(confirm({ title: '来源名称已变更，继续定位？',
                        description: '原名称「' + link.label + '」，当前为「' + live.label +
                            '」。编号相同，打开来源不会修改已保存的档案。', accept: '打开来源', signal }), signal);
                    if (yes !== true) return false;
                }
                await read(frame.verify);
                ready();
                const focus = link.kind === 'place' ? 'place:' + link.id : link.id;
                const ticket = selection(scope), instance = current().apps[owner].instance;
                const returnTo = Object.freeze({ id: owner, journalOrigin: true, check() {
                    ticket.assertActive();
                    ensure(enabled(owner) && current().apps[owner]?.instance === instance, 'EXPIRED', expired);
                } });
                origins.set(returnTo, { owner, recordId, link });
                const task = { target, frame, ready, focus, returnTo };
                const handle = issue(task);
                try { await openApp(target, { linkTicket: handle }); }
                finally { pending.delete(handle); }
                return task.delivered === true;
            });
        }
        return Object.freeze({ pickLinks, openLink });
    }

    async function take(owner, handle, checkView) {
        const task = pending.get(handle);
        ensure(task?.target === owner, 'EXPIRED', expired);
        pending.delete(handle);
        await read(task.frame.verify);
        return () => {
            checkView();
            task.frame.check();
            ensure(!task.delivered, 'EXPIRED', expired);
            task.delivered = true;
            return task.focus;
        };
    }
    // Returning to the exact private record the user just left is distinct
    // from searching records made visible to other apps. Only this session
    // can issue the handle, and an edited/deleted link no longer qualifies.
    function takeOrigin(owner, handle, view) {
        const origin = origins.get(handle);
        ensure(origin?.owner === owner, 'EXPIRED', expired);
        origins.delete(handle);
        handle.check();
        const { saved, draft } = view.read();
        const matches = value => value?.records?.some(r => r.id === origin.recordId && !r.draft &&
            r.links?.some(link => key(link) === key(origin.link) && link.label === origin.link.label));
        ensure(matches(saved) && (!draft || matches(draft)), 'EXPIRED', '原档案关联已更改，请重新选择。');
        return origin.recordId;
    }
    return { bind, take, takeOrigin };
}
