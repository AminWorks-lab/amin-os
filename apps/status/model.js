export function resolveRules(rules, mode, role, user) {
    const phase = mode === 'update' ? 'update' : 'create';
    return rules.filter(rule => rule.enabled && (!rule.role || rule.role === role) &&
        (rule.mode === 'both' || rule.mode === phase))
        .sort((a, b) => Number(!!a.role) - Number(!!b.role))
        .map(rule => ({
            范围: rule.role || '通用', 标题: rule.title,
            要求: rule.body.replace(/\{\{(user|char)\}\}/gu, (key, name) => (name === 'user' ? user : role) || key),
        }));
}

// Only return rendered update instructions. No saved values, creation-only
// rules, other roles, templates, or authorizations leave this adapter.
export function analysisRules(prefs, { role = '', user = '' } = {}) {
    if (![role,user].every(text => typeof text === 'string' && text.length <= 100 && !/[\r\n\0]/u.test(text))) {
        throw Error('角色名称和用户称呼各限 100 字。');
    }
    const rules = prefs?.rules ?? [];
    if (!Array.isArray(rules) || !rules.every(row => row && typeof row.enabled === 'boolean' &&
        ['both','update','create'].includes(row.mode) && ['role','title','body'].every(key => typeof row[key] === 'string')) ||
        rules.reduce((count,row) => count + row.title.length + row.role.length + row.body.length, 0) > 30000) {
        throw Error('请先在状态面板核对规则格式和长度。');
    }
    return resolveRules(rules, 'update', role.trim(), user.trim());
}

export const types = Object.freeze({
    text: '文本', number: '数字', boolean: '勾选', list: '列表', progress: '进度',
});

export function empty() {
    return { groups: [] };
}

function record(value, keys) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) &&
        [null, Object.prototype].includes(Object.getPrototypeOf(value)) &&
        Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

// Keep the text the user typed, including trailing zeroes. Compare progress
// exactly even when two values differ beyond Number's precision.
function decimal(text) {
    if (typeof text !== 'string' || text.length > 80 ||
        !/^[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/u.test(text)) return null;
    const [whole, fraction = ''] = text.split('.');
    return { units: BigInt(whole + fraction), scale: 10n ** BigInt(fraction.length) };
}

export function valueError(type, value) {
    switch (type) {
        case 'text':
            return typeof value === 'string' ? '' : '请填写文本。';
        case 'number':
            return decimal(value) ? '' : '请填写不超过 80 个字符的整数或小数。';
        case 'boolean':
            return typeof value === 'boolean' ? '' : '勾选值无效。';
        case 'list':
            if (!Array.isArray(value)) return '列表格式无效。';
            for (const line of value) {
                if (typeof line !== 'string' || /[\n\r]/u.test(line)) return '列表每行只能填写一项。';
            }
            return '';
        case 'progress': {
            if (!record(value, ['current', 'max'])) return '进度格式无效。';
            const current = decimal(value.current), max = decimal(value.max);
            if (!current || !max) return '当前值和上限都需要填写整数或小数，最多 80 个字符。';
            if (max.units <= 0n) return '上限必须大于零。';
            if (current.units < 0n || current.units * max.scale > max.units * current.scale) {
                return '当前值应在零和上限之间。';
            }
            return '';
        }
        default:
            return '字段类型无法识别。';
    }
}

export function validate(value) {
    if (!record(value, ['groups']) || !Array.isArray(value.groups)) throw Error('状态面板格式无效。');
    const ids = new Set();
    const named = name => typeof name === 'string' && name.trim() && !/[\n\r\0]/u.test(name);
    function identify(id) {
        if (!named(id) || ids.has(id)) throw Error('分组或字段的标识缺失或重复。');
        ids.add(id);
    }
    for (const [i, group] of value.groups.entries()) {
        if (!record(group, ['id', 'title', 'fields']) || !Array.isArray(group.fields)) throw Error('状态分组格式无效。');
        identify(group.id);
        if (!named(group.title)) throw Error('请填写第 ' + (i + 1) + ' 组的名称。');
        for (const [j, field] of group.fields.entries()) {
            if (!record(field, ['id', 'name', 'type', 'value'])) throw Error('状态字段格式无效。');
            identify(field.id);
            if (!named(field.name)) throw Error('请填写“' + group.title + '”第 ' + (j + 1) + ' 项的名称。');
            const error = valueError(field.type, field.value);
            if (error) throw Error('“' + group.title + ' / ' + field.name + '”' + error);
        }
    }
    return true;
}

export function asText({ type, value }) {
    if (type === 'boolean') return value ? '已勾选' : '未勾选';
    if (type === 'list') return value.join('\n');
    if (type === 'progress') return value.current + ' / ' + value.max;
    return value;
}

function short(text, length) {
    const chars = Array.from(text.trim().replace(/\s+/gu, ' ').slice(0, 2 * length + 1));
    return chars.length > length ? chars.slice(0, length).join('') + '…' : chars.join('');
}

export function summary({ groups }) {
    if (!groups.length) return '暂无状态';
    const fields = groups.flatMap(group => group.fields);
    const preview = fields.slice(0, 2).map(field =>
        short(field.name, 10) + ' ' + (short(asText(field), 16) || '空白'));
    return [groups.length + ' 组 ' + fields.length + ' 项', ...preview].join(' · ') + (fields.length > 2 ? '…' : '');
}

export function describe({ groups }) {
    if (!groups.length) return '暂无状态';
    return groups.map(group => {
        const lines = group.fields.map(field => {
            const content = asText(field) || '（空白）';
            return field.name + '（' + types[field.type] + '） ' + content.replaceAll('\n', '\n    ');
        });
        return '【' + group.title + '】\n' + (lines.join('\n') || '暂无字段');
    }).join('\n\n');
}

export function references({ groups }) {
    return groups.flatMap(group => group.fields.map(field => ({
        id: field.id, title: group.title + ' · ' + field.name, text: asText(field) || '（空白）',
    })));
}

// Permission to provide a field to the story prompt is separate from both
// write access and the one-time reference picker. Never match by label.
export function reminders(value, prefs) {
    const ids = prefs?.remind;
    if (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === 'string' && id.trim())) return [];
    validate(value);
    const selected = new Set(ids);
    const rows = [];
    for (const group of value.groups) {
        for (const field of group.fields) {
            if (!selected.has(field.id)) continue;
            // The host deduplicates by text alone. Include the path so two
            // unrelated zero balances are not collapsed into a single entry.
            rows.push({ id: field.id, title: '状态面板',
                text: group.title + ' · ' + field.name + '（' + types[field.type] + '） ' + (asText(field) || '（空白）') });
        }
    }
    return rows;
}

export function mapText(value, map) {
    return { ...value, groups: value.groups.map(group => ({
        ...group, fields: group.fields.map(field => {
            if (field.type === 'text') return { ...field, value: map(field.value) };
            if (field.type === 'list') return { ...field, value: field.value.map(map) };
            return field;
        }),
    })) };
}

export function difference(before, field) {
    if (!before) return '新增';
    if (before.type !== field.type) return types[before.type] + ' → ' + types[field.type];
    if (JSON.stringify(before.value) === JSON.stringify(field.value)) return '';
    if (field.type !== 'number' && field.type !== 'progress') return '已更改';
    const old = decimal(field.type === 'number' ? before.value : before.value.current);
    const now = decimal(field.type === 'number' ? field.value : field.value.current);
    if (!old || !now) return '';
    const scale = old.scale > now.scale ? old.scale : now.scale;
    const delta = now.units * (scale / now.scale) - old.units * (scale / old.scale);
    const upper = field.type === 'progress' && before.value.max !== field.value.max ? '上限已改' : '';
    if (delta === 0n) return upper || '格式已改';
    const abs = delta < 0n ? -delta : delta;
    const fraction = String(scale + abs % scale).slice(1).replace(/0+$/u, '');
    return (delta < 0n ? '−' : '+') + String(abs / scale) + (fraction ? '.' + fraction : '') +
        (upper ? ' · ' + upper : '');
}

// Only for comparing visible paths. Keep the original spelling and stable IDs
// for display, authorizations and writeback.
export const pathKey = text => text.normalize('NFKC').replace(/\p{Cf}/gu, '').trim()
    .replace(/\s+/gu, ' ').replace(/ *· */gu, '·').toLowerCase();

// Resolve updates by identity, never by a display label or a group index.
function bindings(value, prefs) {
    validate(value);
    if (prefs?.locked != null && (!Array.isArray(prefs.locked) ||
        !prefs.locked.every(id => typeof id === 'string'))) throw Error('字段锁定设置无效，请检查状态偏好。');
    const locked = new Set(prefs?.locked ?? []);
    const groups = new Map(), paths = new Map(), table = new Map();
    function count(map, name) {
        const key = pathKey(name);
        map.set(key, (map.get(key) ?? 0) + 1);
        return key;
    }
    // A locked namesake still makes a plain-text assignment ambiguous.
    // Count both field names and the actual paths exposed by progress bars.
    for (const [i, group] of value.groups.entries()) {
        const person = count(groups, group.title);
        for (const [j, field] of group.fields.entries()) {
            const { id, type } = field, title = group.title + ' · ' + field.name;
            const base = count(paths, title);
            function put(target, part) {
                if (table.has(target.id)) throw Error('状态字段标识有歧义，无法联动。');
                const path = part ? count(paths, target.title) : base;
                table.set(target.id, { field, target, part, person, base, path, i, j });
            }
            if (type === 'progress') {
                for (const part of ['current', 'max']) {
                    put({ id: id + '.' + part, title: title + (part === 'max' ? ' · 上限' : ' · 当前'),
                        value: field.value[part], kind: 'number', hint: '当前值不能小于零或超过上限，上限须大于零。' }, part);
                }
            } else if (type === 'list') {
                put({ id, title, kind: 'text', value: JSON.stringify(field.value),
                    hint: '请填写 JSON 字符串数组，每个元素一行内容，如 ["钥匙","票"]。' });
            } else put({ id, title, kind: type, value: String(field.value) });
        }
    }
    for (const [id, { field, target, person, base, path, i, j }] of table) {
        if (locked.has(field.id)) {
            table.delete(id);
        } else if (groups.get(person) > 1 || paths.get(base) > 1 || paths.get(path) > 1) {
            target.manualOnly = true;
            target.title += '（同名，需人工核对第 ' + (i + 1) + ' 组第 ' + (j + 1) + ' 项）';
        }
    }
    return table;
}

export function targets(value, prefs) {
    return Array.from(bindings(value, prefs).values(), item => item.target);
}

export function applyTarget(value, edit, prefs) {
    const next = structuredClone(value);
    const entry = bindings(next, prefs).get(edit?.id);
    if (!entry) throw Error('状态字段已移除或锁定，无法应用。');
    const { field, target, part } = entry;
    if (edit.by !== undefined && (typeof edit.by !== 'string' || !edit.by.trim() ||
        edit.by.length > 120 || /[\r\n\0]/u.test(edit.by))) throw Error('状态改写者格式无效。');
    if (edit.before !== target.value) throw Error('状态原值已变化，请重新核对。');
    if (typeof edit.after !== 'string') throw Error('状态提议须以字符串表示。');
    if (part) field.value[part] = edit.after;
    else if (field.type === 'boolean') {
        if (!['true', 'false'].includes(edit.after)) throw Error('勾选值请填写 true 或 false。');
        field.value = edit.after === 'true';
    } else if (field.type === 'list') {
        try { field.value = JSON.parse(edit.after); }
        catch { throw Error('列表须使用 JSON 字符串数组。'); }
    } else field.value = edit.after;
    validate(next);
    return next;
}
