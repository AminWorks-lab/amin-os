import { ensure, object, packageId, uniqueId } from './guard.js';

const identity = value => typeof value === 'string' && /^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/iu.test(value);
const title = name => typeof name === 'string' && !!name && name.length <= 32 &&
    name === name.trim() && !/[\x00-\x1f\x7f]/u.test(name);
const exact = (row, keys) => object(row) && Object.keys(row).length === keys.length &&
    keys.every(key => Object.hasOwn(row, key));
const array = (value, max) => Array.isArray(value) && value.length <= max && Object.keys(value).length === value.length;
const list = value => array(value, 128) && value.length > 0 &&
    new Set(value).size === value.length && Array.from(value).every(packageId);

// The account library contains names and package identifiers only. The
// installed instances, preferences and grants never leave their chat.
export function readPresets(value) {
    if (value === undefined) return { format: 1, token: '', defaultId: '', entries: [] };
    ensure(exact(value, ['format', 'token', 'defaultId', 'entries']) && value.format === 1 &&
        identity(value.token) && array(value.entries, 32) &&
        Array.from(value.entries).every(entry => exact(entry, ['id', 'name', 'apps']) &&
            identity(entry.id) && title(entry.name) && list(entry.apps)) &&
        new Set(value.entries.map(entry => entry.id)).size === value.entries.length &&
        new Set(value.entries.map(entry => entry.name.toLowerCase())).size === value.entries.length &&
        (value.defaultId === '' || value.entries.some(entry => entry.id === value.defaultId)),
        'PRESET_DATA', '本机应用预设格式异常，已跳过预设。本聊天仍可单独管理应用。');
    return value;
}

export function checkPresets(library, token) {
    ensure(library.token === token, 'PRESET_CHANGED', '应用预设已在别处修改，请重新载入后再操作。');
}

export function editPresets(library, command, directory) {
    checkPresets(library, command.token);
    const { action, id } = command;
    const entries = library.entries.slice();
    const index = entries.findIndex(entry => entry.id === id);
    let defaultId = library.defaultId;
    ensure(index >= 0 || id === '' && action !== 'delete', 'PRESET_CHANGED', '此预设已不存在，请重新载入。');
    if (action === 'save') {
        const name = typeof command.name === 'string' ? command.name.trim() : '';
        ensure(title(name), 'PRESET_NAME', '请填写 1 至 32 个字符的预设名称。');
        ensure(!entries.some(entry => entry.id !== id && entry.name.toLowerCase() === name.toLowerCase()),
            'PRESET_NAME', '已有同名预设，请换一个名称。');
        ensure(list(command.apps) && typeof command.makeDefault === 'boolean', 'PRESET_APPS', '请至少选择一个应用，不能重复。');
        const apps = directory.list().map(item => item.id).filter(key => command.apps.includes(key));
        ensure(apps.length === command.apps.length, 'PRESET_APPS', '清单里有不可用的应用，请重新选择。');
        ensure(index >= 0 || entries.length < 32, 'PRESET_LIMIT', '本机最多保存 32 套应用预设，请先整理已有预设。');
        const next = { id: id || uniqueId(), name, apps };
        if (index < 0) entries.push(next);
        else entries[index] = next;
        if (command.makeDefault) defaultId = next.id;
        else if (defaultId === next.id) defaultId = '';
    } else if (action === 'default') {
        defaultId = id;
    } else {
        ensure(action === 'delete' && index >= 0, 'PRESET_ACTION', '未知的应用预设操作。');
        entries.splice(index, 1);
        if (defaultId === id) defaultId = '';
    }
    return readPresets({ format: 1, token: uniqueId(), defaultId, entries });
}

// Applying a preset is additive. Disabled packages are deliberate choices,
// and entries that disappeared from the catalog cannot be installed by ID.
export function presetPlan(preset, items) {
    const add = [], disabled = [], unavailable = [], present = [];
    for (const id of preset.apps) {
        const item = items.find(row => row.id === id);
        if (!item || !item.compatible || item.clearing) unavailable.push(item?.name ?? id);
        else if (item.installed) (item.enabled ? present : disabled).push(item.name);
        else add.push(item);
    }
    return { add, disabled, unavailable, present };
}
