const initial = {
    next: 1,
    writing: [],
    content: [
        { id: 'normal', name: '正常模式', text: '贴近当下情境，保持人物反应自然。' },
        { id: 'nsfw', name: 'NSFW 模式', text: '' },
        { id: 'violence', name: '暴力模式', text: '突出对抗过程和事件后果，保持人物动机连贯。' },
        { id: 'absurd', name: '无厘头模式', text: '使用荒诞幽默和意外反转，承接已发生的情节。' },
    ],
    trash: {},
};

function validateItem(item) {
    if (!item || typeof item.id !== 'string' || !item.id || item.id === 'sample' ||
        typeof item.name !== 'string' || !item.name.trim() || item.name.length > 40 ||
        typeof item.text !== 'string') throw Error('预设格式不正确，名称须为 1 至 40 字。');
    if (/(?:sk-[\w-]{16,}|Bearer\s+[\w.-]{16,}|-----BEGIN .*PRIVATE KEY-----)/i.test(item.name + '\n' + item.text))
        throw Error('预设似乎包含密钥，请移除后再保存。');
}

export function readLibrary(value) {
    if (value == null) return structuredClone(initial);
    if (!Number.isSafeInteger(value.next) || value.next < 1 || !value.trash) throw Error('预设库格式错误，原件已保留。');
    const ids = new Set();
    for (const key of ['writing', 'content']) {
        if (!Array.isArray(value[key])) throw Error('无法读取预设列表。');
        const names = new Set();
        for (const item of value[key]) {
            validateItem(item);
            if (isShared(item.id) && value.format !== sharedFormat) throw Error('本聊预设不能占用共用编号。');
            const name = item.name.trim().toLocaleLowerCase();
            if (names.has(name)) throw Error('已存在同名预设，请换一个名称。');
            if (ids.has(item.id)) throw Error('存在重复的预设编号。');
            names.add(name);
            ids.add(item.id);
        }
        if (value.trash[key]) validateItem(value.trash[key]);
    }
    return structuredClone(value);
}

export function changePreset(previous, key, action, data = {}, prefix = 'preset-') {
    const library = readLibrary(previous);
    if (!['writing', 'content'].includes(key)) throw Error('未知预设库。');
    const list = library[key];
    const index = list.findIndex(x => x.id === data.id);
    if (action !== 'restore' && data.id && index < 0) throw Error('预设已失效，请重新选择。');
    let id;
    if (action === 'restore') {
        const item = library.trash[key];
        if (!item) throw Error('没有可以恢复的预设。');
        list.push(item);
        id = item.id;
        delete library.trash[key];
    } else if (action === 'delete' && index >= 0) {
        [library.trash[key]] = list.splice(index, 1);
        id = '';
    } else if (action === 'save' || action === 'copy') {
        const create = action === 'copy' || index < 0;
        id = create ? prefix + library.next++ : data.id;
        const item = { id, name: data.name.trim(), text: data.text.trim() };
        if (!item.text && key === 'writing') throw Error('请填写文风说明。');
        if (create) list.push(item);
        else list[index] = item;
    } else throw Error('请先选择预设。');
    return { value: readLibrary(library), id };
}

const format = 'amin.writing.presets/1';

function assertKind(key) {
    if (!['writing', 'content'].includes(key)) throw Error('未知预设库。');
}

export function exportPresets(value, key) {
    assertKind(key);
    const items = readLibrary(value)[key].map(({ name, text }) => ({ name, text }));
    if (!items.length) throw Error('这个库还没有已保存的预设。');
    return JSON.stringify({ format, key, items }, null, 2);
}

export function mergePresets(previous, key, source) {
    assertKind(key);
    if (typeof source !== 'string' || source.length > 2_000_000) throw Error('预设 JSON 过大。');
    let parsed;
    try { parsed = JSON.parse(source); } catch { throw Error('请粘贴完整的预设 JSON。'); }
    if (parsed?.format !== format || parsed.key !== key || Object.keys(parsed).length !== 3 ||
        !Array.isArray(parsed.items) || !parsed.items.length || parsed.items.length > 1000) {
        throw Error('请选择相同类型的预设库，每次最多导入 1000 项。');
    }
    const library = readLibrary(previous);
    const normalize = name => name.trim().toLocaleLowerCase();
    const names = new Map(library[key].map(item => [normalize(item.name), item]));
    const added = [];
    let skipped = 0;
    for (const row of parsed.items) {
        if (!row || Object.keys(row).length !== 2 || typeof row.name !== 'string' ||
            typeof row.text !== 'string' || /[\r\n\0]/u.test(row.name) || key === 'writing' && !row.text.trim()) {
            throw Error('预设只能包含名称和要求，文风说明不能为空。');
        }
        const { name, text } = row;
        validateItem({ id: 'import', name, text });
        let title = name.trim(), copy = 1;
        while (names.has(normalize(title)) && names.get(normalize(title)).text !== text) {
            title = name.trim().slice(0, 29) + ' 导入 ' + copy++;
        }
        if (names.has(normalize(title))) { skipped++; continue; }
        const item = { id: 'preset-' + library.next++, name: title, text };
        added.push(item);
        names.set(normalize(title), item);
        library[key].push(item);
    }
    return { value: readLibrary(library), added, skipped };
}

const sharedFormat = 'amin.writing.shared/1';
const kinds = ['writing', 'content'];
const prefix = 'shared-';
export const isShared = id => id?.startsWith(prefix);

// A chat backup may carry the selected ID but must not carry shared prompts.
// A counter alone could bind a draft to a different device's first preset.
const reference = /^shared-([wc])-[a-f0-9]{32}-([1-9]\d*)$/u;
export function sharedReference(id, kind) {
    const match = typeof id === 'string' && reference.exec(id);
    return !!match && (!kind || match[1] === kind[0]);
}

// This store is deliberately narrower than preferences. Reject unknown fields
// instead of copying private chat state or discarding a newer format on write.
export function validateSharedLibrary(data) {
    const only = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
        Object.keys(obj).every(k => keys.includes(k));
    if (!only(data, ['format', 'next', 'trash', ...kinds]) || data.format !== sharedFormat ||
        !only(data.trash, kinds) || !kinds.every(key => Array.isArray(data[key]) &&
            Object.keys(data[key]).length === data[key].length))
        throw Error('共用预设库格式错误，原件已保留。');
    const result = readLibrary(data);
    const ids = new Set();
    for (const kind of kinds) {
        const rows = [...result[kind]];
        if (Object.hasOwn(result.trash, kind)) rows.push(result.trash[kind]);
        for (const item of rows) {
            if (!only(item, ['id','name','text']) || !sharedReference(item.id,kind) ||
                Number(reference.exec(item.id)[2]) >= result.next || ids.has(item.id) ||
                kind === 'writing' && !item.text.trim()) throw Error('共用预设条目无效，原件已保留。');
            ids.add(item.id);
        }
    }
    return result;
}

export async function openShared(api, signal) {
    try {
        const { value, version } = await api.read(signal);
        if (typeof version !== 'string') throw Error('共用预设版本无效。');
        return { api, version, value: validateSharedLibrary(value === null ?
            { format:sharedFormat, next: 1, writing: [], content: [], trash: {} } : value) };
    } catch (error) {
        signal?.throwIfAborted();
        return { api, error: error.message || '无法读取共用预设。' };
    }
}

export function changeShared(previous, key, action, data) {
    const create = action === 'copy' || action === 'save' && !data?.id;
    const unique = create ? Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2,'0')).join('') : '';
    const next = changePreset(validateSharedLibrary(previous), key, action, data, prefix + key[0] + '-' + unique + '-');
    return { ...next, value: validateSharedLibrary(next.value) };
}
