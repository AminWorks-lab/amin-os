export const MAX_BYTES = 32768;
const own = (value, key) => Object.hasOwn(value, key);
const reserved = new Set(['constructor', 'prototype', '__proto__']);
const types = ['text', 'textarea', 'integer', 'select', 'check'];
const bytes = text => new TextEncoder().encode(text).length;
const fail = message => { throw Error(message); };

function exact(value, keys) {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).some(k => !keys.includes(k)))
        fail('包含未支持的属性。只接受声明式表单，不接受脚本、权限、链接或其他指令。');
}

function label(value, limit) {
    if (typeof value !== 'string' || !value.trim() || value.length > limit ||
        /[<>\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value))
        fail('名称、说明或选项为空、过长，或包含标记及控制字符。');
    return value;
}

function validate(pkg) {
    exact(pkg, ['format', 'id', 'name', 'description', 'version', 'dataVersion', 'fields']);
    if (pkg.format !== 'amin.form/1' || pkg.dataVersion !== 1) fail('不支持此包格式或数据版本，原数据未改变。');
    if (typeof pkg.id !== 'string' || !/^[a-z][a-z0-9-]{0,30}\.[a-z][a-z0-9-]{0,30}$/u.test(pkg.id) ||
        pkg.id.startsWith('amin.') || pkg.id.split('.').some(k => reserved.has(k)))
        fail('应用 ID 应为作者名和应用名，例如 demo.scene-notes。amin 名称空间仅供内置应用使用。');
    if (typeof pkg.version !== 'string' || !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/u.test(pkg.version))
        fail('请使用三段数字版本号，例如 1.0.0。');
    label(pkg.name, 48);
    if (own(pkg, 'description')) label(pkg.description, 240);
    if (!Array.isArray(pkg.fields) || !pkg.fields.length || pkg.fields.length > 24) fail('每个包需要 1 到 24 个字段。');
    const ids = new Set();
    for (const field of pkg.fields) {
        exact(field, field?.type === 'select' ? ['id', 'label', 'type', 'options'] : ['id', 'label', 'type']);
        if (typeof field.id !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/u.test(field.id) ||
            reserved.has(field.id) || ids.has(field.id)) fail('字段 ID 无效或重复。');
        ids.add(field.id);
        label(field.label, 60);
        if (!types.includes(field.type)) fail('不支持此字段类型。');
        if (field.type === 'select') {
            const options = field.options;
            if (!Array.isArray(options) || !options.length || options.length > 30 || new Set(options).size !== options.length)
                fail('下拉框需包含 1 到 30 个不重复的选项。');
            for (const option of options) label(option, 60);
        }
    }
    if (bytes(JSON.stringify(pkg)) > MAX_BYTES) fail('单个应用包上限为 32 KiB。');
    return pkg;
}

export function parsePackage(text) {
    if (typeof text !== 'string' || bytes(text) > MAX_BYTES) fail('请提供不超过 32 KiB 的 JSON 包。');
    let result;
    try { result = JSON.parse(text.replace(/^\uFEFF/u, '')); }
    catch { fail('JSON 无法解析，请检查括号、引号和逗号。'); }
    return validate(result);
}

export function fieldsFor(pkg, values = {}) {
    exact(values, pkg.fields.map(f => f.id));
    const output = {};
    for (const { id, label, type, options } of pkg.fields) {
        const value = own(values, id) ? values[id] : type === 'check' ? false : '';
        if (type === 'check' ? typeof value !== 'boolean' : typeof value !== 'string' ||
            value.length > (type === 'textarea' ? 4000 : 240) ||
            (type === 'select' && value !== '' && !options.includes(value)) ||
            (type === 'integer' && value !== '' && !/^-?\d{1,12}$/u.test(value)) ||
            (type === 'text' && /[\r\n]/u.test(value))) fail('请检查「' + label + '」的内容或长度。');
        output[id] = value;
    }
    return output;
}

export function readWorkshop(data) {
    if (data === null) return { format: 1, entries: [] };
    exact(data, ['format', 'entries']);
    if (data.format !== 1 || !Array.isArray(data.entries) || data.entries.length > 24)
        fail('此工坊存档版本不兼容，已停止写入。');
    const ids = new Set();
    for (const entry of data.entries) {
        exact(entry, ['pkg', 'state', 'values']);
        const pkg = validate(entry.pkg);
        if (ids.has(pkg.id) || !['enabled', 'disabled', 'removed'].includes(entry.state))
            fail('工坊存档有重复或异常项目，已停止写入。');
        ids.add(pkg.id);
        if (!own(entry, 'values') || !entry.values || Object.keys(entry.values).length !== pkg.fields.length)
            fail('工坊存档的字段不完整，已停止写入。');
        fieldsFor(pkg, entry.values);
    }
    return structuredClone(data);
}

export function planInstall(data, pkg) {
    validate(pkg);
    const old = data.entries.find(e => e.pkg.id === pkg.id);
    if (!old) {
        if (data.entries.length >= 24) fail('每个聊天最多保留 24 个小应用，请先清除不需要的记录。');
        return '安装';
    }
    const previous = old.pkg;
    const before = previous.version.split('.').map(Number);
    const change = pkg.version.split('.').map((v, i) => Number(v) - before[i]).find(Boolean);
    if (!change || change < 0) fail('版本须高于已保留的 ' + previous.version + '。同版本请使用重新安装。');
    for (const field of previous.fields) {
        const next = pkg.fields.find(f => f.id === field.id);
        if (next?.type !== field.type || field.options?.some(option => !next.options.includes(option)))
            fail('更新移除或改变了原字段或选项，不能沿用资料。请用新的应用 ID 安装。');
    }
    return old.state === 'removed' ? '更新并重新安装' : '更新';
}

// Pure transitions let the window submit one revision-checked write per action.
export function change(data, action, id, value) {
    const next = readWorkshop(data);
    const item = next.entries.find(e => e.pkg.id === id);
    if (action === 'install') {
        planInstall(next, value);
        if (id !== value.id) fail('应用 ID 不一致。');
        const replacement = {
            pkg: structuredClone(value), values: fieldsFor(value, item?.values),
            state: item?.state === 'disabled' ? 'disabled' : 'enabled',
        };
        if (item) Object.assign(item, replacement);
        else next.entries.push(replacement);
    } else if (!item) fail('找不到此应用。');
    else if (action === 'save' && item.state === 'enabled') item.values = fieldsFor(item.pkg, value);
    else if (action === 'disable' && item.state === 'enabled') item.state = 'disabled';
    else if (action === 'enable' && item.state === 'disabled') item.state = 'enabled';
    else if (action === 'uninstall' && item.state !== 'removed') item.state = 'removed';
    else if (action === 'restore' && item.state === 'removed') item.state = 'enabled';
    else if (action === 'clear') {
        if (item.state === 'removed') next.entries.splice(next.entries.indexOf(item), 1);
        else item.values = fieldsFor(item.pkg);
    } else fail('当前状态不支持此操作，请重新读取。');
    return next;
}
