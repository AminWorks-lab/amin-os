import { checkLive, ensure, failure, object, own } from '../core/guard.js';
import { settingsOf } from '../apps/writing/draft.js';

const WRITING = 'amin.writing', READING = 'amin.reading';
const FILE_LIMIT = 32 * 1024 * 1024;
const DATA_LIMIT = 2 * 1024 * 1024;
const invalid = '文件的写作或朗读资料格式不兼容，请使用同版本的完整导出记录。';

async function readFile(file, key) {
    ensure(Number.isSafeInteger(file?.size) && file.size > 0 && file.size <= FILE_LIMIT &&
        typeof file.text === 'function', 'FILE_SIZE', '请选择非空且不超过 32 MiB 的本机 JSON 文件。');
    let input;
    try { input = JSON.parse(await file.text()); }
    catch { throw failure('FILE', '无法读取 JSON 文件，请核对文件内容。'); }
    ensure(object(input) && input.format === 'amin-app-content/1' && object(input.data), 'FILE', invalid);
    ensure(input.scope === key, 'SCOPE', '文件缺少当前聊天的标识或来自其他聊天。不能按聊天名称匹配。');
    return input.data;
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
            case 'dialogueVolume': return Number.isFinite(item) && item >= 0 && item <= 1;
            case 'pauseMs':
            case 'dialoguePauseMs': return Number.isFinite(item) && item >= 0 && item <= 2000;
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
        const draft = drafts.get(id)?.memory?.draft;
        return draft != null && draft.dirty !== false;
    };
    const data = await readFile(file, key);
    unchanged();
    const choices = [], skipped = [];
    for (const id of [WRITING, READING]) {
        if (!own(data, id)) continue;
        const { manifest } = directory.get(id);
        ensure(manifest.id === id && manifest.stores.includes('chat') && manifest.dataVersion === 1 &&
            directory.compatible(current(), id), 'INCOMPATIBLE', '应用或现有资料版本不兼容，请先核对应用版本。');
        const value = inspect(id, data[id]);
        const name = manifest.name;
        const prior = own(current().data, id) ? inspect(id, current().data[id]) : undefined;
        if (JSON.stringify(prior) === JSON.stringify(value)) {
            skipped.push(name + '内容已相同');
            continue;
        }
        if (dirty(id)) {
            skipped.push(name + '有未保存的草稿');
            continue;
        }
        const status = !current().apps[id] ? '（未安装，仅保留资料）' :
            !current().apps[id].enabled ? '（已停用）' : '';
        choices.push({ id, value, prior, name, title: name + status + (prior ? ' · 覆盖' : ' · 新增'),
            text: '当前：' + preview(prior) + '\n文件：' + preview(value) });
    }
    const omitted = skipped.length ? '已跳过' + skipped.join('、') + '。' : '';
    if (!choices.length && skipped.length) return omitted + '未修改任何资料。';
    ensure(choices.length, 'EMPTY', '文件中没有可导入的写作或朗读资料。');
    const selected = await confirm({
        title: '导入当前聊天的应用资料？',
        description: scope.label + '。仅替换勾选项目的正文与随稿设置。保留安装状态、权限、自动规则、AI 设置、音频和进度。不会触发朗读。' + omitted,
        detail: choices.map(({ name, prior, value }) => name + ' · 当前\n' + JSON.stringify(prior ?? null, null, 2) +
            '\n' + name + ' · 文件\n' + JSON.stringify(value, null, 2)).join('\n\n'),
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
    await save(Object.fromEntries(targets.map(({ id, value }) => [id, value])), check);
    active();
    return '已导入' + targets.map(item => item.name).join('、') + '资料。' + omitted;
}
