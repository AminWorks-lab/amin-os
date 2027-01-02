import { checkLive, ensure, failure, object, own } from '../core/guard.js';
import { settingsOf } from '../apps/writing/draft.js';
import { readLibrary, sharedReference } from '../apps/writing/library.js';

const WRITING = 'amin.writing', READING = 'amin.reading';
const FILE_LIMIT = 32 * 1024 * 1024;
const DATA_LIMIT = 2 * 1024 * 1024;
const invalid = '文件的写作或朗读资料格式不兼容，请使用同版本的完整导出记录。';
const libraryFormat = 'amin.writing.library/1';
const kinds = ['writing', 'content'];
const nameKey = name => name.trim().toLocaleLowerCase();

// A library is portable content, never a preferences snapshot. Keep source IDs
// only so the selected draft and its recent styles can follow the definitions.
export function exportLibraries(state) {
    const stored = state.preferences?.[WRITING]?.value;
    if (stored == null) return {};
    const library = readLibrary(stored);
    const result = { format: libraryFormat };
    for (const key of kinds) result[key] = library[key].map(({ id, name, text }) => ({ id, name, text }));
    readDefinitions(result);
    return result.writing.length || result.content.length ? { [WRITING]: result } : {};
}

function readDefinitions(source) {
    ensure(object(source) && source.format === libraryFormat && Object.keys(source).length === 3 &&
        kinds.every(key => Array.isArray(source[key])), 'FILE', invalid);
    ensure(new TextEncoder().encode(JSON.stringify(source)).length <= DATA_LIMIT, 'LIMIT', '预设库超过 2 MiB。');
    for (const key of kinds) {
        for (const row of source[key]) {
            ensure(object(row) && Object.keys(row).length === 3 && typeof row.id === 'string' &&
                /^[A-Za-z0-9_-]{1,160}$/u.test(row.id) && !/^sk-[A-Za-z0-9_-]{16,}$/iu.test(row.id) &&
                typeof row.name === 'string' &&
                !/[\r\n\0]/u.test(row.name) && typeof row.text === 'string' &&
                (key !== 'writing' || row.text.trim()), 'FILE', invalid);
        }
    }
    try { return readLibrary({ writing: source.writing, content: source.content, next: 1, trash: {} }); }
    catch { throw failure('FILE', '预设库存在重复、无效或可能包含密钥的内容。未导入任何资料。'); }
}

function mergeLibrary(current, source, existingDraft) {
    const next = readLibrary(current);
    const added = { writing: [], content: [] };
    const refs = { writing: new Map(), content: new Map() };
    const existing = { writing: new Map(), content: new Map() };
    // A library-only import must not silently give an orphaned draft ID a new meaning.
    const reserved = new Set([existingDraft?.writingId, existingDraft?.contentId,
        ...(existingDraft?.recentStyles ?? []), ...kinds.flatMap(k => next[k].map(row => row.id)),
        ...kinds.map(k => next.trash[k]?.id)]);
    const origin = source === undefined ? readLibrary(null) : readDefinitions(source);
    for (const key of kinds) {
        const names = new Map(next[key].map(item => [nameKey(item.name), item]));
        const sourceNames = new Set(origin[key].map(item => nameKey(item.name)));
        const original = new Set(next[key].map(row => row.id));
        for (const row of origin[key]) {
            let name = row.name.trim(), suffix = 1;
            let item = names.get(nameKey(name));
            while (item && item.text !== row.text) {
                // Never let a generated suffix take the exact title of another imported preset.
                do { name = row.name.trim().slice(0, 29) + ' 导入 ' + suffix++; }
                while (sourceNames.has(nameKey(name)));
                item = names.get(nameKey(name));
            }
            if (!item) {
                if (source === undefined) continue;
                let id;
                do {
                    ensure(next.next < Number.MAX_SAFE_INTEGER, 'LIMIT', '预设编号已超出范围。');
                    id = 'preset-' + next.next++;
                } while (reserved.has(id));
                item = { id, name, text: row.text };
                next[key].push(item);
                added[key].push(item);
                names.set(nameKey(name), item);
            }
            refs[key].set(row.id, item.id);
            if (original.has(item.id)) existing[key].set(row.id, item.id);
        }
    }
    return { added, refs, existing, value: readLibrary(next) };
}

function resolveDraft(value, refs) {
    const draft = structuredClone(value);
    const s = draft.settings;
    if (!s) return draft;
    // Shared IDs already refer to a single definition. Never create a local
    // copy or attach the draft to an unrelated same-name preset on import.
    const resolve = (id,kind) => sharedReference(id,kind) ? id : refs[kind].get(id);
    if (s.writingId && s.writingId !== 'sample') s.writingId = resolve(s.writingId,'writing') ?? '';
    if (s.contentId) s.contentId = resolve(s.contentId,'content') ?? '';
    if (s.recentStyles) s.recentStyles = [...new Set(s.recentStyles.map(id =>
        resolve(id,'writing') ?? resolve(id,'content')).filter(Boolean))];
    return draft;
}

async function readFile(file, key) {
    ensure(Number.isSafeInteger(file?.size) && file.size > 0 && file.size <= FILE_LIMIT &&
        typeof file.text === 'function', 'FILE_SIZE', '请选择非空且不超过 32 MiB 的本机 JSON 文件。');
    let input;
    try { input = JSON.parse(await file.text()); }
    catch { throw failure('FILE', '无法读取 JSON 文件，请核对文件内容。'); }
    ensure(object(input) && input.format === 'amin-app-content/1' && object(input.data), 'FILE', invalid);
    ensure(input.scope === key, 'SCOPE', '文件缺少当前聊天的标识或来自其他聊天。不能按聊天名称匹配。');
    ensure(!own(input, 'libraries') || object(input.libraries), 'FILE', invalid);
    return { data: input.data, libraries: input.libraries ?? {} };
}

function writing(value) {
    if (Object.keys(value).some(key => !['text', 'style', 'settings'].includes(key))) return false;
    if (own(value, 'style') && typeof value.style !== 'string') return false;
    if (!own(value, 'settings')) return true;
    const settings = value.settings;
    if (!object(settings)) return false;
    // A partial older draft may lack newer fields. Every present setting must
    // already satisfy the editor's own rules, without truncation or coercion.
    const supported = settingsOf(settings);
    return Object.keys(settings).every(key => {
        if (!own(supported, key)) return false;
        if (key !== 'recentStyles') return settings[key] === supported[key];
        return Array.isArray(settings[key]) && settings[key].length === supported[key].length &&
            settings[key].every((id, i) => id === supported[key][i]);
    });
}

function reading(value) {
    return Object.entries(value).every(([key, item]) => {
        switch (key) {
            case 'text':
            case 'voice': return typeof item === 'string';
            case 'engine': return item === 'legacy' || item === 'local';
            case 'rate':
            case 'dialogueRate': return Number.isFinite(item) && item >= .5 && item <= 2;
            case 'volume':
            // Local playback limits gain separately. Switching engines retains the service profile.
            case 'dialogueVolume': return Number.isFinite(item) && item >= 0 && item <= 2;
            case 'pauseMs':
            case 'dialoguePauseMs': return Number.isFinite(item) && item >= 0 && item <= 5000;
            default: return false;
        }
    });
}

function inspect(id, record) {
    ensure(object(record) && Object.keys(record).every(key => ['schema', 'version', 'value'].includes(key)) &&
        record.schema === 1 && Number.isSafeInteger(record.version) && record.version >= 1 &&
        object(record.value) && typeof record.value.text === 'string' &&
        (id === WRITING ? writing(record.value) : reading(record.value)), 'FILE', invalid);
    ensure(new TextEncoder().encode(JSON.stringify(record)).length <= DATA_LIMIT, 'LIMIT',
        '单项应用资料超过 2 MiB，无法导入。');
    return record.value;
}

function preview(value) {
    if (!value) return '尚无资料';
    const text = value.text;
    return text.length ? text.length + ' 字符 · ' + text.slice(0, 80) + (text.length > 80 ? '…' : '') : '空正文';
}

// File metadata never determines installed state, grants, scope, schema or local
// version counters. The session commits only the selected values in one write.
export async function restoreChat({ file, scope, current, directory, drafts, signal, confirm, save }) {
    const key = scope.key;
    function active() {
        checkLive(signal);
        scope.assertActive();
        ensure(typeof key === 'string' && key && scope.key === key && current().key === key,
            'EXPIRED', '当前聊天已变化，请重新选择文件。');
    }
    active();
    const baseline = JSON.stringify(current());
    function unchanged() {
        active();
        ensure(baseline === JSON.stringify(current()), 'CONFLICT', '本聊天资料已更新，请重新选择文件并核对。');
    }
    const dirty = id => {
        const memory = drafts.get(id)?.memory;
        return (memory?.draft != null && memory.draft.dirty !== false) ||
            (memory?.floorDrafts instanceof Map && [...memory.floorDrafts.values()].some(row => row && row.dirty !== false));
    };
    const { data, libraries } = await readFile(file, key);
    unchanged();
    const choices = [], skipped = [];
    let library;
    for (const id of [WRITING, READING]) {
        const hasLibrary = id === WRITING && own(libraries, id);
        if (!own(data, id) && !hasLibrary) continue;
        const { manifest } = directory.get(id);
        ensure(manifest.id === id && manifest.shareBackup && manifest.stores.includes('chat') && manifest.dataVersion === 1 &&
            directory.compatible(current(), id), 'INCOMPATIBLE', '应用或现有资料版本不兼容，请先核对应用版本。');
        const raw = own(data, id) ? inspect(id, data[id]) : undefined;
        const name = manifest.name;
        const prior = own(current().data, id) ? inspect(id, current().data[id]) : undefined;
        if (id === WRITING) library = mergeLibrary(current().preferences?.[id]?.value, libraries[id], prior?.settings);
        if (dirty(id)) {
            skipped.push(name + '有未保存的草稿');
            continue;
        }
        const status = !current().apps[id] ? '（未安装，仅保留资料）' :
            !current().apps[id].enabled ? '（已停用）' : '';
        if (hasLibrary) {
            const { writing, content } = library.added;
            if (writing.length || content.length) {
                choices.push({ id, library: true, value: library.added, name: '写作预设库',
                    title: '写作预设库' + status + ' · 合并',
                    text: '新增文风 ' + writing.length + ' 项、内容风格 ' + content.length +
                        ' 项。同名不同内容会另存，不删除原预设。' });
            } else skipped.push('写作预设库没有新内容');
        }
        if (!raw) continue;
        const value = id === WRITING ? resolveDraft(raw, library.refs) : raw;
        const withoutLibrary = id === WRITING ? resolveDraft(raw, library.existing) : raw;
        if (JSON.stringify(prior) === JSON.stringify(value)) {
            skipped.push(name + '内容已相同');
            continue;
        }
        const selected = value.settings;
        const linked = id === WRITING && selected && [selected.writingId,selected.contentId,
            ...(selected.recentStyles ?? [])].some(key => sharedReference(key));
        const warning = (JSON.stringify(raw) !== JSON.stringify(withoutLibrary) ?
            '\n本聊预设按内容重新匹配。未随库导入且本地没有匹配项的选择将被清除。' : '') +
            (linked ? '\n共用预设仅保留选择，不导入预设内容。本机缺少对应项时请重新选择。' : '');
        choices.push({ id, value, prior, name, title: name + status + (prior ? ' · 覆盖' : ' · 新增'),
            withoutLibrary, text: '当前：' + preview(prior) + '\n文件：' + preview(value) + warning });
    }
    const omitted = skipped.length ? '已跳过' + skipped.join('、') + '。' : '';
    if (!choices.length && skipped.length) return omitted + '未修改任何资料。';
    ensure(choices.length, 'EMPTY', '文件中没有可导入的写作或朗读资料。');
    const selected = await confirm({
        title: '导入当前聊天的应用资料？',
        description: scope.label + '。仅合并勾选的预设库、替换勾选的正文与随稿设置。保留安装状态、权限、自动规则、AI 设置、音频和进度。不会触发朗读。' + omitted,
        detail: choices.map(({ name, prior, value, library, withoutLibrary }) => library ?
            name + ' · 将新增\n' + JSON.stringify(value, null, 2) :
            name + ' · 当前\n' + JSON.stringify(prior ?? null, null, 2) +
            '\n' + name + ' · 文件\n' + JSON.stringify(value, null, 2) +
            (JSON.stringify(value) === JSON.stringify(withoutLibrary) ? '' :
                '\n不选预设库时的设置\n' + JSON.stringify(withoutLibrary.settings, null, 2))).join('\n\n'),
        choices: choices.map(({ title, text }) => ({ title, text })),
        dangerous: choices.some(item => item.prior), accept: '导入选中资料', signal,
    });
    if (selected === false || (Array.isArray(selected) && !selected.length)) return '';
    ensure(Array.isArray(selected) && selected.length <= choices.length &&
        new Set(selected).size === selected.length && Array.from(selected).every(i =>
            Number.isSafeInteger(i) && i >= 0 && i < choices.length), 'DENIED', '请重新勾选要导入的应用。');
    const targets = selected.map(i => choices[i]);
    function check() {
        unchanged();
        ensure(targets.every(({ id }) => !dirty(id)), 'DIRTY', '出现未保存的草稿，已停止导入。请先保存或放弃草稿。');
    }
    check();
    const merge = targets.some(item => item.library);
    const values = {};
    for (const item of targets) {
        if (item.library) continue;
        const next = merge ? item.value : item.withoutLibrary;
        if (JSON.stringify(item.prior) !== JSON.stringify(next)) values[item.id] = next;
    }
    if (!merge && !Object.keys(values).length) return '所选内容已相同，未修改任何资料。';
    await save(values, check, merge ? { [WRITING]: library.value } : {});
    active();
    return '已导入' + targets.map(item => item.name).join('、') + '资料。' + omitted;
}
