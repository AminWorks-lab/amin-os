import { ensure, object, own } from '../../core/guard.js';

// Fixed chunks, never revision-to-revision deltas: a branch can share an
// exact prefix without having to resolve a chain of historical snapshots.
// Only known flat append-only collections opt in. The owning model continues
// to validate and replay the reconstructed data for every stored version.
export const archiveOwner = 'amin.dice';
const fields = ['rolls', 'links', 'actions'];
const width = 8;
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;

export function compactHistory(graph, item) {
    if (item.owner !== archiveOwner) return;
    const known = new Map();
    graph.historyBlocks?.forEach((block, i) => {
        if (block) known.set(block.field + JSON.stringify(block.rows), i);
    });
    function split(entry) {
        if (entry?.owner !== archiveOwner || entry.blocks || entry.packed !== undefined) return;
        const blocks = {};
        for (const field of fields) {
            const rows = entry.value[field];
            if (!Array.isArray(rows) || rows.length < width) continue;
            const refs = [];
            let start = 0;
            while (start + width <= rows.length) {
                const chunk = rows.slice(start, start + width);
                const key = field + JSON.stringify(chunk);
                if (!known.has(key)) {
                    const slot = (graph.historyBlocks ??= []).push({ owner: archiveOwner, field, rows: chunk }) - 1;
                    known.set(key, slot);
                }
                refs.push(known.get(key));
                start += width;
            }
            blocks[field] = refs;
            entry.value[field] = rows.slice(start);
        }
        if (Object.keys(blocks).length) entry.blocks = blocks;
    }
    // Existing format-1 graphs remain readable as-is. Compact old full
    // snapshots only on a private copy during a new write for this owner.
    graph.values.forEach(split);
    split(item);
}

export function historyValue(graph, item) {
    if (item.blocks === undefined) return item.value;
    const value = { ...item.value };
    for (const [field, refs] of Object.entries(item.blocks)) {
        const rows = [];
        for (const i of refs) rows.push(...graph.historyBlocks[i].rows);
        rows.push(...value[field]);
        value[field] = rows;
    }
    return value;
}

export function validateBlocks(graph, integrity) {
    const table = graph.historyBlocks ?? [];
    integrity(graph.historyBlocks === undefined || Array.isArray(graph.historyBlocks));
    const sizes = table.map(block => {
        integrity(object(block) && block.owner === archiveOwner && own(graph.owners, archiveOwner) &&
            fields.includes(block.field) && Array.isArray(block.rows) && block.rows.length === width &&
            block.rows.every(object));
        return bytes(block.rows);
    });
    // Preflight work before building a single expanded array. In particular
    // forged small files cannot reuse a large chunk millions of times.
    let expanded = 0;
    const used = new Set();
    for (const item of graph.values) {
        if (item?.blocks === undefined) continue;
        integrity(item.owner === archiveOwner && item.packed === undefined && object(item.value) &&
            object(item.blocks) && Object.keys(item.blocks).length > 0);
        for (const [field, refs] of Object.entries(item.blocks)) {
            integrity(fields.includes(field) && own(item.value, field) && Array.isArray(item.value[field]) &&
                item.value[field].length < width && Array.isArray(refs) && refs.length > 0 && refs.length <= table.length);
            const seen = new Set();
            for (const index of refs) {
                integrity(Number.isSafeInteger(index) && index >= 0 && index < table.length &&
                    table[index].field === field && !seen.has(index));
                seen.add(index);
                used.add(index);
                expanded += sizes[index];
                ensure(expanded <= 128 * 1024 * 1024, 'PROGRESS_LIMIT',
                    '固定历史展开后超过 128 MiB 安全限制。请在原记录中导出需要的单份存档。');
            }
        }
    }
    integrity(used.size === table.length);
}
