import { ensure, failure, object, own, packageId, uniqueId } from '../../core/guard.js';
import { sha256HexSync } from './digest.js';
import { archiveOwner, compactHistory, historyValue, validateBlocks } from './history-blocks.js';

const cap = 12 * 1024 * 1024;
const size = text => new TextEncoder().encode(text).length;
const hash = text => typeof text === 'string' && /^[a-f0-9]{64}$/u.test(text);
const id = value => typeof value === 'string' && !!value.trim() && value.length <= 160;
const validNote = text => typeof text === 'string' && text.length <= 500 && !text.includes('\0');
const index = (ref, end, min = -1) => Number.isInteger(ref) && min <= ref && ref < end;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const retentionChoices = [0, 5, 10, 20, 50];

// These lightweight pointers are separate from pins and the revision graph.
// Dropping a pointer never retires an active branch or an undo dependency.
function capture(graph) {
    const limit = graph.retention ?? 10;
    if (limit) graph.autoPoints = [graph.changes.length - 1, ...(graph.autoPoints ?? [])].slice(0, limit);
}

export function setRetention(previous, limit) {
    ensure(retentionChoices.includes(limit), 'RETENTION', '检查点保留数量无效。');
    ensure((previous.retention ?? 10) !== limit, 'UNCHANGED', '自动记录设置未改变。');
    const graph = structuredClone(previous);
    graph.retention = limit;
    graph.autoPoints = (graph.autoPoints ?? []).slice(0, limit);
    graph.revision++;
    return graph;
}

function integrity(condition) {
    if (!condition) throw failure('PROGRESS_CORRUPT', '进度记录不完整或归属不符。原记录已保留，请先导出核对。');
}

// A receipt follows the data a user actually kept. Undo, recovery and a file
// restore follow their source rather than the chronological previous action.
export function receipts(graph, revision) {
    const result = new Map();
    while (revision >= 0) {
        const change = graph.changes[revision];
        for (const [owner, hashes] of Object.entries(change.claims ?? {})) {
            if (!result.has(owner)) result.set(owner, new Set());
            for (const digest of hashes) result.get(owner).add(digest);
        }
        if (change.action === 'restoreFile') break;
        revision = change.source ?? change.before;
    }
    return result;
}

function sameReceipts(a, from, b, to) {
    const first = receipts(a, from), second = receipts(b, to);
    if (first.size !== second.size) return false;
    for (const [owner, marks] of first) {
        const match = second.get(owner);
        if (!match || marks.size !== match.size || [...marks].some(key => !match.has(key))) return false;
    }
    return true;
}

// A node represents one selected message *on a particular parent version*.
// All siblings inherit that parent. Only manual writes create a version.
// The virtual root also supports a completely empty chat.
export function emptyGraph(key) {
    return {
        format: 1, key, revision: 0, owners: {},
        nodes: [{ parent: -1, base: -1, head: -1, hash: '' }],
        values: [], changes: [], pins: [],
    };
}

export function parts(graph, revision) {
    integrity(index(revision, graph.changes.length));
    return revision < 0 ? {} : graph.changes[revision].refs;
}

function unpack(graph, item, model) {
    if (item.packed === undefined) return historyValue(graph, item);
    integrity(item.packed === 1 && typeof model.mapText === 'function');
    let length = 0;
    return model.mapText(item.value, ref => {
        if (typeof ref === 'string') return ref;
        const part = graph.texts?.[ref];
        integrity(Number.isSafeInteger(ref) && part?.owner === item.owner &&
            typeof part.text === 'string' && (length += part.text.length) <= cap);
        return part.text;
    });
}

export function content(graph, revision, owner, model) {
    const ref = parts(graph, revision)[owner];
    if (ref === undefined) return model.empty();
    const item = graph.values[ref];
    integrity(item?.owner === owner);
    return structuredClone(unpack(graph, item, model));
}

function edgeKey(parent, base, token) {
    return parent + '/' + base + '/' + token;
}

export function locate(graph, tokens, materialize = false) {
    const edges = new Map();
    for (let i = 1; i < graph.nodes.length; i++) {
        const node = graph.nodes[i];
        edges.set(edgeKey(node.parent, node.base, node.hash), i);
    }
    let cursor = 0, matched = 0;
    for (const token of tokens) {
        integrity(hash(token));
        const base = graph.nodes[cursor].head;
        let next = edges.get(edgeKey(cursor, base, token));
        if (next === undefined) {
            if (!materialize) break;
            next = graph.nodes.length;
            graph.nodes.push({ parent: cursor, base, head: base, hash: token });
        }
        cursor = next;
        matched++;
    }
    const { head, base } = graph.nodes[cursor], exact = matched === tokens.length;
    return { node: cursor, matched, head, exact, own: exact && head !== base };
}

function validateGraph(graph, key, models) {
    integrity(object(graph) && graph.format === 1 && graph.key === key &&
        Number.isSafeInteger(graph.revision) && graph.revision >= 0 && object(graph.owners) &&
        [graph.nodes, graph.changes, graph.values, graph.pins].every(Array.isArray) && graph.nodes.length > 0);
    integrity(graph.retention === undefined || retentionChoices.includes(graph.retention));
    if (graph.autoPoints !== undefined) integrity(Array.isArray(graph.autoPoints) &&
        graph.autoPoints.length <= (graph.retention ?? 10) && graph.autoPoints.every((v, i, all) =>
            index(v, graph.changes.length, 0) && (!i || v < all[i - 1]) &&
            ['edit', 'batch'].includes(graph.changes[v]?.action)));
    for (const [owner, schema] of Object.entries(graph.owners)) {
        integrity(packageId(owner) && Number.isSafeInteger(schema) && schema > 0);
        const model = models.get(owner);
        ensure(model && model.schema === schema, 'PROGRESS_SCHEMA', '有应用的资料版本不兼容。请保留原记录并导出。');
    }
    const keys = new Set(), edges = new Set(), heads = [];
    for (const [i, node] of graph.nodes.entries()) {
        integrity(object(node) && index(node.base, graph.changes.length) && index(node.head, graph.changes.length));
        if (!i) integrity(node.parent === -1 && node.base === -1 && node.hash === '');
        else {
            integrity(index(node.parent, i, 0) && hash(node.hash));
            const parent = graph.nodes[node.parent];
            integrity(node.base === parent.base || graph.changes[node.base]?.node === node.parent);
            const edge = edgeKey(node.parent, node.base, node.hash);
            integrity(!edges.has(edge));
            edges.add(edge);
        }
        heads.push(node.base);
    }
    if (graph.texts !== undefined) {
        integrity(Array.isArray(graph.texts));
        for (const part of graph.texts) {
            if (part === null) continue;
            integrity(object(part) && packageId(part.owner) && own(graph.owners, part.owner) && typeof part.text === 'string');
        }
    }
    validateBlocks(graph, integrity);
    for (const item of graph.values) {
        if (item === null) continue; // Content explicitly erased after uninstall.
        integrity(object(item) && packageId(item.owner) && own(graph.owners, item.owner));
        const model = models.get(item.owner);
        integrity(model.validate(unpack(graph, item, model)) === true);
    }
    for (const [i, change] of graph.changes.entries()) {
        integrity(object(change) && id(change.id) && !keys.has(change.id) && Number.isSafeInteger(change.when) &&
            index(change.node, graph.nodes.length, 0) && index(change.before, i) &&
            change.before === heads[change.node] && object(change.refs));
        keys.add(change.id);
        for (const [owner, ref] of Object.entries(change.refs)) {
            integrity(packageId(owner) && own(graph.owners, owner) && index(ref, graph.values.length, 0) &&
                graph.values[ref]?.owner === owner);
        }
        const prior = parts(graph, change.before);
        if (change.evidence !== undefined) {
            integrity(change.action === 'batch' && Array.isArray(change.evidence) && change.evidence.length <= 40 &&
                change.evidence.every(row => object(row) && Number.isSafeInteger(row.at) && row.at >= 0 &&
                    Number.isSafeInteger(row.length) && row.length > 0 && row.length <= 1600 && hash(row.digest)));
        }
        if (change.claims !== undefined) {
            integrity(['batch', 'restoreFile'].includes(change.action) && object(change.claims));
            for (const [owner, claims] of Object.entries(change.claims)) {
                integrity(own(change.refs, owner) && Array.isArray(claims) && claims.every(hash) &&
                    new Set(claims).size === claims.length && (change.action !== 'batch' || own(change.refs, owner) &&
                        Array.isArray(change.owners) && change.owners.includes(owner)));
            }
        }
        if (change.action === 'batch') {
            integrity(id(change.label) && Array.isArray(change.owners) && change.owners.length > 0 &&
                new Set(change.owners).size === change.owners.length);
            const expected = { ...prior };
            for (const owner of change.owners) {
                integrity(packageId(owner) && own(change.refs, owner) && prior[owner] !== change.refs[owner]);
                expected[owner] = change.refs[owner];
            }
            integrity(same(expected, change.refs));
        } else if (change.action === 'edit') {
            integrity(packageId(change.owner) && own(graph.owners, change.owner));
            const expected = { ...prior };
            integrity(own(change.refs, change.owner));
            expected[change.owner] = change.refs[change.owner];
            integrity(same(expected, change.refs));
        } else if (change.action === 'restoreFile') {
            integrity(hash(change.digest) && Number.isSafeInteger(change.fileVersion) && change.fileVersion >= -1);
        } else {
            integrity(['load', 'undo', 'recover', 'erased'].includes(change.action));
            if (change.action === 'erased') integrity(same(prior, change.refs));
            else {
                integrity(index(change.source, i) && same(change.refs, parts(graph, change.source)));
                if (change.action === 'undo') {
                    const target = graph.changes[change.before];
                    integrity(target?.node === change.node && change.source === target.before);
                }
            }
        }
        if (!['load', 'undo', 'recover'].includes(change.action)) integrity(change.source === undefined);
        heads[change.node] = i;
    }
    for (const [i, node] of graph.nodes.entries()) integrity(heads[i] === node.head);
    const titles = new Set();
    for (const pin of graph.pins) {
        integrity(object(pin) && id(pin.id) && !keys.has(pin.id) && id(pin.title) && pin.title.length <= 60 &&
            (pin.note === undefined || validNote(pin.note)) &&
            !titles.has(pin.title) && index(pin.node, graph.nodes.length, 0) &&
            index(pin.version, graph.changes.length) && Number.isSafeInteger(pin.when) &&
            (pin.version === graph.nodes[pin.node].base || graph.changes[pin.version]?.node === pin.node));
        titles.add(pin.title);
        keys.add(pin.id);
    }
}

// The small receipt lives with the chat settings. Its payload is a separate
// entry in the *same* IndexedDB transaction. Ordinary apps never parse it.
function receipt(graph, raw) {
    const owners = {};
    for (const [name, schema] of Object.entries(graph.owners)) owners[name] = { schema, bytes: 0 };
    for (const item of graph.values) if (item) {
        owners[item.owner].bytes += size(JSON.stringify(item.value));
        if (item.blocks) owners[item.owner].bytes += size(JSON.stringify(item.blocks));
    }
    for (const block of graph.historyBlocks ?? []) owners[block.owner].bytes += size(JSON.stringify(block.rows));
    for (const part of graph.texts ?? []) if (part) owners[part.owner].bytes += size(JSON.stringify(part.text));
    return { format: 1, revision: graph.revision, digest: sha256HexSync(raw), bytes: size(raw),
        pins: graph.pins.length, owners };
}

export function decode(key, meta, raw, models) {
    if (meta === undefined && raw === undefined) return emptyGraph(key);
    integrity(object(meta) && meta.format === 1 && typeof raw === 'string' && size(raw) <= cap);
    let graph;
    try { graph = JSON.parse(raw); } catch { integrity(false); }
    integrity(object(graph) && graph.key === key);
    validateGraph(graph, key, models);
    integrity(same(meta, receipt(graph, raw)));
    return graph;
}

export function encode(graph, key, models) {
    validateGraph(graph, key, models);
    const raw = JSON.stringify(graph);
    ensure(size(raw) <= cap, 'PROGRESS_LIMIT', '本聊天的进度已超过 12 MiB。原版本仍在，请先导出并精简资料。');
    return { raw, meta: receipt(graph, raw) };
}

function valueRef(graph, owner, value, model) {
    // Only the owning app designates text fields. Never share a text record
    // across owners, so explicit erasure remains complete and independent.
    const known = new Map();
    graph.texts?.forEach((part, i) => { if (part?.owner === owner) known.set(part.text, i); });
    let packed = false, length = 0;
    const stored = model.mapText ? model.mapText(value, text => {
        if (text.length < 256) return text;
        ensure((length += text.length) <= cap, 'PROGRESS_LIMIT', '单份资料过大，原版本仍在，请精简长文本。');
        packed = true;
        if (known.has(text)) return known.get(text);
        const slot = (graph.texts ??= []).push({ owner, text }) - 1;
        known.set(text, slot);
        return slot;
    }) : value;
    const item = { owner, value: structuredClone(stored) };
    if (packed) item.packed = 1;
    compactHistory(graph, item);
    const serial = JSON.stringify(item.value);
    const ref = graph.values.findIndex(row => row?.owner === owner && !!row.packed === packed &&
        JSON.stringify(row.value) === serial && same(row.blocks, item.blocks));
    if (ref !== -1) return ref;
    return graph.values.push(item) - 1;
}

export function findPin(graph, pinId) {
    const pin = graph.pins.find(p => p.id === pinId);
    ensure(pin, 'PROGRESS_PIN', '这份存档已变化，请重新查看。');
    return pin;
}

// The caller shows the complete, validated destination before invoking apply.
// A restore appends a version whose 'before' remains a durable undo point.
export function destination(graph, position, command) {
    const changed = target => {
        const before = parts(graph, position.head), after = parts(graph, target);
        ensure(Object.keys(before).length !== Object.keys(after).length ||
            Object.keys(before).some(id => before[id] !== after[id]) || !sameReceipts(graph, position.head, graph, target),
            'UNCHANGED', '所选版本与当前资料一致，已保留后续进度。');
        return target;
    };
    if (command.type === 'undo') {
        ensure(position.own, 'PROGRESS_UNDO', '当前候选还没有可以撤销的修改。');
        return graph.changes[position.head].before;
    }
    if (command.type === 'rewind') {
        const base = graph.nodes[position.node]?.base;
        ensure(position.own && position.exact && base === command.version, 'PROGRESS_UNDO',
            '楼层或修改前版本已变化，不能直接撤销整楼。');
        return changed(base);
    }
    if (command.type === 'load') return changed(findPin(graph, command.pin).version);
    ensure(command.type === 'recover' && index(command.version, graph.changes.length, 0),
        'PROGRESS_ACTION', '所选的历史版本不存在。');
    return changed(command.version);
}

export function apply(previous, tokens, owner, models, command) {
    const model = models.get(owner);
    ensure(model && packageId(owner), 'PROGRESS_OWNER', '当前应用不支持进度保存。');
    const graph = structuredClone(previous);
    const current = locate(graph, tokens, command.type !== 'annotate');
    ensure(current.head === command.head, 'CONFLICT', '进度版本已变化，请重新核对。');
    const { head, node } = current;
    if (command.type === 'pin' || command.type === 'annotate') {
        ensure(validNote(command.note === undefined && command.type === 'pin' ? '' : command.note),
            'PROGRESS_NOTE', '请将存档备注控制在 500 字以内，不能含空字符。');
    }
    if (command.type === 'annotate') {
        const pin = findPin(graph, command.pin);
        ensure((pin.note ?? '') !== command.note, 'UNCHANGED', '备注没有变化。');
        if (command.note) pin.note = command.note;
        else delete pin.note;
        graph.revision++;
        return graph;
    }
    const id = uniqueId(), when = Date.now();
    graph.owners[owner] = model.schema;
    if (command.type === 'pin') {
        const title = command.title?.trim();
        ensure(title && title.length <= 60 && !/[\r\n\0]/.test(title), 'PROGRESS_TITLE', '请填写 1 至 60 字的单行存档名。');
        ensure(!graph.pins.some(p => p.title === title), 'PROGRESS_TITLE', '已有同名存档，请换个名字。');
        graph.pins.push({ id, when, title, node, version: head, ...(command.note ? { note: command.note } : {}) });
    } else if (command.type === 'unpin') {
        const pin = findPin(graph, command.pin);
        graph.pins.splice(graph.pins.indexOf(pin), 1);
    } else {
        // A full turn rollback is an explicit recovery of this node's base.
        // Store it like all other recoveries so it can itself be undone.
        const change = { id, when, node, before: head, action: command.type === 'rewind' ? 'recover' : command.type };
        if (command.type === 'edit') {
            ensure(model.validate(command.value) === true, 'PROGRESS_VALUE', '本次内容需要核对。');
            change.owner = owner;
            change.refs = { ...parts(graph, head), [owner]: valueRef(graph, owner, command.value, model) };
        } else {
            change.source = destination(graph, current, command);
            change.refs = { ...parts(graph, change.source) };
        }
        graph.nodes[node].head = graph.changes.push(change) - 1;
        if (command.type === 'edit') capture(graph);
    }
    graph.revision++;
    return graph;
}

export function applyBatch(previous, tokens, models, { head, values, label, claims = {}, evidence = [] }) {
    ensure(object(values) && Object.keys(values).length && id(label) && !/[\r\n\0]/u.test(label),
        'INVALID_BATCH', '联合操作缺少标题或内容。');
    const graph = structuredClone(previous);
    const current = locate(graph, tokens, true);
    ensure(current.head === head, 'CONFLICT', '进度已经变化，请重新核对。');
    const refs = { ...parts(graph, head) }, owners = [], known = receipts(graph, head);
    for (const [owner, value] of Object.entries(values)) {
        const model = models.get(owner);
        ensure(model && packageId(owner) && model.validate(value) === true, 'PROGRESS_VALUE', '有应用的内容不完整。');
        graph.owners[owner] = model.schema;
        const next = valueRef(graph, owner, value, model);
        if (next === refs[owner]) continue;
        refs[owner] = next;
        owners.push(owner);
    }
    ensure(owners.length, 'UNCHANGED', '本次操作没有改动。');
    for (const [owner, rows] of Object.entries(claims)) {
        ensure(owners.includes(owner) && Array.isArray(rows) && rows.length && rows.every(hash) &&
            new Set(rows).size === rows.length && rows.every(d => !known.get(owner)?.has(d)),
            'REPLAY', '这条候选的同一变化已处理过，请核对历史记录。');
    }
    const change = { id: uniqueId(), when: Date.now(), node: current.node, before: head, action: 'batch',
        owners, label, refs, claims: structuredClone(claims) };
    if (evidence.length) change.evidence = structuredClone(evidence);
    graph.nodes[current.node].head = graph.changes.push(change) - 1;
    capture(graph);
    graph.revision++;
    return graph;
}

export function erase(previous, owner) {
    ensure(own(previous.owners, owner), 'PROGRESS_OWNER', '找不到需要清除的进度资料。');
    const graph = structuredClone(previous);
    delete graph.owners[owner];
    if (!Object.keys(graph.owners).length) return null;
    if (owner === archiveOwner) delete graph.historyBlocks;
    for (let i = 0; i < graph.values.length; i++) {
        if (graph.values[i]?.owner === owner) graph.values[i] = null;
    }
    graph.texts?.forEach((part, i) => { if (part?.owner === owner) graph.texts[i] = null; });
    for (const change of graph.changes) {
        delete change.refs[owner];
        if (change.claims) delete change.claims[owner];
        if (change.action === 'batch' && change.owners.includes(owner)) {
            delete change.evidence;
            change.owners = change.owners.filter(id => id !== owner);
            // The optional label can contain user text from the erased app.
            if (change.owners.length) change.label = '联合保存';
            else {
                change.action = 'erased';
                delete change.owners;
                delete change.label;
                delete change.claims;
            }
        }
        if (change.action === 'edit' && change.owner === owner) {
            change.action = 'erased';
            delete change.owner;
        }
    }
    graph.revision++;
    if (graph.autoPoints) graph.autoPoints = graph.autoPoints.filter(v => graph.changes[v].action !== 'erased');
    return graph;
}

// Import a single point, never the other file's branch pointers, app grants
// or local revision numbers. All participant refs change in one undoable edit.
export function restorePoint(previous, tokens, backup, version, digest, models, { statusOnly = false } = {}) {
    integrity(previous.key === backup.key && hash(digest));
    const status = 'amin.status';
    if (statusOnly) ensure(own(parts(backup, version), status), 'NO_STATUS', '该版本没有已保存的状态栏，不会清空当前状态。');
    else ensure(Object.keys(previous.owners).every(id => previous.owners[id] === backup.owners[id]),
        'INCOMPLETE', '文件缺少本聊天已有的进度应用，无法完整恢复。已有资料保持不变。');
    const graph = structuredClone(previous);
    const { node, head } = locate(graph, tokens, true);
    const before = parts(graph, head);
    const refs = statusOnly ? { ...before } : {};
    for (const [owner, ref] of Object.entries(parts(backup, version))) {
        if (statusOnly && owner !== status) continue;
        const model = models.get(owner);
        refs[owner] = valueRef(graph, owner, unpack(backup, backup.values[ref], model), model);
    }
    const incoming = receipts(backup, version);
    if (statusOnly) {
        graph.owners[status] = backup.owners[status];
        for (const id of incoming.keys()) if (id !== status) incoming.delete(id);
        for (const [id, hashes] of receipts(graph, head)) if (id !== status) incoming.set(id, hashes);
    } else Object.assign(graph.owners, backup.owners);
    const claims = Object.fromEntries([...incoming].filter(([id]) => own(refs, id))
        .map(([id, values]) => [id, [...values]]));
    graph.nodes[node].head = graph.changes.push({
        id: uniqueId(), action: 'restoreFile', when: Date.now(), node, before: head, refs, digest, fileVersion: version,
        ...(Object.keys(claims).length ? { claims } : {}),
    }) - 1;
    ensure(Object.keys(refs).length !== Object.keys(before).length ||
        Object.keys(refs).some(id => refs[id] !== before[id]) || !sameReceipts(graph, head, graph, graph.nodes[node].head),
        'UNCHANGED', '这一版本与当前资料相同，无需恢复。');
    graph.revision++;
    return graph;
}

function differences(codec, before, after) {
    if (!codec.references) return [];
    const compact = text => {
        const excerpt = text.slice(0, 60).replace(/\s+/gu, ' ').trim();
        return text.length > 60 ? excerpt + '…' : excerpt || '（空白）';
    };
    const prior = new Map(codec.references(before).map(row => [row.id, row]));
    const result = [];
    for (const row of codec.references(after)) {
        const old = prior.get(row.id);
        prior.delete(row.id);
        if (!old) result.push('新增 ' + compact(row.title) + '　' + compact(row.text));
        else if (row.title !== old.title) result.push(compact(old.title) + '　' + compact(old.text) +
            ' → ' + compact(row.title) + '　' + compact(row.text));
        else if (row.text !== old.text) {
            const a = compact(old.text), b = compact(row.text);
            result.push(compact(row.title) + '　' + (a === b ? '文字有改动，展开核对' : a + ' → ' + b));
        }
    }
    for (const row of prior.values()) result.push('移除 ' + compact(row.title) + '　' + compact(row.text));
    return result;
}

export function comparison(before, from, after, to, models, name) {
    const lines = [], highlights = [];
    if (!sameReceipts(before, from, after, to)) {
        const text = '本版本的联动处理记录也将随资料一起更新。';
        lines.push(text);
        highlights.push(text);
    }
    for (const id of Object.keys(after.owners)) {
        const codec = models.get(id);
        const a = content(before, from, id, codec), b = content(after, to, id, codec);
        if (same(a, b)) {
            lines.push(name(id) + ' · 保持不变');
            highlights.push(name(id) + ' · 保持不变');
        }
        else {
            const detail = codec.restoreNote?.(a, b);
            const changes = differences(codec, a, b);
            const visible = changes.slice(0, 8);
            if (changes.length > 8) visible.push('还有 ' + (changes.length - 8) + ' 项，展开核对完整内容。');
            if (detail) visible.push(detail);
            if (!visible.length) visible.push('内容结构或顺序有变化，展开核对。');
            highlights.push([name(id), ...visible].join('\n'));
            lines.push(name(id) + (detail ? '\n' + detail : '') +
                '\n当前\n' + codec.describe(a, !!detail) + '\n\n恢复后\n' + codec.describe(b, !!detail));
        }
    }
    return { preview: highlights.join('\n\n'), detail: lines.join('\n\n──────────\n\n') };
}
