import { ensure, untilAborted } from '../../core/guard.js';
import { selection } from '../../host/selection.js';

const actions = [
    ['person', 'relationship', '添加关系'], ['person', 'memory', '新建记忆'],
    ['person', 'plan', '新建日程'], ['person', 'item', '添加物品'],
    ['person', 'account', '新建账户'], ['scene', 'travel', '规划行程'],
    ['person', 'check', '打开检定表单'],
];
const expired = '聊天、候选或应用已变化，请重新选择。';
const status = 'amin.status';

function projectCheck(frame, owner, sourceId, choice, base) {
    const { model, value } = frame.entries.get(owner);
    const field = model.checkSource?.(value, sourceId, choice);
    ensure(field?.name && field.attribute, 'UNAVAILABLE', '请先保存人物和所选数字属性。');
    let number = field.number;
    if (choice.kind === 'bound') {
        const state = frame.entries.get(status);
        const rows = state.model.targets(state.value, base.preferences?.[status]?.value)
            .filter(row => row.kind === 'number' && !row.manualOnly && row.id === field.target);
        ensure(rows.length === 1, 'UNAVAILABLE', '来源已锁定或移除，请重新读取世界状态。');
        number = rows[0].value;
    }
    ensure(typeof number === 'string' && number === choice.expected, 'EXPIRED', '属性值已变化，请重新读取。');
    const coc = choice.mode === 'coc', n = Number(number);
    ensure(/^[+-]?\d+$/.test(number) && (coc ? n >= 1 && n <= 999 : n >= -10000 && n <= 10000),
        'UNAVAILABLE', coc ? 'CoC 7 技能值须为 1 至 999 的整数。' : 'D20 修正须为 −10000 至 10000 的整数。');
    return { name: field.name, attribute: field.attribute, number, mode: choice.mode };
}

function project({ model, value }, sourceId, kind) {
    let item;
    try { item = model.shortcutSource?.(value, sourceId); }
    catch { /* Never relay private source fields in a codec error. */ }
    const name = typeof item?.name === 'string' && item.name.trim();
    ensure(name && !/[\0\r\n]/u.test(name), 'UNAVAILABLE', '找不到已保存的姓名或地点。');
    if (kind === 'person') return { name };
    const { mapId, nodeId } = item;
    ensure(typeof mapId === 'string' && typeof nodeId === 'string' && !!mapId === !!nodeId,
        'UNAVAILABLE', '地点关联不完整，请先核对地图。');
    return { name, mapId, nodeId };
}

// The shell sees a disposable handle only. A new session, a different
// destination, a retry or a redraw can never redeem an old confirmation.
export function createShortcuts({ directory, scope, drafts, inspect, confirm, openApp, current, enabled }) {
    const pending = new WeakMap();
    function issue(task) {
        const handle = Object.freeze({ check() {
            const live = pending.get(handle);
            ensure(live, 'EXPIRED', expired);
            live.ready();
            return live.returnTo;
        } });
        pending.set(handle, task);
        return handle;
    }
    function bind(owner, checkView, signal) {
        if (!openApp || !enabled || !current) return;
        const source = directory.get(owner).manifest, kind = source.shortcutSource;
        if (!kind || !source.permissions.includes('references')) return;
        const routes = [];
        for (const [from, id, label] of actions) {
            if (kind !== from) continue;
            const targets = directory.list().filter(m => m.id !== owner && m.stores.includes('progress') &&
                m.permissions.includes('references') &&
                Array.isArray(m.shortcutTargets) && m.shortcutTargets.includes(id));
            if (targets.length === 1) routes.push({ id, label, target: targets[0] });
        }
        function list(request) {
            checkView();
            if (!enabled(owner)) return [];
            return routes.filter(row => request === (row.id === 'check' ? 'number' : kind) &&
                enabled(row.target.id)).map(({ id, label }) => ({ id, label }));
        }
        async function open(id, sourceId, checkSource, fieldChoice) {
            checkView();
            const route = routes.find(row => row.id === id);
            ensure(route && typeof sourceId === 'string' && sourceId, 'DENIED', '这项操作不可用。');
            const { target, label } = route, base = current(), ticket = selection(scope);
            const owners = [owner, target.id];
            const choice = id === 'check' && fieldChoice ? { ...fieldChoice } : null;
            if (id === 'check') {
                ensure(['trait', 'bound'].includes(choice?.kind) && ['dnd', 'coc'].includes(choice.mode) &&
                    typeof choice.key === 'string' && choice.key, 'DENIED', '请先选择数字属性与检定方式。');
                if (choice.kind === 'bound') {
                    ensure(owner === 'amin.characters' && source.permissions.includes('batch') && enabled(status),
                        'DENIED', '请启用状态面板后重新读取。');
                    owners.push(status);
                }
            }
            function check() {
                ensure(current() === base && owners.every(enabled), 'EXPIRED', expired);
                for (const key of owners) ensure(!drafts.get(key)?.memory.draft?.entries?.[ticket.key],
                    'DIRTY', '请先保存或放弃“' + directory.get(key).manifest.name + '”的编辑。');
            }
            const matches = record => record.token === base.token && owners.every(key =>
                record.apps[key]?.enabled && record.apps[key].instance === base.apps[key].instance &&
                record.preferences?.[key]?.version === base.preferences?.[key]?.version);
            check();
            const frame = await inspect(choice?.kind === 'bound' ? [owner, status] : [owner], check, { ticket, matches });
            function ready() {
                checkSource?.();
                checkView();
                frame.check();
            }
            await frame.verify();
            ready();
            const payload = choice ? projectCheck(frame, owner, sourceId, choice, base)
                : project(frame.entries.get(owner), sourceId, kind);
            const field = choice ? '「' + payload.name + ' · ' + payload.attribute + '」的' +
                (payload.mode === 'dnd' ? 'D20 总修正' : 'CoC 7 技能值') + ' ' + payload.number :
                (kind === 'person' ? '姓名' : '地点') + '「' + payload.name + '」' +
                (payload.mapId ? '（含关联地图和节点的定位标识）' : '');
            const yes = await untilAborted(confirm({ title: label + '？',
                description: scope.label + ' · ' + frame.label + '。仅将' + field + '交给“' + target.name +
                    '”预填表单，' + (choice ? '不会自动掷骰、保存或发送。' : '不会自动保存。'), accept: label, signal }), signal);
            if (yes !== true) return false;
            await frame.verify();
            ready();
            const instance = base.apps[owner].instance;
            const returnTo = Object.freeze({ id: owner, focusId: kind === 'scene' ? 'place:' + sourceId : sourceId,
                check() {
                    ticket.assertActive();
                    ensure(enabled(owner) && current().apps[owner]?.instance === instance, 'EXPIRED', expired);
                } });
            const task = { target: target.id, ready, frame, returnTo, payload: { id, ...payload } };
            const handle = issue(task);
            try { await openApp(target.id, { shortcutTicket: handle }); }
            finally { pending.delete(handle); }
            return task.delivered === true;
        }
        return Object.freeze({ list, open });
    }

    async function take(owner, handle) {
        const task = pending.get(handle);
        ensure(task?.target === owner, 'EXPIRED', expired);
        pending.delete(handle);
        await task.frame.verify();
        return () => {
            task.frame.check();
            task.delivered = true;
            return task.payload.id === 'check' ? { ...task.payload, verify: task.frame.verify } : task.payload;
        };
    }
    return { bind, take };
}
