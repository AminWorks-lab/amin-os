import { ensure, object } from '../../core/guard.js';
import { sha256HexSync } from './digest.js';
import { initializationFields, blankField } from './initialization.js';

const MAP = 'amin.map', SCENE = 'amin.scene', EFFECTS = 'amin.effects', DICE = 'amin.dice',
    STATUS = 'amin.status', CHARACTER = 'amin.characters', JOURNAL = 'amin.journal', LINK = 'amin.linkage';
const permissions = {
    [MAP]: { owners: [MAP, SCENE, EFFECTS], queries: ['amin.scene.sceneChoices', 'amin.scene.minutes', 'amin.effects.expiring'],
        commands: ['amin.map.move', 'amin.scene.travel'] },
    [DICE]: { queries: ['amin.scene.minutes', 'amin.journal.tasks', 'amin.effects.pending', 'amin.dice.blocks'],
        commands: ['amin.dice.receipt', 'amin.effects.settle', 'amin.journal.settleTask', 'amin.scene.advance'] },
    [EFFECTS]: { queries: ['amin.scene.minutes', 'amin.dice.blocks'], commands: [] },
    [CHARACTER]: { owners: [STATUS], queries: [], commands: [] },
    [LINK]: { queries: [], commands: [] },
};
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const denial = '这个应用不能执行所请求的操作。';
const clone = value => structuredClone(value);

export function allowedOwners(source, list) {
    const policy = permissions[source];
    ensure(policy, 'DENIED', denial);
    return list.filter(({ id }) => !policy.owners || policy.owners.includes(id));
}

function travelCheck(commands, entries) {
    const [first, second] = commands;
    ensure(commands.length === 2 && first?.owner === MAP && first.method === 'move' &&
        second?.owner === SCENE && second.method === 'travel' && equal(first.arg, second.arg.route),
        'TRAVEL', '地图和场景必须使用同一条路线，一起出发。');
    const { value, model } = entries.get(MAP);
    const { to, minutes, reason } = second.arg;
    const end = model.currentLocation(model.move(clone(value), first.arg));
    ensure(end && end.id === to?.id && end.mapId === to.mapId && end.name === to.name &&
        Number.isSafeInteger(minutes) && minutes > 0 && (minutes === model.estimate(first.arg, model.speedKmh(value.travel)) ||
            typeof reason === 'string' && reason.trim()), 'TRAVEL', '目的地或时长不匹配，请重新规划。');
}

function diceCheck(commands, entries) {
    const receipt = commands.at(-1);
    ensure(commands.length >= 2 && receipt?.owner === DICE && receipt.method === 'receipt' &&
        commands.filter(c => c.method === 'receipt').length === 1, 'SETTLEMENT', '每次结算需要一个独立的行动回执。');
    const unique = new Set();
    for (const { method, arg } of commands) {
        if (method !== 'applyTarget') {
            ensure(!unique.has(method), 'SETTLEMENT', '结算步骤重复。');
            unique.add(method);
        }
        if (method === 'applyTarget' || method === 'settleTask') ensure(
            (method === 'applyTarget' ? arg.batch : arg.receipt) === receipt.arg.id,
            'SETTLEMENT', '本次结算回执不匹配。');
        if (method === 'settle') {
            const clock = entries.get(SCENE);
            ensure(arg.nowMinutes === (clock?.model.minutes(clock.value) ?? null), 'SETTLEMENT', '剧情时钟已变化，请重新核对。');
        }
    }
}

// Only the built-in adapters below can obtain a frame. Never dispatch a
// caller-supplied property name as an unchecked method on an app's module.
export function transaction({ source, frame, list, prefs, preferenceVersion, assertActive, caller, refresh, background = false,
    permitted = () => true, canWrite = () => true, mayAuto }) {
    const policy = permissions[source];
    const known = new Map(), hints = new Map();
    const digest = (owner, target) => sha256HexSync(JSON.stringify(['analysis/1', frame.key, owner, target]));
    const applied = (owner, target) => !!frame.receipts.get(owner)?.has(digest(owner, target));
    const owners = list.map(({ id, name }) => {
        const { model, value } = frame.entries.get(id);
        let targets = source !== MAP && model.targets ? model.targets(clone(value), prefs(id)) : [];
        if (source !== LINK) targets = targets.filter(t => t.kind === 'number');
        const table = new Map();
        for (const target of targets) {
            ensure(typeof target.id === 'string' && typeof target.value === 'string' &&
                typeof target.title === 'string' && !table.has(target.id), 'INVALID_TARGET', '可修改字段的标识重复或格式无效。');
            // Character bindings, effect cycles and dice settlements choose
            // status numbers by ID in the foreground, never by matching text.
            const statusReview = id === STATUS && (source === CHARACTER || source === EFFECTS || source === DICE);
            if (target.manualOnly && (background || (source !== LINK && !statusReview))) continue;
            if (permitted(id, target)) {
                if (background && mayAuto && id === STATUS && targets.filter(t => t.title === target.title).length !== 1) {
                    ensure(false, 'AMBIGUOUS', '自动分析字段存在相同名称，请手动确认。');
                }
                table.set(target.id, clone(target));
            }
        }
        known.set(id, table);
        const generation = source === LINK && !background && model.generationSpec && model.applyGeneration ?
            clone(model.generationSpec(clone(value))) : null;
        if (generation) {
            const fields = initializationFields(id, table.values(), value);
            hints.set(id, new Set(fields));
            generation.fields = frame.receipts.get(id)?.size ? fields.filter(t => !applied(id,t)) : fields;
        }
        return { id, name, targets: clone([...table.values()]), generation };
    });
    let used = false, busy = false;
    const check = () => {
        ensure(!used, 'EXPIRED', '这次联动已经完成，请重新打开。');
        assertActive();
        frame.check();
    };
    const verify = async () => { check(); await frame.verify(); check(); };
    // Only the foreground review that was granted access to saved status
    // fields can ask for the applicable rules. The session token covers
    // preferences, owner instances and their enabled state throughout.
    const status = source === LINK && !background && known.get(STATUS)?.size && frame.entries.get(STATUS);
    const statusRules = status?.model?.analysisRules && preferenceVersion ? ({ role, user } = {}) => {
        check();
        const rows = status.model.analysisRules(prefs(STATUS), { role, user });
        return { version: preferenceVersion(STATUS), rows: clone(rows) };
    } : undefined;
    function query(owner, method, arg) {
        check();
        const entry = frame.entries.get(owner);
        ensure(entry && policy.queries.includes(owner + '.' + method) &&
            typeof entry.model[method] === 'function', 'DENIED', denial);
        if (method === 'expiring') {
            const clock = frame.entries.get(SCENE);
            ensure(clock && Number.isSafeInteger(arg?.from) && Number.isSafeInteger(arg.to) &&
                arg.from === clock.model.minutes(clock.value) && arg.to > arg.from && arg.to - arg.from <= 52560000,
                'TRAVEL', '请使用当前场景时钟和已核对的行程。');
        }
        return clone(entry.model[method](clone(entry.value), clone(arg)));
    }
    function prepare(input, auto = false) {
        check();
        ensure(!frame.readOnly, 'READ_ONLY', '历史楼层只供查看。');
        const commands = clone(input);
        ensure(Array.isArray(commands) && commands.length && commands.length <= 120 &&
            commands.every(c => object(c) && typeof c.method === 'string' && frame.entries.has(c.owner) && object(c.arg)),
            'INVALID_BATCH', '联动条目为空、过多或应用未启用。');
        if (source === MAP) travelCheck(commands, frame.entries);
        if (source === DICE) diceCheck(commands, frame.entries);
        if (auto) ensure(background && source === LINK && mayAuto?.(commands) === true, 'DENIED', '此建议需要手动确认。');
        if (commands.some(c => c.method === 'applyGeneration')) ensure(commands.every(c => c.method === 'applyGeneration'),
            'DENIED', '联合初始化不能混入其他操作。');
        const modes = new Set(commands.filter(c => c.method === 'applyGeneration').map(c => c.arg.mode ?? 'add'));
        ensure(modes.size <= 1 && [...modes].every(m => ['add','fill','update'].includes(m)),
            'DENIED', '建档模式无效或不一致。');
        const values = {}, claims = {}, seen = new Set(), proof = new Map();
        for (const { owner, method, arg, anchor, witness } of commands) {
            const entry = frame.entries.get(owner), { model } = entry;
            let citation;
            if (witness) {
                ensure(source === LINK && method !== 'applyGeneration' && typeof frame.cite === 'function',
                    'DENIED', '无法核对原句。');
                citation = frame.cite(witness.at, witness.quote);
                const { at, quote } = witness, digest = sha256HexSync(quote);
                proof.set(at + '/' + digest, { at, length: quote.length, digest });
            }
            const value = clone(values[owner] ?? entry.value);
            let next;
            const patch = method === 'applyGeneration' && Object.hasOwn(arg, 'after');
            if (patch) {
                ensure(source === LINK && !background && hints.get(owner)?.has(arg.id) &&
                    (arg.mode === 'update' || (arg.mode === 'fill' && blankField(arg.before))) &&
                    typeof arg.after === 'string' && arg.after.trim() &&
                    Object.keys(arg).every(k => ['mode','id','before','after','source'].includes(k)),
                    'DENIED', '只能补空白或更新已选的建档字段，不能清空原值。');
            }
            if (method === 'applyTarget' || patch) {
                const target = known.get(owner)?.get(arg.id), key = digest(owner, arg.id);
                ensure([LINK, DICE, CHARACTER].includes(source) && target && canWrite(owner, arg.id) && !seen.has(key) &&
                    typeof model.applyTarget === 'function', 'DENIED', '目标未授权、已锁定或在同一批中重复。');
                ensure(!auto || !target.manualOnly, 'DENIED', '这个字段需要手动确认。');
                ensure(owner !== JOURNAL || !target.manualOnly, 'DENIED', '新增档案需要单独校验本楼原句。');
                ensure(target.value === arg.before && typeof arg.after === 'string' && arg.before !== arg.after,
                    'CONFLICT', '目标已变更，或建议没有实际变化。');
                seen.add(key);
                if (source === LINK) {
                    ensure(owner !== 'amin.inventory' || !arg.id.endsWith('.balance'), 'DENIED', '请按原文核对整笔购入。');
                    ensure(!applied(owner, arg.id), 'REPLAY', '本条回复中的这个字段已处理过，不能重复入账。');
                    (claims[owner] ??= []).push(key);
                    arg.batch = key;
                }
                if (patch && owner === JOURNAL) {
                    const row = value.records.find(r => r.id + ':body' === arg.id);
                    next = model.applyGeneration(value, { kind:row.kind, body:arg.after },
                        { targetId:row.id, mode:arg.mode, source:arg.source });
                } else {
                    next = model.applyTarget(value, arg, prefs(owner));
                }
            } else if (method === 'appendJournal') {
                ensure(source === LINK && !background && !auto && owner === JOURNAL && model.appendJournal &&
                    citation && ['clue','task'].includes(arg.kind) && Object.keys(arg).length === 3 &&
                    typeof arg.title === 'string' && typeof arg.body === 'string',
                    'DENIED', '请按本楼原句手动核对新增线索或任务。');
                const id = 'add-' + arg.kind, key = digest(owner, id);
                ensure(known.get(owner)?.get(id)?.manualOnly && canWrite(owner, id), 'DENIED', denial);
                ensure(!seen.has(key) && !applied(owner, id), 'REPLAY', '本楼已经新增过此类档案。');
                seen.add(key);
                (claims[owner] ??= []).push(key);
                next = model.appendJournal(value, { ...arg, id:key, source:[citation] });
            } else if (method === 'purchase') {
                ensure(source === LINK && !auto && owner === 'amin.inventory' && model.purchase, 'DENIED', denial);
                const target = known.get(owner)?.get(arg.account);
                const key = digest(owner, ['purchase', anchor]);
                ensure(Number.isSafeInteger(anchor) && anchor >= 0 && target && canWrite(owner, arg.account) && target.value === arg.before &&
                    !seen.has(key) && !frame.receipts.get(owner)?.has(key),
                    'REPLAY', '这个账户已经处理过本楼交易，或原值发生了变化。');
                seen.add(key);
                (claims[owner] ??= []).push(key);
                const before = model.targets(value, prefs(owner)).find(t => t.id === arg.account)?.value;
                next = model.purchase(value, { ...arg, before, batch: key }, prefs(owner));
            } else if (method === 'applyGeneration') {
                ensure(source === LINK && !background && hints.has(owner), 'DENIED', denial);
                next = model.applyGeneration(value, arg.data, { id: arg.id, source: arg.source, mode: 'add' });
            } else {
                ensure(policy.commands.includes(owner + '.' + method) && typeof model[method] === 'function',
                    'DENIED', denial);
                if (method === 'advance') next = model.advance(value, arg.minutes, arg.reason);
                else if (method === 'settle') next = model.settle(value, arg.selected, arg.nowMinutes);
                else next = model[method](value, arg);
            }
            ensure(model.validate(next) === true, 'INVALID_BATCH', '应用未能验证变更结果。');
            values[owner] = next;
        }
        return { values, claims, evidence: [...proof.values()] };
    }
    async function run(commands, label = '联合修改', auto = false, verifySources) {
        check();
        ensure(!busy, 'BUSY', '正在处理本次变更。');
        busy = true;
        try {
            const task = prepare(commands, auto);
            await verify();
            const result = await frame.submit({ ...task, label: String(label).trim().slice(0, 160), auto, caller, verifySources });
            if (!result) return false;
            used = true;
            // The application may have been closed just after IDB committed.
            // A rendering failure must not be reported as a failed purchase.
            try { await refresh?.(); } catch { /* reopen to read the committed revision */ }
            return true;
        } finally { busy = false; }
    }
    return Object.freeze({ owners, label: frame.label, key: frame.key, version: frame.head + 1,
        assertActive: check, verify, query, commit: (commands, label, options) => run(commands, label, false, options?.verify),
        ...(statusRules ? { statusRules } : {}),
        ...(mayAuto ? {
            canApplyAutomatic(commands) {
                check();
                return background && source === LINK && mayAuto(commands) === true;
            },
            applyAutomatic: commands => run(commands, '已授权的状态更新', true),
        } : {}),
        applied(owner, target) { check(); return known.get(owner)?.has(target) && applied(owner, target); },
        validate(input) { prepare(input); return true; },
    });
}
