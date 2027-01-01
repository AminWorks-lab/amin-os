import { ensure, object } from '../../core/guard.js';
import { sha256HexSync } from './digest.js';

export const limits = [5, 10, 20, 50];
export const modes = { all: '候选最新和恢复前', candidate: '每条候选的最新版本', before: '只看恢复前' };

export function settings(value) {
    return { mode: typeof value?.mode === 'string' && Object.hasOwn(modes, value.mode) ? value.mode : 'all',
        limit: limits.includes(value?.limit) ? value.limit : 10 };
}

// Rows arrive in reverse commit order. A restore may refer back to a much
// older inherited version, so rank by the restore, not the target timestamp.
export function checkpoints(rows, history, config) {
    const { mode, limit } = settings(config);
    const result = [], seen = new Set(), candidates = new Set();
    function include(version, reason) {
        const info = history.versions[version];
        if (!info || info.depth < 0 || info.action === 'erased' || seen.has(version)) return;
        seen.add(version);
        result.push({ version, origin: info.origin, reason });
    }
    for (const { version } of rows) {
        const info = history.versions[version];
        if (!info || info.depth < 0 || info.action === 'erased') continue;
        if (mode !== 'candidate' && ['load', 'recover', 'restoreFile'].includes(info.action)) {
            include(info.before, '恢复前（操作记录 ' + (version + 1) + '）');
        }
        if (mode !== 'before' && !candidates.has(info.node)) {
            candidates.add(info.node);
            include(version, info.node === 0 ? '对话前最新' : '候选最新');
        }
        if (result.length >= limit) break;
    }
    return result.slice(0, limit);
}

// Preflight only. Keep no parsed payload or chat key in the returned list.
// A restore always goes through restoreProgress, including a fresh read,
// model validation, target checks, confirmation and durable verification.
export async function inspectBackup(file) {
    ensure(file?.size > 0 && file.size <= 32 * 1024 * 1024, 'FILE_SIZE', '文件为空或超过 32 MiB。');
    let data, graph;
    const invalid = '无法识别完整的二代进度备份。';
    try { data = JSON.parse(await file.text()); }
    catch { throw Error('无法读取 JSON 文件。'); }
    const branch = data?.format === 'amin-branch-point/1';
    const { raw, index, point } = data?.progress ?? {};
    ensure((branch ? point === true : data?.format === 'amin-app-content/1') &&
        !data.warning && !data.omitted && typeof raw === 'string' && index?.format === 1 &&
        object(index.owners) && Object.keys(index.owners).length > 0, 'FILE', invalid);
    const bytes = new TextEncoder().encode(raw).length;
    ensure(bytes <= 12 * 1024 * 1024 && bytes === index.bytes &&
        sha256HexSync(raw) === index.digest, 'FILE', '进度大小或摘要不匹配。');
    try { graph = JSON.parse(raw); }
    catch { throw Error(invalid); }
    ensure(Array.isArray(graph?.changes) && Array.isArray(graph.pins) &&
        graph.pins.length === index.pins && (!point || graph.pins.length === 1) &&
        (!branch || graph.key === data.source), 'FILE', invalid);
    return { kind: branch ? '分支副本' : point === true ? '单份存档' : '全部进度',
        apps: Object.keys(index.owners).length, pins: graph.pins.length, versions: graph.changes.length,
        status: !branch && Object.hasOwn(index.owners, 'amin.status'), digest: index.digest.slice(0, 12) };
}
