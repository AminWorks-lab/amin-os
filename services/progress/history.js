import { ensure, uniqueId } from '../../core/guard.js';
import { sha256HexSync } from './digest.js';
import { apply, emptyGraph, encode, findPin, locate, parts, restorePoint } from './model.js';

// A candidate is a point on a path. Index numbers in the host are mutable.
// Only the depth among non-system messages can be reconstructed from hashes.
export function historyDetails(graph, name, meta, tokens, chat) {
    const depths = [], origins = [], sources = {}, floors = [];
    const visible = Array.isArray(tokens) && Array.isArray(chat);
    if (visible) {
        const current = locate(graph, tokens);
        // A historical view can supply a prefix of the live chat. Only
        // annotate matched nodes; never guess a sibling's old swipe slot.
        const path = [];
        for (let i = current.node; i > 0; i = graph.nodes[i].parent) path.push(i);
        for (let i = 0; i < chat.length && path.length; i++) {
            const row = chat[i];
            if (!row || row.is_system) continue;
            const author = typeof row.name === 'string' ? row.name.trim() : '';
            const speaker = (row.is_user ? '用户' : '角色') + (author ? ' · ' + author : '');
            floors[path.pop()] = { floor: i + 1, speaker, suffix: row.swipes?.length > 1 ?
                ' · 候选 ' + ((row.swipe_id ?? 0) + 1) + '/' + row.swipes.length : '' };
        }
    }
    for (const [i, node] of graph.nodes.entries()) {
        depths[i] = i ? depths[node.parent] + 1 : 0;
        origins[i] = !i ? '对话前' : (floors[i] ? '第 ' + floors[i].floor + ' 楼' + floors[i].suffix :
            '消息 ' + depths[i]) + ' · 来源 ' + i;
    }
    const versions = graph.changes.map(entry => {
        const previous = parts(graph, entry.before);
        const ids = new Set([...Object.keys(previous), ...Object.keys(entry.refs)]);
        const owners = [...ids].filter(id => previous[id] !== entry.refs[id]).map(name);
        if (entry.action === 'restoreFile' && graph.nodes[entry.node]?.hash === importKey(entry.digest)) {
            origins[entry.node] = '收纳的存档 · 来源 ' + entry.node;
        }
        const origin = origins[entry.node];
        if (entry.action !== 'erased') sources[entry.node] = origin;
        // Only recover quotes from the still active path. The version stores
        // positions and digests, never another copy of the chat or prompt.
        const quotes = [];
        if (floors[entry.node] && entry.evidence?.length) {
            const row = chat[floors[entry.node].floor - 1];
            for (const { at, length, digest } of entry.evidence) {
                const text = row?.mes?.slice(at, at + length);
                if (text && sha256HexSync(text) === digest) quotes.push(text);
            }
        }
        return { origin, node: entry.node, owners, action: entry.action, before: entry.before,
            ...(quotes.length ? { quotes } : {}),
            floor: floors[entry.node]?.floor, speaker: floors[entry.node]?.speaker,
            depth: origin.startsWith('收纳') ? -1 : depths[entry.node] };
    });
    return { versions, sources, visible, pins: Object.fromEntries(graph.pins.map(p => [p.id, origins[p.node]])),
        usage: Object.entries(meta?.owners ?? {}).map(([id, info]) => ({ name: name(id), bytes: info.bytes })) };
}

export function filterHistory(rows, history, filter = {}) {
    return rows.filter(row => {
        const detail = history?.versions[row.version];
        if ((filter.source === 'here' || filter.range === 'here') && !row.here) return false;
        if (filter.source && filter.source !== 'here' && String(detail?.node) !== filter.source) return false;
        if (filter.owner && !detail?.owners.includes(filter.owner)) return false;
        if (filter.speaker && filter.speaker !== detail?.speaker) return false;
        if (filter.depth && String(detail?.depth) !== filter.depth) return false;
        if (filter.floor && String(detail?.floor) !== filter.floor) return false;
        if (filter.version && String(row.version + 1) !== filter.version) return false;
        if (filter.date) {
            const d = new Date(row.when);
            if ([d.getFullYear(), d.getMonth() + 1, d.getDate()].map(v => String(v).padStart(2, '0')).join('-') !== filter.date) return false;
        }
        return true;
    });
}

// Repack only reachable values. Do not serialize any other names, upstream
// text, grants, drafts or unrelated versions with a single named point.
export function exportPoint(graph, id, key, models) {
    ensure(graph.key === key, 'CONFLICT', '聊天已经切换，请重新打开。');
    return pack(graph, findPin(graph, id), key, models);
}

export function exportVersion(graph, version, key, models) {
    ensure(graph.key === key, 'CONFLICT', '聊天已经切换，请重新打开。');
    const entry = graph.changes[version];
    ensure(Number.isInteger(version) && entry && entry.action !== 'erased', 'PROGRESS_ACTION', '检查点不可用。');
    return pack(graph, { title: '检查点 ' + (version + 1) + ' · ' + entry.id.slice(0, 8),
        version, when: entry.when }, key, models);
}

function pack(graph, pin, key, models) {
    let saved = emptyGraph(key);
    saved.owners = { ...graph.owners };
    if (Object.keys(parts(graph, pin.version)).length) {
        saved = restorePoint(saved, [], graph, pin.version, sha256HexSync('amin-point'), models);
    }
    const owner = Object.keys(saved.owners)[0];
    saved = apply(saved, [], owner, models, { type: 'pin', title: pin.title, note: pin.note, head: saved.nodes[0].head });
    saved.pins[0].when = pin.when;
    const { meta, raw } = encode(saved, key, models);
    return { format: 'amin-app-content/1', progress: { point: true, index: meta, raw } };
}

const importKey = digest => sha256HexSync('amin-point:' + digest);

// The host chat key is [account, ownerKind, ownerId, chatName, integrity].
// Branch copies are the only path permitted to cross this boundary. A
// normal progress backup is always checked against the full target key.
function identify(key) {
    let value;
    try { value = JSON.parse(key); } catch { /* Reject unknown host identifiers. */ }
    const valid = s => typeof s === 'string' && s.trim() && !/[\r\n\0]/.test(s);
    ensure(Array.isArray(value) && value.length === 5 && Array.isArray(value[0]) &&
        value[0].length === 2 && ['user', 'profile'].includes(value[0][0]) && valid(value[0][1]) &&
        ['character', 'group'].includes(value[1]) && value.slice(2).every(valid) &&
        JSON.stringify(value) === key, 'BRANCH_SCOPE', '无法核实分支归属，请在支持的酒馆聊天中操作。');
    return value;
}

export function branchFile(point) {
    const source = JSON.parse(point.progress.raw).key;
    identify(source);
    ensure(point.progress.point === true, 'BRANCH_FILE', '请只选择一份命名存档。');
    return { format: 'amin-branch-point/1', source, progress: point.progress };
}

export function branchRoute(source, destination) {
    const a = identify(source), b = identify(destination);
    ensure(JSON.stringify(a.slice(0, 3)) === JSON.stringify(b.slice(0, 3)) && a[3] !== b[3],
        'BRANCH_SCOPE', '仅能将分支副本收纳到同一账号、同一角色或群组下的另一段聊天。');
    return a[3] + ' → ' + b[3];
}

export function collectPoint(previous, backup, digest, models) {
    ensure(backup.pins.length === 1 && backup.nodes.length === 1 &&
        backup.pins[0].version === backup.nodes[0].head && backup.changes.length <= 1 &&
        previous.key === backup.key, 'FILE', '文件不是本聊天的单份命名存档。');
    const pin = backup.pins[0];
    const title = pin.title.trim();
    ensure(title && !/[\r\n\0]/.test(title), 'FILE', '存档名称无效。');
    ensure(!previous.pins.some(p => p.title === title), 'PROGRESS_TITLE', '已有同名存档。请先核对原记录，没有覆盖或添加资料。');
    const tokens = [importKey(digest)];
    // Use a non-message path so the import never moves any live candidate.
    let graph;
    try { graph = restorePoint(previous, tokens, backup, pin.version, digest, models); }
    catch (err) {
        if (err.code !== 'UNCHANGED') throw err;
        graph = structuredClone(previous);
        Object.assign(graph.owners, backup.owners);
        graph.revision++;
    }
    const { node, head } = locate(graph, tokens, true);
    graph.pins.push({ id: uniqueId(), title, when: Date.now(), node, version: head,
        ...(pin.note ? { note: pin.note } : {}) });
    return graph;
}
