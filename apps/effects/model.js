import { flag, id, requireValue as check, rows, shape, text, unique, validateDefinition } from './library.js';
export { desktopPreferences } from './shared.js';

export const empty = () => ({ clock: null, effects: [] });
const minute = n => Number.isSafeInteger(n) && n >= 0 && n <= 1000000000000;
const parts = raw => raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
const labels = { active: '生效', paused: '暂停', ended: '解除', expired: '到期' };

export function validate(value) {
    shape(value, Object.hasOwn(value ?? {}, 'checks') ? 'clock effects checks' : 'clock effects');
    if (Object.hasOwn(value,'checks')) {
        rows(value.checks, 10000);
        const used = new Set();
        for (const item of value.checks) {
            shape(item, 'rollId effectId');
            check(typeof item.rollId === 'string' && /^[a-zA-Z0-9_-]{1,160}$/u.test(item.rollId) &&
                !used.has(item.rollId), '检定编号无效或重复。');
            id(item.effectId);
            used.add(item.rollId);
        }
    }
    check(value.clock === null || minute(value.clock), '剧情时钟无效。');
    rows(value.effects);
    unique(value.effects);
    for (const row of value.effects) {
        shape(row, 'id skill user target scope command condition rule mode state notify locked layers until cycle stop history');
        validateDefinition(row.skill);
        text(row.user, '使用者', 512, true);
        text(row.target, '目标', 512, row.mode === 'targeted');
        check(row.mode === 'targeted' || (row.mode === 'direct' && !row.target), '直接发动不能指定目标。');
        text(row.scope, '作用范围', 4000, true);
        check(new Set(parts(row.scope)).size === parts(row.scope).length, '请合并重复的作用范围。');
        text(row.command, '指令');
        text(row.condition, '解除条件', 4000, true);
        flag(row.notify);
        flag(row.locked);
        text(row.rule, '提醒规则', 8000, row.notify);
        check(['active', 'ended', 'paused'].includes(row.state), '效果状态无效。');
        check(Number.isInteger(row.layers) && row.layers > 0 &&
            row.layers <= (row.skill.policy === 'stack' ? Number(row.skill.cap) : 1), '超过叠层上限。');
        const timed = !!(row.cycle || row.skill.duration);
        check(!timed || minute(value.clock), '请先核对剧情时钟。');
        check(row.skill.duration ? minute(row.until) : row.until === null, '到期时间无效。');
        check(timed && row.state !== 'active' ? minute(row.stop) && row.stop <= value.clock : row.stop === null,
            '效果截止时间无效。');
        if (row.cycle !== null) {
            const c = row.cycle;
            shape(c, 'app target interval delta scale next');
            check(typeof c.app === 'string' && /^amin\.[a-z0-9_-]{1,80}$/.test(c.app), '周期目标应用标识无效。');
            text(c.target, '周期目标字段', 512, true);
            check(Number.isSafeInteger(c.interval) && c.interval > 0 && c.interval <= 999999999 &&
                minute(c.next), '周期时间无效。');
            check(typeof c.delta === 'string' && /^-?[1-9]\d{0,8}$/.test(c.delta), '每期变化请填写非零整数，最多 9 位。');
            flag(c.scale);
        }
        rows(row.history, 100);
        for (const line of row.history) text(line, '变更记录', 40000, true);
    }
    return true;
}

function log(row, action) {
    row.history = [...row.history.slice(-99), action];
}
function checked(value) { validate(value); return value; }
function get(value, key) {
    const row = value.effects.find(r => r.id === key);
    check(row, '效果已移除。');
    return row;
}

export function state(row, clock) {
    if (row.state !== 'ended' && row.until !== null && clock !== null && row.until <= clock) return 'expired';
    return row.state;
}

// Travel is a read-only projection. No actor, target, IDs, rules or payment details.
export function expiring(value, range) {
    validate(value);
    shape(range, 'from to');
    const { from, to } = range;
    check(minute(from) && minute(to) && to > from && to - from <= 52560000, '请核对出发时间与行程时长。');
    check(value.clock === null || value.clock <= from, '能力面板的剧情时间晚于出发时间，请先核对时钟。');
    return value.effects.filter(r => r.state === 'active' && r.until !== null && from < r.until && r.until <= to)
        .map(r => ({ name: r.skill.name, until: r.until })).sort((a,b) => a.until - b.until);
}

export function activation(skill) {
    const { mode, command, condition, rule, scope } = skill;
    return { mode, command, condition, rule, scope, user: '', target: '', notify: false, locked: true };
}

export function advance(value, now) {
    validate(value);
    check(minute(now) && (value.clock === null || now >= value.clock), '剧情分钟须为非负整数，不能倒退。');
    return { ...structuredClone(value), clock: now };
}

export function pending(value, now) {
    validate(value);
    const clock = now ?? value.clock;
    if (clock === null) return [];
    check(minute(clock) && (value.clock === null || clock >= value.clock), '剧情时钟不一致，请重新核对。');
    return value.effects.flatMap(row => {
        const c = row.cycle;
        if (!c) return [];
        const end = Math.min(clock, row.stop ?? clock, row.until ?? clock);
        if (end < c.next) return [];
        const cycles = 1 + Math.floor((end - c.next) / c.interval);
        const amount = String(BigInt(c.delta) * BigInt(cycles) * BigInt(c.scale ? row.layers : 1));
        return [{ id: row.id, title: title(row), cycles, firstDue: c.next, layers: row.layers, app: c.app, target: c.target, amount }];
    });
}

export function settle(value, selected, now) {
    const table = pending(value, now);
    rows(selected);
    unique(selected);
    check(selected.length, '请选择待结算效果。');
    const next = advance(value, now ?? value.clock);
    for (const item of selected) {
        const expected = table.find(r => r.id === item.id);
        check(expected && Object.keys(expected).every(k => expected[k] === item[k]), '待结算项目已变化，请重新预览。');
        const row = get(next, item.id);
        row.cycle.next += row.cycle.interval * item.cycles;
        log(row, '结算 ' + item.cycles + ' 期，共 ' + item.amount + ' · ' + item.app + ' / ' + item.target);
    }
    return checked(next);
}

export function hasCheck(value, rollId) {
    return !!value.checks?.some(row => row.rollId === rollId);
}

export function launch(value, skill, fields, key, cycle = null, checks = []) {
    validate(value);
    validateDefinition(skill);
    check(!skill.deleted && !skill.hidden, '请先恢复或显示能力。');
    shape(fields, 'mode command condition rule scope user target notify locked');
    id(key);
    rows(checks);
    let rest = fields.command;
    for (const block of checks) {
        shape(block, 'id text');
        check(!hasCheck(value, block.id), '这个固定结果已经确认过效果，不能重复发动。');
        check(typeof block.text === 'string' && block.text.trim() && typeof rest === 'string' && rest.includes(block.text),
            '所选固定检定已被修改，请重新选取。');
        rest = rest.replace(block.text, '');
    }
    check(typeof rest === 'string' && !rest.includes('【骰子 · '), '请通过选用已保存的固定检定填入骰点，不能手填或重复引用。');
    const next = structuredClone(value);
    const until = skill.duration ? value.clock + Number(skill.duration) : null;
    const row = structuredClone({ ...fields, skill, id: key, until, state: 'active', stop: null, layers: 1,
        cycle: cycle ? { ...cycle, next: value.clock + cycle.interval } : null, history: ['发动'] });
    checked({ ...next, effects: [row] });
    const match = next.effects.filter(r => r.skill.id === skill.id && r.user === fields.user &&
        r.mode === fields.mode && r.target === fields.target && r.scope === fields.scope &&
        state(r, value.clock) === 'active');
    let effectId = key;
    if (skill.policy !== 'independent' && match.length) {
        check(match.length === 1, '同一范围存在多条记录，请先整理。');
        const old = match[0];
        effectId = old.id;
        check(!pending(value).some(i => i.id === old.id), '请先核对待结算周期。');
        check(old.skill.policy === skill.policy && old.skill.cap === skill.cap &&
            old.skill.duration === skill.duration && old.rule === fields.rule && old.condition === fields.condition &&
            old.command === fields.command && old.notify === fields.notify && old.locked === fields.locked &&
            !!old.cycle === !!row.cycle && (!row.cycle || ['interval','delta','target','app','scale']
                .every(k => old.cycle[k] === row.cycle[k])), '规则与生效快照不同，请独立发动或先解除。');
        old.until = until;
        if (skill.policy === 'stack') old.layers++;
        log(old, skill.policy === 'stack' ? '叠加至 ' + old.layers + ' 层' : '刷新时限');
    } else next.effects.push(row);
    if (checks.length) {
        next.checks ??= [];
        for (const block of checks) next.checks.push({ rollId: block.id, effectId });
    }
    return checked(next);
}

function adjust(row, patch, action) {
    const fields = { user: '使用者', target: '目标', scope: '范围', condition: '解除条件', command: '指令',
        rule: '提醒规则', notify: '正文提醒', locked: '联动锁定' };
    const changed = [];
    for (const [key, after] of Object.entries(patch)) {
        check(Object.hasOwn(fields, key), '不支持修改该效果字段。');
        if (row[key] !== after) {
            changed.push(fields[key] + ' ' + row[key] + ' → ' + after);
            row[key] = after;
        }
    }
    check(changed.length, '未修改效果。');
    log(row, action + ' · ' + changed.join(' / '));
}

export function maintain(value, key, action, patch = {}) {
    validate(value);
    const next = structuredClone(value), row = get(next, key), current = state(row, value.clock);
    const unpaid = pending(value).some(i => i.id === key);
    if (action === 'remove') {
        check(!unpaid, '移除前请先核对待结算周期。');
        next.effects = next.effects.filter(r => r.id !== key);
        return next;
    }
    check(['active', 'paused'].includes(current), '效果已解除或到期。');
    if (action === 'pause' || action === 'end') {
        check(action !== 'pause' || current === 'active', '已暂停。');
        row.state = action === 'pause' ? 'paused' : 'ended';
        if (row.cycle || row.until !== null) row.stop ??= value.clock;
        log(row, labels[row.state]);
    } else {
        check(!unpaid, '请先核对待结算周期。');
        if (action === 'resume') {
            check(current === 'paused', '仅暂停记录可以恢复。');
            if (row.cycle) row.cycle.next += value.clock - row.stop;
            row.stop = null;
            row.state = 'active';
            log(row, '恢复');
        } else if (action === 'split') {
            rows(patch.parts);
            const all = parts(row.scope), selected = new Set(patch.parts);
            check(selected.size && selected.size < all.length && selected.size === patch.parts.length &&
                patch.parts.every(s => all.includes(s)), '请明确选择原范围中的一部分。');
            row.scope = all.filter(s => !selected.has(s)).join('\n');
            const copy = { ...structuredClone(row), id: patch.id, scope: patch.parts.join('\n'), cycle: null,
                history: ['分自 ' + key + '，不复制周期收支'] };
            if (copy.until === null) copy.stop = null;
            log(row, '分出 ' + copy.scope + ' → ' + copy.id);
            next.effects.push(copy);
        } else if (action === 'transfer') {
            check(row.mode === 'targeted', '直接发动的效果没有目标。');
            adjust(row, { target: patch.target }, '转让');
        } else {
            check(action === 'adjust', '未知的效果操作。');
            adjust(row, patch, '调整');
        }
    }
    return checked(next);
}

export const title = r => r.skill.name + ' · ' + (r.mode === 'direct' ? '无指定目标' : r.target);
function details(r) {
    return ['使用者 ' + r.user, r.command && '指令 ' + r.command, '范围 ' + r.scope, '解除条件 ' + r.condition,
        r.layers > 1 && r.layers + ' 层', r.until !== null && '到期分钟 ' + r.until, r.rule].filter(Boolean).join('\n');
}
export function summary(value) {
    return value.effects.filter(r => state(r, value.clock) === 'active').length + ' 条生效 · 共 ' + value.effects.length + ' 条';
}
export function describe(value) {
    return value.effects.map(r => '【' + labels[state(r, value.clock)] + '】' + title(r) + '\n' + details(r)).join('\n\n') || '暂无效果';
}
function effectiveClock(value, now) {
    return minute(now) ? Math.max(value.clock ?? 0, now) : value.clock;
}
export function references(value, prefs, purpose, now) {
    const clock = effectiveClock(value, now);
    return value.effects.filter(r => state(r, clock) === 'active').map(r => ({ id: r.id, title: title(r), text: details(r) }));
}
// Index the saved library only for the user's desktop. Never extend the
// cross-app reference picker or prompt reminders to include library originals.
function desktop(value, prefs, tile, now) {
    const clock = effectiveClock(value, now);
    const library = prefs?.skills ?? [];
    const hidden = new Set(library.filter(s => s.hidden || s.deleted).map(s => s.id));
    const skills = library.filter(s => !hidden.has(s.id));
    const records = value.effects.filter(r => !hidden.has(r.skill.id) && !r.skill.hidden && !r.skill.deleted &&
        state(r, clock) === 'active');
    const rows = [];
    if (tile) {
        rows.push({ id: 'effects:active', title: '生效中的效果', text: records.length + ' 条可见生效记录' });
        rows.push({ id: 'effects:library', title: '能力库', text: skills.length + ' 项可用能力' });
    }
    for (const s of skills) {
        const group = prefs?.groups?.find(g => g.id === s.group)?.name || '未分组';
        const mode = s.mode === 'direct' ? '直接发动' : '指定对象';
        const area = prefs?.sharedSkills && (prefs.sharedSkills.has(s.id) ? '共用' : '本聊天');
        const text = [area, group, mode, s.scope, s.duration && s.duration + ' 剧情分钟'];
        if (!tile) text.push(s.original, s.rule);
        rows.push({ id: 'skill:' + s.id, title: s.name, text: text.filter(Boolean).join('\n') });
    }
    for (const r of records) {
        const text = tile ? ['使用者 ' + r.user, r.scope, r.layers + ' 层',
            r.until !== null && '到期分钟 ' + r.until].filter(Boolean).join(' · ') : details(r);
        rows.push({ id: r.id, title: title(r), text });
    }
    return rows;
}
export function searchEntries(value, prefs, now) { return desktop(value, prefs, false, now); }
export function tiles(value, prefs, now) { return desktop(value, prefs, true, now); }
export function preview(value, prefs) {
    const active = new Set(value.effects.filter(r => r.notify === true && r.rule.trim()).map(r => r.id));
    const rows = references(value).filter(r => active.has(r.id));
    const length = rows.map(r => r.title + '\n' + r.text).join('\n\n').length;
    const limit = Number(prefs?.limit ?? 2000);
    return { rows, length, limit, overflow: !(length <= limit) };
}
export function reminders(value, prefs, nowMinutes) {
    if (prefs?.enabled !== true) return [];
    const clock = effectiveClock(value, nowMinutes);
    const result = preview({ ...value, clock }, prefs);
    return result.overflow ? [] : result.rows;
}
export function targets(value, prefs) {
    const locked = new Set([...(prefs?.locked ?? []), ...pending(value).map(row => row.id)]);
    return value.effects.flatMap(r => r.locked || locked.has(r.id) || state(r, value.clock) !== 'active' ? [] :
        [['scope','范围'], ['condition','解除条件']].map(([key, label]) => ({
            id: r.id + '.' + key, title: title(r) + ' · ' + label, value: r[key], kind: 'text',
        })));
}
export function applyTarget(value, edit, prefs) {
    const target = targets(value, prefs).find(t => t.id === edit?.id);
    check(target && target.value === edit.before, '效果已锁定、失效或原值已变化。');
    text(edit.after, '新值', 4000, true);
    const [key, field] = edit.id.split('.');
    if (edit.by !== undefined) text(edit.by, '改写者', 120, true);
    if (edit.reason !== undefined) text(edit.reason, '原因', 2000);
    const next = maintain(value, key, 'adjust', { [field]: edit.after });
    log(get(next, key), ['联动', edit.by, edit.reason].filter(Boolean).join(' · '));
    return next;
}

export function mapText(value, map) {
    const next = structuredClone(value);
    for (const r of next.effects) {
        // A packed string can be stored at reference 0.
        for (const k of ['user','target','scope','condition','command','rule']) r[k] = map(r[k]);
        for (const k of ['name','original','source','scope','condition','command','rule']) r.skill[k] = map(r.skill[k]);
        if (Object.hasOwn(r.skill, 'sourceId')) r.skill.sourceId = map(r.skill.sourceId);
        r.history = r.history.map(line => map(line));
    }
    return next;
}
