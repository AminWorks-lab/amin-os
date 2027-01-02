import { validate } from './model.js';

export function exportRule({ title, role, mode, body }) {
    return JSON.stringify({ format: 'amin.status.rule/1', title, role, mode, body }, null, 2);
}

export function importRule(text) {
    if (typeof text !== 'string' || text.length > 200000) throw Error('规则模板过大。');
    let row;
    try { row = JSON.parse(text); } catch { throw Error('请粘贴完整的规则模板 JSON。'); }
    if (row?.format !== 'amin.status.rule/1' || Object.keys(row).length !== 5 ||
        !['create', 'update', 'both'].includes(row.mode) ||
        !['title', 'role', 'body'].every(key => typeof row[key] === 'string') ||
        /[\r\n\0]/u.test(row.title + row.role) || !row.title.trim() || !row.body.trim() ||
        row.title.length + row.role.length + row.body.length > 30000) throw Error('规则模板格式、阶段或长度不正确。');
    return { title: row.title.trim(), role: row.role.trim(), mode: row.mode, body: row.body.trim(), enabled: false };
}

export function namedTemplate(name, value) {
    name = typeof name === 'string' ? name.trim() : '';
    if (!name || name.length > 60 || /[\n\r\0]/u.test(name)) throw Error('请填写 1 至 60 个字的模板名。');
    validate(value);
    if (!value.groups.length) throw Error('还没有已保存的分组。请先保存进度。');
    return { name, data: structuredClone(value) };
}

// The shared record has no identity-bearing properties. Numeric IDs below
// exist only while validating/previewing, never in storage or the new draft.
function exact(row, keys) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        ![null, Object.prototype].includes(Object.getPrototypeOf(row)) ||
        Object.keys(row).length !== keys.length || !keys.every(key => Object.hasOwn(row, key))) {
        throw Error('共用模板中有缺失或不允许的属性。');
    }
}

function plainList(items) {
    return Array.isArray(items) && Object.keys(items).length === items.length;
}

export function readSharedTemplates(value) {
    exact(value, ['templates']);
    if (!plainList(value.templates)) throw Error('共用模板库格式不正确。');
    const names = new Set(), items = [];
    for (const item of value.templates) {
        exact(item, ['name', 'groups']);
        if (!plainList(item.groups)) throw Error('共用模板分组格式不正确。');
        let i = 0;
        const groups = [];
        for (const group of item.groups) {
            exact(group, ['title', 'fields']);
            if (!plainList(group.fields)) throw Error('共用模板字段格式不正确。');
            const fields = [];
            for (const field of group.fields) {
                exact(field, ['name', 'type', 'value']);
                if (field.type === 'list' && !plainList(field.value)) throw Error('共用模板列表格式不正确。');
                fields.push({ ...field, id: String(++i) });
            }
            groups.push({ title: group.title, fields, id: String(++i) });
        }
        const template = namedTemplate(item.name, { groups });
        if (template.name !== item.name || names.has(item.name)) throw Error('请区分共用模板名称并去掉首尾空格。');
        names.add(item.name);
        items.push(template);
    }
    if (new TextEncoder().encode(JSON.stringify(value)).length > 8 * 1024 * 1024) throw Error('共用状态模板库超过 8 MiB。');
    return items;
}

export function validateSharedLibrary(value) {
    readSharedTemplates(value);
    return true;
}

export function sharedRecord(template, includeValues = false) {
    const { name, data } = namedTemplate(template.name, template.data);
    const initial = { text:'', number:'0', list:[], boolean:false, progress:{current:'0', max:'100'} };
    return { name, groups: data.groups.map(group => ({
        title: group.title, fields: group.fields.map(field => ({
            name:field.name, type:field.type, value:includeValues ? field.value : structuredClone(initial[field.type]),
        })),
    })) };
}

export function exportTemplate(template) {
    return JSON.stringify({ format: 'amin.status.template/1', ...namedTemplate(template.name, template.data) }, null, 2);
}

export function importTemplate(text) {
    let item;
    try { item = JSON.parse(text); } catch { throw Error('请粘贴完整的模板 JSON。'); }
    if (item?.format !== 'amin.status.template/1') throw Error('请选择二代状态模板。');
    return namedTemplate(item.name, item.data);
}

function single(items, label, key) {
    const matches = items.filter(item => item[key].trim() === label.trim());
    if (matches.length > 1) throw Error('“' + label + '”存在重名，补缺前请先区分名称。');
    return matches[0];
}

// A template can come from a different chat. Its identifiers must never acquire
// references or permissions belonging to the destination.
export function applyTemplate(current, source, mode, newId) {
    validate(current);
    validate(source);
    if (!source.groups.length || !['fill', 'replace'].includes(mode)) throw Error('请先选择有效模板和应用方式。');
    const result = mode === 'fill' ? structuredClone(current) : { groups: [] };
    for (const group of source.groups) {
        let target;
        if (mode === 'fill') {
            single(source.groups, group.title, 'title');
            target = single(result.groups, group.title, 'title');
        }
        if (!target) {
            target = { id: newId(), title: group.title, fields: [] };
            result.groups.push(target);
        }
        for (const field of group.fields) {
            if (mode === 'fill') {
                single(group.fields, field.name, 'name');
                if (single(target.fields, field.name, 'name')) continue;
            }
            target.fields.push({ ...structuredClone(field), id: newId() });
        }
    }
    validate(result);
    return result;
}

export function preferencesOf(api, notice, active = () => true) {
    let version, settings = {}, failed = false;
    if (api) {
        try {
            const result = api.read();
            version = result.version;
            settings = structuredClone(result.value ?? {});
            if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw Error();
            for (const key of ['folded', 'locked', 'remind']) {
                if (key in settings && (!Array.isArray(settings[key]) || !settings[key].every(id => typeof id === 'string'))) throw Error();
            }
            if ('rules' in settings && (!Array.isArray(settings.rules) || !settings.rules.every(row =>
                row && ['title', 'body', 'role', 'mode'].every(key => typeof row[key] === 'string') &&
                typeof row.enabled === 'boolean'))) throw Error();
            if ('templates' in settings) settings.templates = settings.templates.map(item => namedTemplate(item.name, item.data));
        } catch {
            settings = {};
            failed = true;
            notice('状态偏好无法读取，已停止写入偏好。请重新打开核对。', true);
        }
    }
    let tail = Promise.resolve();
    const data = { layout: 'cards', generationTheme: 'adaptive', folded: [], locked: [], remind: [], templates: [], rules: [], ...settings };
    let confirmed = structuredClone(data);
    function save(patch) {
        if (failed) return Promise.reject(Error('偏好保存失败，请重新打开后再修改。'));
        Object.assign(data, patch);
        const snapshot = structuredClone(data);
        // Serialize rapid fold/layout changes against the last acknowledged revision.
        const task = tail.then(async () => {
            if (failed) throw Error('前一次偏好未保存，请重新打开。');
            if (!active()) throw Error('已离开状态面板。');
            if (api) version = (await api.write(snapshot, version)).version;
            confirmed = snapshot;
        });
        tail = task.catch(() => {
            failed = true;
            Object.assign(data, confirmed);
        });
        return task;
    }
    return { data, save };
}
