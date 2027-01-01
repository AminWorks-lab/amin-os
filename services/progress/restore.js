import { ensure, failure, object } from '../../core/guard.js';
import { comparison, decode, locate, parts, restorePoint } from './model.js';
import { branchRoute, collectPoint } from './history.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fileLimit = 32 * 1024 * 1024;
const invalid = '需要完整的二代进度导出文件。没有改动本聊天的资料。';

async function readFile(file) {
    ensure(file?.size > 0 && file.size <= fileLimit && typeof file.text === 'function',
        'FILE_SIZE', '请选择非空且不超过 32 MiB 的本机 JSON 文件。');
    let data;
    try { data = JSON.parse(await file.text()); }
    catch { throw failure('FILE', '无法读取这个 JSON 文件，请核对文件内容。'); }
    const branch = data?.format === 'amin-branch-point/1';
    ensure((branch || data?.format === 'amin-app-content/1') && !data.warning && !data.omitted &&
        object(data.progress?.index?.owners) && Object.keys(data.progress.index.owners).length &&
        typeof data.progress.raw === 'string', 'FILE', invalid);
    if (branch) ensure(data.progress.point === true && typeof data.source === 'string', 'BRANCH_FILE', invalid);
    // Ignore other applications' data, installation state and grants entirely.
    return { fileData: data.progress, source: branch ? data.source : null };
}

function optionsFor(graph, tokens) {
    const position = locate(graph, tokens);
    const options = graph.pins.slice().reverse().map(pin => ({
        title: '存档 · ' + pin.title, text: pin.version < 0 ? '初始空白' : '版本 ' + (pin.version + 1),
        version: pin.version,
    }));
    if (position.exact && position.head >= 0 && !options.some(v => v.version === position.head)) {
        options.unshift({ title: '文件中当前候选的进度', text: '版本 ' + (position.head + 1), version: position.head });
    }
    return options;
}

export async function restoreProgress({ file, scope, ticket, models, storage, current, name, guard, drafts,
    loadModels, write, confirm, signal, statusOnly = false }) {
    const expected = current(), destination = scope.key;
    const active = () => {
        guard();
        ticket.assertActive();
        ensure(scope.key === destination, 'EXPIRED', '目标聊天已切换，请重新选择文件。');
        ensure(![...drafts.values()].some(app => app.memory.draft?.entries?.[ticket.key]),
            'DIRTY', '请先保存或放弃这条候选的未保存进度，再恢复文件。');
        ensure(same(current(), expected), 'CONFLICT', '当前进度已更新，请重新选择文件。');
    };
    active();
    const { fileData, source } = await readFile(file);
    active();
    const route = source === null ? null : branchRoute(source, destination);
    const { index, raw: incoming } = fileData;
    const uncertain = fileData.uncertain ?? [];
    ensure(Array.isArray(uncertain) && uncertain.length <= 20000 && uncertain.every(hash =>
        typeof hash === 'string' && /^[a-f0-9]{64}$/u.test(hash)), 'FILE', invalid);
    const owners = Object.keys(index.owners);
    const local = Object.keys(expected?.owners ?? {});
    ensure(!statusOnly || source === null, 'BRANCH_SCOPE', '分支副本只能按整份存档收纳。');
    ensure(statusOnly || local.every(id => owners.includes(id)), 'INCOMPLETE',
        '文件缺少当前进度中已有的应用，无法完整恢复。');
    await loadModels([...new Set([...owners, ...local])], active);
    active();
    const backup = decode(source ?? destination, index, incoming, models);
    ensure(JSON.stringify(backup) === incoming, 'FILE', invalid);
    const raw = await storage.rawProgress(scope.key, signal);
    active();
    const snapshot = { raw, meta: expected, uncertain };
    const title = scope.label + ' · ' + ticket.label;
    const boundary = '仅恢复进度。保留聊天原文、酒馆原件、写作、朗读、安装状态和授权。';
    let graph, prompt, message;
    if (statusOnly) {
        const existing = decode(destination, expected, raw, models);
        const options = optionsFor(backup, ticket.tokens).filter(item =>
            Object.hasOwn(parts(backup, item.version), 'amin.status'));
        ensure(options.length, 'NO_STATUS', '备份中没有匹配当前候选或命名档的已存状态栏。');
        const selected = await confirm({ title: '仅导回状态栏', description: title + '。请选择已保存状态的来源。',
            choices: options, single: true, accept: '核对状态差异', signal });
        active();
        if (selected === false) return '';
        ensure(Array.isArray(selected) && selected.length === 1 && Number.isInteger(selected[0]) &&
            options[selected[0]], 'DECLINED', '未选择状态来源。');
        const option = options[selected[0]];
        graph = restorePoint(existing, ticket.tokens, backup, option.version, index.digest, models, { statusOnly: true });
        prompt = { title: '只恢复“' + option.title + '”中的状态栏？',
            description: title + '。仅恢复状态栏及其联动处理记录。角色和世界副本、其他应用、聊天正文均保持不变。可以撤销。',
            ...comparison(existing, locate(existing, ticket.tokens).head, { ...graph, owners: { 'amin.status': graph.owners['amin.status'] } },
                locate(graph, ticket.tokens).head, models, name),
            accept: '只恢复状态栏' };
        message = '已导回并核对当前候选的状态栏，其他应用未改动。';
    } else if (fileData.point === true) {
        ensure(raw !== undefined || expected === undefined, 'MISSING', '缺失原进度，单份存档无法补齐历史。请先找回完整备份。');
        ensure(!uncertain.length, 'FILE', invalid);
        const existing = decode(scope.key, expected, raw, models);
        // Repack a single verified point in the destination. No imported
        // path pointer, execution permission or link to the source survives.
        graph = collectPoint(existing, route ? { ...backup, key: destination } : backup, index.digest, models);
        const pin = backup.pins[0];
        prompt = {
            title: (route ? '收纳分支副本' : '收纳') + '“' + pin.title + '”？',
            description: (route ? route + '。只复制资料，不新建聊天、不核对正文是否相同、两端不联动。' : '') +
                title + '。仅新增命名存档，不切换当前进度。以下为日后读取时与当前资料的差异。' + boundary,
            ...comparison(existing, locate(existing, ticket.tokens).head, backup, pin.version, models, name),
            accept: '收纳存档',
        };
        message = '已收纳“' + pin.title + '”。可在进度应用的存档与历史中预览并读取。';
    } else if (raw === undefined) {
        // Empty store or a missing body whose *entire* receipt matches.
        ensure(expected === undefined || same(index, expected), 'MISSING',
            '本机缺少进度内容，文件与已有保存索引不完全一致，已保留现场。');
        graph = backup;
        if (expected) graph.revision++;
        prompt = {
            title: expected ? '补回与本机索引一致的进度？' : '恢复这个聊天的进度和历史？',
            description: title + '。将恢复文件内所有候选的历史与命名存档。' + boundary,
            preview: owners.map(name).join('、') + '\n共 ' + graph.changes.length + ' 个历史版本，' +
                graph.pins.length + ' 份命名存档。' +
                graph.pins.map(pin => '\n· ' + pin.title).join(''),
            accept: '恢复全部进度',
        };
        message = '已恢复并核对本聊天的进度和历史。未安装的应用可在应用中心重装。';
    } else {
        // Never replace a live or unverified payload with a different file.
        const existing = decode(scope.key, expected, raw, models);
        if (raw === incoming) return '文件与本机进度完全一致，无需恢复。';
        const options = optionsFor(backup, ticket.tokens);
        ensure(options.length, 'NO_POINT', '文件没有与当前候选对应的版本，也没有命名存档。已有记录未改动。');
        const selected = await confirm({
            title: '选择文件中的恢复点', description: title + '。本机已有进度，仅把选定的资料恢复到当前候选。',
            choices: options, single: true, accept: '核对差异', signal,
        });
        active();
        if (selected === false) return '';
        ensure(Array.isArray(selected) && selected.length === 1 && Number.isInteger(selected[0]) &&
            options[selected[0]], 'DECLINED', '未选择恢复点。');
        const option = options[selected[0]];
        graph = restorePoint(existing, ticket.tokens, backup, option.version, index.digest, models);
        prompt = {
            title: '恢复“' + option.title + '”？',
            description: title + '。保留修改前版本、其他候选和本机存档，可以撤销。' + boundary,
            ...comparison(existing, locate(existing, ticket.tokens).head, backup, option.version, models, name),
            accept: '恢复到当前候选',
        };
        message = '已恢复并核对当前候选。可在进度应用中撤销本次恢复。';
    }
    const ok = await confirm({ ...prompt, signal });
    active();
    if (ok !== true) return '';
    await write(snapshot, graph, active);
    guard();
    ticket.assertActive();
    const [checked, body] = await Promise.all([storage.load(scope.key, signal), storage.rawProgress(scope.key, signal)]);
    guard();
    ticket.assertActive();
    ensure(same(checked.progress, snapshot.meta) && body === snapshot.raw, 'UNCONFIRMED',
        '已提交，但读回结果与本次恢复不一致。请重新载入本聊天核对。');
    return message;
}
