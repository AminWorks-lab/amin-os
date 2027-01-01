import { ensure, checkLive, uniqueId } from '../../core/guard.js';
import { sameBackups } from '../../core/storage.js';
import { decode, encode, erase, setRetention } from './model.js';
import { restoreProgress } from './restore.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const mismatch = '本机备份与索引不符，请重新载入核对。没有清空进度。';
const conflict = '聊天、进度或备份已变化，请重新打开。';
const summary = ({ id, when, index }) => ({ id, when, digest: index.digest, bytes: index.bytes,
    pins: index.pins, owners: Object.keys(index.owners) });
const attachment = (previous, records, verifyOnly = false) =>
    ({ previous, records, verifyOnly, index: records.map(summary) });

async function readBackups({ storage, scope, signal, index }, active) {
    const rows = await storage.rawBackups(scope.key, signal) ?? [];
    active();
    ensure(Array.isArray(rows) && rows.length === index.length &&
        rows.every((row, i) => row?.index?.owners && same(summary(row), index[i])), 'BACKUP_MISSING', mismatch);
    return rows;
}

async function verifyRecord({ scope, loadModels, models }, record, active) {
    await loadModels(Object.keys(record.index.owners), active);
    active();
    const graph = decode(scope.key, record.index, record.raw, models);
    ensure(JSON.stringify(graph) === record.raw && Object.keys(graph.owners).length &&
        Array.isArray(record.uncertain) && record.uncertain.length <= 20000 &&
        record.uncertain.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)),
    'BACKUP_INVALID', '备份结构不完整，请保留原记录并核对文件。');
    return graph;
}

// A permanent app removal redacts both stores in the same transaction.
// A broken backup cannot be silently skipped or overwritten during removal.
export async function redact(ctx) {
    const { owner, models, active, scope } = ctx;
    const previous = await readBackups(ctx, active);
    const records = [];
    for (const row of previous) {
        if (!Object.hasOwn(row.index.owners, owner)) { records.push(row); continue; }
        const graph = erase(await verifyRecord(ctx, row, active), owner);
        if (graph) {
            const { raw, meta } = encode(graph, scope.key, models);
            records.push({ ...row, raw, index: meta });
        }
    }
    return attachment(previous, records);
}

export async function protectProgress(ctx) {
    const { action, options, scope, ticket, current, backups, signal, guard, drafts, meta,
        read, write, storage, confirm } = ctx;
    const key = scope.key;
    let index = ctx.index;
    const live = () => {
        guard();
        checkLive(signal);
        ticket.assertActive();
        ensure(key === scope.key && !ticket.readOnly, 'EXPIRED', conflict);
    };
    const unchanged = () => {
        live();
        ensure(same(backups(), index), 'CONFLICT', conflict);
    };
    const active = () => {
        unchanged();
        ensure(same(current(), meta), 'CONFLICT', conflict);
        if (action === 'reset' || action === 'create') {
            ensure(![...drafts.values()].some(app => Object.keys(app.memory.draft?.entries ?? {}).length),
                'DIRTY', '本聊天仍有未保存的剧情编辑。请先保存或放弃，再创建完整备份。');
        }
    };
    const ask = async prompt => {
        const ok = await confirm({ ...prompt, signal });
        active();
        return ok === true;
    };
    const checkDisk = async (expected, rows) => {
        const [stored, raw, saved] = await Promise.all([storage.load(key, signal), storage.rawProgress(key, signal),
            storage.rawBackups(key, signal)]);
        live();
        ensure(same(stored.progress, expected.meta) && raw === expected.raw &&
            same(stored.progressBackups ?? [], rows.map(summary)) && sameBackups(saved ?? [], rows),
            'UNCONFIRMED', '未能核对本机写入结果，请重新载入并核对当前进度和备份。');
    };
    active();
    if (action === 'retention') {
        ensure(meta, 'EMPTY', '请先保存一次进度，再调整自动记录数量。');
        const snapshot = await read('amin.status', active);
        const next = setRetention(snapshot.graph, options.limit);
        if ((snapshot.graph.autoPoints?.length ?? 0) > options.limit && !await ask({
            title: '减少自动保存检查点？', description: '只缩减检查点入口，命名存档、历史、当前候选和撤销记录均保留。',
            accept: '更新数量' })) return '';
        await write(snapshot, next, active);
        return options.limit ? '已设置自动保留最近 ' + options.limit + ' 个保存检查点。' : '已关闭自动保存检查点，历史仍保留。';
    }
    if (action === 'status' && options.file) {
        return restoreProgress({ ...ctx, file: options.file, statusOnly: true, guard: unchanged });
    }
    ensure(storage.rawBackups, 'STORAGE', '当前环境不支持独立备份。请先导出文件。');
    const rows = await readBackups(ctx, active);
    if (['restore', 'status', 'delete', 'export'].includes(action)) {
        const record = rows.find(row => row.id === options.id);
        ensure(record, 'BACKUP_MISSING', mismatch);
        if (action === 'delete') {
            if (!await ask({ title: '删除这一份本机备份？', dangerous: true, accept: '永久删除这份备份',
                description: scope.label + ' · ' + new Date(record.when).toLocaleString('zh-CN') +
                    '。不会修改当前进度。删除后无法再用这份本机备份找回内容。' })) return '';
            const snapshot = await read('amin.status', active);
            const rest = rows.filter(row => row !== record);
            await write(snapshot, meta ? snapshot.graph : null, active, undefined, attachment(rows, rest));
            await checkDisk(snapshot, rest);
            return '已删除指定本机备份，当前进度保持不变。';
        }
        await verifyRecord(ctx, record, active);
        const output = { format: 'amin-app-content/1', progress: { index: record.index,
            raw: record.raw, uncertain: record.uncertain } };
        if (action === 'export') return output;
        return restoreProgress({ ...ctx, file: new Blob([JSON.stringify(output)]), statusOnly: action === 'status',
            guard: unchanged, write: (snapshot, graph, verify) =>
                write(snapshot, graph, verify, undefined, attachment(rows, rows, true)) });
    }
    ensure(['create', 'reset'].includes(action) && meta, 'EMPTY', '暂无已保存的剧情进度。');
    const snapshot = await read('amin.status', active);
    active();
    const reset = action === 'reset';
    const uncertain = [...(scope.uncertain ?? [])];
    const found = rows.find(row => row.raw === snapshot.raw && same(row.index, meta) && same(row.uncertain, uncertain));
    let saved = rows;
    if (!found) {
        ensure(rows.length < 3, 'BACKUP_FULL', '本聊已有 3 份本机备份。请先导出并手动删除不再需要的一份。');
        if (!await ask({ title: reset ? '清空前先备份全部剧情？' : '备份当前聊天的全部剧情？',
            description: scope.label + '。包含所有候选、命名档和资料副本。备份只在本浏览器，清除站点数据也会丢失。' +
                (reset ? '核验通过后会再次确认是否清空，取消清空也会保留本次备份。' : ''),
            accept: '保存本机备份' })) return '';
        saved = [{ id: uniqueId(), when: Date.now(), index: meta, raw: snapshot.raw, uncertain }, ...rows];
        await write(snapshot, snapshot.graph, active, undefined, attachment(rows, saved));
        index = saved.map(summary);
    }
    await checkDisk(snapshot, saved);
    active();
    await verifyRecord(ctx, found ?? saved[0], active);
    if (!reset) return found ? '已有相同的完整备份，已重新核验。' : '已保存并核验完整本机备份。';
    if (!await ask({ title: '已核验备份。清空本聊天的全部剧情？', dangerous: true,
        description: scope.label + '。清空所有候选、历史、命名档和资料副本。保留聊天原文、原件、普通应用、偏好和安装状态。' +
            '无法用撤销找回。可从本机备份恢复，请另行导出防止站点数据丢失。',
        preview: Object.keys(meta.owners).map(ctx.name).join('、') + ' · ' + snapshot.graph.changes.length +
            ' 个历史版本 · ' + meta.pins + ' 份存档 · ' + meta.bytes + ' 字节',
        accept: '清空本聊天剧情' })) return '已保留核验过的备份，本聊天剧情未清空。';
    await write(snapshot, null, active, undefined, attachment(saved, saved, true));
    await checkDisk(snapshot, saved);
    return '已清空本聊天剧情。可从近期本机备份恢复。';
}
