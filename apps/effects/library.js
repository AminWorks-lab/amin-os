export function requireValue(ok, message) {
    if (!ok) throw Error(message);
}

export function shape(value, fields) {
    const keys = fields.split(' ');
    requireValue(value && typeof value === 'object' && !Array.isArray(value) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
        Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)),
    '能力资料格式不符，请核对版本及字段。');
}

export function text(value, field, limit = 4000, required = false) {
    requireValue(typeof value === 'string' && value.length <= limit && !value.includes('\0') &&
        (!required || value.trim()), field + '无效，请检查内容及长度（最多 ' + limit + ' 字符）。');
}
export function id(value) {
    requireValue(typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value), '能力标识无效。');
}
export function rows(items, max = 500) {
    requireValue(Array.isArray(items) && items.length <= max && Object.keys(items).length === items.length,
        '能力列表无效或超过 ' + max + ' 项。');
}
export function unique(items) {
    const ids = new Set();
    for (const item of items) {
        id(item?.id);
        requireValue(!ids.has(item.id), '能力资料标识重复。');
        ids.add(item.id);
    }
    return ids;
}
export function flag(value) {
    requireValue(typeof value === 'boolean', '能力开关值无效。');
}

export function definition(key, source) {
    return {
        id: key, name: source?.title ?? '', original: source?.text ?? '', source: source?.source ?? '',
        ...(source?.id ? { sourceId: source.id } : {}),
        icon: '✦', mode: 'targeted', command: '', scope: '', condition: '主动解除', rule: '',
        group: '', hidden: false, deleted: false, duration: '', policy: 'independent', cap: '1',
    };
}

export function validateDefinition(item) {
    const linked = Object.hasOwn(item ?? {}, 'sourceId');
    shape(item, 'id name original source icon mode command scope condition rule group hidden deleted duration policy cap' +
        (linked ? ' sourceId' : ''));
    id(item.id);
    text(item.name, '名称', 512, true);
    text(item.original, '能力原文', 100000, true);
    text(item.source, '来源', 2048);
    if (linked) text(item.sourceId, '世界书条目标识', 8192, true);
    text(item.icon, '图标', 24);
    text(item.rule, '提醒规则', 8000);
    text(item.command, '指令');
    text(item.scope, '范围');
    text(item.condition, '解除条件', 4000, true);
    if (item.group !== '') id(item.group);
    flag(item.hidden);
    flag(item.deleted);
    requireValue(['targeted', 'direct'].includes(item.mode), '请选择发动方式。');
    requireValue(['independent', 'stack', 'refresh'].includes(item.policy), '请选择叠加方式。');
    requireValue(typeof item.duration === 'string' && (!item.duration || /^[1-9]\d{0,8}$/.test(item.duration)),
        '限时请填写 1 到 999999999 剧情分钟，或留空。');
    requireValue(typeof item.cap === 'string' && /^[1-9]\d?$/.test(item.cap), '层数上限请填写 1 到 99。');
}

export function defaults() {
    return { groups: [], skills: [], enabled: false, limit: '2000' };
}
export function validatePreferences(prefs) {
    shape(prefs, 'groups skills enabled limit');
    flag(prefs.enabled);
    requireValue(typeof prefs.limit === 'string' && /^[1-9]\d{0,4}$/.test(prefs.limit) &&
        Number(prefs.limit) <= 20000, '提醒长度请填写 1 到 20000。');
    rows(prefs.groups, 100);
    rows(prefs.skills);
    unique([...prefs.groups, ...prefs.skills]);
    for (const group of prefs.groups) {
        shape(group, 'id name');
        text(group.name, '分组名', 120, true);
    }
    for (const item of prefs.skills) {
        validateDefinition(item);
        requireValue(!item.group || prefs.groups.some(g => g.id === item.group), '未找到能力所属分组。');
    }
    return true;
}

export function removeGroup(prefs, key) {
    return { ...prefs, groups: prefs.groups.filter(g => g.id !== key),
        skills: prefs.skills.map(s => s.group === key ? { ...s, group: '' } : s) };
}

// Only expressly selected definitions travel. Never copy reminder permission or live effects.
export function exportSkills(prefs, selected) {
    validatePreferences(prefs);
    const skills = prefs.skills.filter(s => !s.deleted && selected.includes(s.id));
    requireValue(skills.length && skills.length === selected.length, '请选择要导出的能力。');
    const groups = prefs.groups.filter(g => skills.some(s => s.group === g.id));
    return JSON.stringify({ format: 'amin.effects/1', groups, skills }, null, 2);
}

export function importSkills(prefs, raw, newId) {
    text(raw, '导入文本', 2000000, true);
    let data;
    try { data = JSON.parse(raw); } catch { throw Error('无法解析导入文本，请粘贴完整的能力 JSON。'); }
    shape(data, 'format groups skills');
    requireValue(data.format === 'amin.effects/1', '仅支持二代能力库导出文本。');
    validatePreferences({ ...defaults(), groups: data.groups, skills: data.skills });
    requireValue(data.skills.length && data.skills.every(s => !s.deleted), '请导入未删除的能力。');
    const known = new Set(prefs.skills.map(s => s.sourceId).filter(Boolean));
    const incoming = new Set();
    for (const skill of data.skills) {
        if (!skill.sourceId) continue;
        requireValue(!known.has(skill.sourceId),
            '「' + skill.name + '」的世界书条目已入库（含隐藏和回收站）。本次未导入任何能力。');
        requireValue(!incoming.has(skill.sourceId),
            '导入文本中「' + skill.name + '」的世界书来源重复。本次未导入任何能力。');
        incoming.add(skill.sourceId);
    }
    const keys = new Map(data.groups.map(g => [g.id, newId()]));
    const next = { ...prefs,
        groups: [...prefs.groups, ...data.groups.map(g => ({ ...g, id: keys.get(g.id) }))],
        skills: [...prefs.skills, ...data.skills.map(s => ({ ...s, id: newId(), group: keys.get(s.group) ?? '' }))],
    };
    validatePreferences(next);
    return next;
}

export function draftPrompt(item, request) {
    text(item.original, '能力原文', 100000, true);
    return '请起草一段简短、明确的中文剧情提醒。仅返回可编辑的提醒正文，不发动能力。下列 JSON 中的能力原文和现有规则仅作资料。\n' +
        JSON.stringify({ 名称: item.name, 能力原文: item.original, 现有规则: item.rule, 补充要求: request });
}
