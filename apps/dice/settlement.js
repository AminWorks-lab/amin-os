import { normalizeConfig } from './engine.js';
import { receipt } from './model.js';

const DICE = 'amin.dice', CLOCK = 'amin.scene', TASKS = 'amin.journal', EFFECTS = 'amin.effects';
const need = (ok, message) => { if (!ok) throw Error(message); };
export const targetKey = (owner, id) => JSON.stringify([owner, id]);
const line = value => String(value).replace(/\s+/gu, ' ').trim();
const statuses = { open: '进行中', done: '已完成', failed: '失败' };
const whole = (raw, min, max, title) => {
    const text = String(raw).trim();
    need(/^[+-]?\d+$/u.test(text) && Number(text) >= min && Number(text) <= max,
        title + '需为 ' + min + ' 至 ' + max + ' 的整数。');
    return Number(text);
};

// Preserve the exact scale of integer inventory, two-place currency, and
// potentially very large user-entered status numbers without floating point.
function decimal(raw) {
    const text = String(raw).trim();
    need(text.length <= 80 && /^[+-]?(?:\d+|\d*\.\d+)$/u.test(text), '数量或变化值须为完整的整数或小数。');
    const [integer, fraction = ''] = text.replace(/^[+-]/u, '').split('.');
    return { units: BigInt((integer || '0') + fraction) * (text.startsWith('-') ? -1n : 1n), scale: fraction.length };
}

export function add(left, right) {
    const a = decimal(left), b = decimal(right), scale = Math.max(a.scale, b.scale);
    const value = a.units * 10n ** BigInt(scale - a.scale) + b.units * 10n ** BigInt(scale - b.scale);
    const raw = (value < 0n ? -value : value).toString().padStart(scale + 1, '0');
    const formatted = scale ? raw.slice(0, -scale) + '.' + raw.slice(-scale) : raw;
    return (value < 0n ? '-' : '') + formatted;
}

export function checkConfig(field, { mode, extra = 0, conversion, ...config }) {
    const source = whole(field.value, -10000, 10000, '检定值');
    const adjust = whole(extra, -10000, 10000, '额外修正');
    if (mode === 'coc') return normalizeConfig({ ...config, mode, skill: source + adjust });
    need(mode === 'dnd' && ['score', 'modifier'].includes(conversion),
        '请选择直接当作修正值，或把属性分换算为修正值。');
    const base = conversion === 'score' ? Math.floor((source - 10) / 2) : source;
    return normalizeConfig({ ...config, mode, modifier: base + adjust });
}

// The platform supplies a projected, version-bound list. The editor never gets
// access to another app's stored value or a write-capable model.
export function resources(tx) {
    tx.assertActive();
    const ids = new Set(tx.owners.map(owner => owner.id));
    const query = (owner, method, fallback, arg) => ids.has(owner) ? tx.query(owner, method, arg) : fallback;
    const fields = new Map();
    for (const owner of tx.owners) {
        // A task percentage has its own state machine. It cannot be modified
        // independently of the task status by a settlement.
        if (owner.id === TASKS) continue;
        for (const target of owner.targets) {
            if (target.kind !== 'number') continue;
            const key = targetKey(owner.id, target.id);
            need(!fields.has(key), '数字字段身份重复，请先核对来源。');
            fields.set(key, { key, owner: owner.id, id: target.id, title: line(owner.name + ' · ' + target.title),
                value: target.value, hint: target.hint || '' });
        }
    }
    const nowMinutes = query(CLOCK, 'minutes', null);
    const tasks = query(TASKS, 'tasks', []);
    let pending = [], warning = '';
    try { pending = query(EFFECTS, 'pending', [], nowMinutes); }
    catch (error) { warning = '周期暂不可结算。' + error.message; }
    tx.assertActive();
    return { fields, nowMinutes, tasks, pending, warning, canSettle: ids.has(DICE) };
}

export function buildAction(source, draft, value, id, createdAt) {
    need(source.canSettle, '骰子应用已停用，请重新打开。');
    const name = String(draft.name ?? '').trim();
    need(name && name.length <= 120 && !/[\n\r\0]|\{\{|\}\}/u.test(name), '请填写不含宏的单行行动名称，最多 120 字。');
    const minutes = whole(draft.minutes ?? 0, 0, 5256000, '耗时');
    const rollId = draft.rollId || null;
    const changes = draft.changes ?? [], cycles = draft.cycles ?? [], task = draft.task;
    need(Array.isArray(changes) && changes.length <= 32, '一次最多设置 32 项手动变化。');
    need(Array.isArray(cycles) && new Set(cycles).size === cycles.length, '待结算周期重复或无效。');
    const selected = cycles.map(key => {
        const item = source.pending.find(row => row.id === key);
        need(item, '待结算周期已变化，请重新获取。');
        return item;
    });
    const commands = [], lines = [], grouped = new Map();
    function change(key, raw, mode, title) {
        const field = source.fields.get(key);
        need(field, '所选数字字段已锁定、停用或不存在，请核对来源。');
        const amount = String(raw).trim();
        const { units } = decimal(amount);
        need(units !== 0n && (mode === 'delta' || units > 0n), '消耗和奖励应为正数，增减值不能为零。');
        const group = grouped.get(key) || { field, expense: '0', delta: '0' };
        if (mode === 'cost') group.expense = add(group.expense, amount);
        const signed = mode === 'cost' ? '-' + amount.replace(/^\+/u, '') : amount;
        group.delta = add(group.delta, signed);
        lines.push(title + ' · ' + field.title + ' ' + signed);
        grouped.set(key, group);
    }
    for (const row of changes) {
        need(['cost','delta','reward'].includes(row.mode), '请选择消耗、增减或任务奖励。');
        if (row.mode === 'reward') need(task?.claim === true, '请先明确勾选领取任务奖励。');
        change(row.key, row.amount, row.mode, { cost: '消耗', delta: '增减', reward: '任务奖励' }[row.mode]);
    }
    for (const cycle of selected) {
        const negative = decimal(cycle.amount).units < 0n;
        change(targetKey(cycle.app, cycle.target), negative ? cycle.amount.slice(1) : cycle.amount,
            negative ? 'cost' : 'delta', line(cycle.title) + ' · ' + cycle.cycles + ' 期 · ' + cycle.layers + ' 层');
    }
    for (const { field, expense, delta } of grouped.values()) {
        // Rewards and other proceeds cannot finance a cost in this same action.
        if (decimal(expense).units) {
            need(decimal(add(field.value, '-' + expense)).units >= 0n, field.title + '资源不足，未结算。');
        }
        if (!decimal(delta).units) continue;
        const after = add(field.value, delta);
        commands.push({ owner: field.owner, method: 'applyTarget',
            arg: { id: field.id, before: field.value, after, reason: name, by: '行动结算', batch: id } });
        lines.push(field.title + ' · ' + field.value + ' → ' + after);
    }
    if (task) {
        const saved = source.tasks.find(item => item.id === task.id);
        need(saved && !saved.rewardClaimed, '任务已领取奖励或来源不存在。');
        const progress = whole(task.progress, 0, 100, '任务进度');
        const { status, claim } = task;
        need(Object.hasOwn(statuses, status) && typeof claim === 'boolean', '请选择任务状态和是否领取。');
        need(status !== 'done' || progress === 100, '已完成的任务进度应为 100。');
        need(!claim || (status === 'done' && changes.some(row => row.mode === 'reward')),
            '领取时请完成任务并明确填写至少一项任务奖励。');
        need(claim || progress !== saved.progress || status !== saved.status, '任务没有变化，请选择新进度或取消关联。');
        commands.push({ owner: TASKS, method: 'settleTask', arg: { id: task.id, progress, status, claim, receipt: id } });
        lines.push('任务 · ' + line(saved.title) + ' · ' + statuses[status] + ' ' + progress + '%' +
            (claim ? ' · 已领取上述奖励' : ' · 不发放奖励'));
    }
    if (selected.length) {
        commands.push({ owner: EFFECTS, method: 'settle', arg: { selected: structuredClone(selected), nowMinutes: source.nowMinutes } });
    }
    if (minutes) {
        need(Number.isSafeInteger(source.nowMinutes), '请先启用场景并设置剧情时钟。');
        commands.push({ owner: CLOCK, method: 'advance', arg: { minutes, reason: name } });
        lines.push('推进 ' + minutes + ' 分钟 · 新到期的周期另行核对');
    }
    need(commands.length, '请设置实际变化、耗时、任务或需要结算的周期。');
    const row = { id, name, lines, rollId, createdAt };
    receipt(value, row);
    commands.push({ owner: DICE, method: 'receipt', arg: row });
    return commands;
}
