import { validateSheet } from './tree.js';
import { validatePending } from './pending.js';
import { applyTarget as applyEdit, privateCopies, targets } from './rules.js';
export { targets };
export { reminders, replacements } from './rules.js';

export const kinds = Object.freeze({ character: '角色', world: '世界资料' });

// The subject of a world-book excerpt never changes its source namespace.
export const subject = item => item.asPerson ? '人物资料（世界书）' : kinds[item.kind];

export function empty() {
    return { items: [] };
}

function shape(value, keys) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) &&
        [null, Object.prototype].includes(Object.getPrototypeOf(value)) &&
        Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

const label = value => typeof value === 'string' && !!value.trim() && !/[\r\n\0]/.test(value);
const content = value => label(value.title) && typeof value.text === 'string';

export function validate(value) {
    if (!shape(value, ['items']) || !Array.isArray(value.items)) throw Error('资料副本列表无法识别。');
    const ids = new Set(), sources = new Set();
    for (const [index, item] of value.items.entries()) {
        const name = '第 ' + (index + 1) + ' 份资料';
        const keys = ['id', 'kind', 'title', 'text', 'origin', 'baseline'];
        if (item && Object.hasOwn(item, 'sheet')) keys.push('sheet');
        if (item && Object.hasOwn(item, 'matching')) keys.push('matching');
        if (item && Object.hasOwn(item, 'asPerson')) keys.push('asPerson');
        if (item && Object.hasOwn(item, 'pending')) keys.push('pending');
        if (!shape(item, keys) ||
            typeof item.kind !== 'string' || !Object.hasOwn(kinds, item.kind)) throw Error(name + '格式无效。');
        if (!label(item.id) || ids.has(item.id)) throw Error(name + '编号无效或重复。');
        ids.add(item.id);
        if (!label(item.title)) throw Error('请为' + name + '填写单行名称。');
        if (typeof item.text !== 'string') throw Error(name + '正文无效。');
        if (keys.includes('sheet')) validateSheet(item);
        if (keys.includes('pending')) validatePending(item.pending);
        if (keys.includes('asPerson') && (item.asPerson !== true || item.kind !== 'world' || !item.origin))
            throw Error(name + '只有世界书摘录可标为人物资料。');
        if (keys.includes('matching') && (!item.origin || typeof item.matching !== 'string'))
            throw Error(name + '匹配原文无效。');
        if (item.origin === null && item.baseline === null) continue;
        if (!shape(item.origin, ['id', 'source']) || !label(item.origin.id) || !label(item.origin.source) ||
            !shape(item.baseline, ['title', 'text']) || !content(item.baseline)) {
            throw Error(name + '缺少完整的来源或导入原文。');
        }
        const key = item.kind + '/' + item.origin.id;
        if (sources.has(key)) throw Error(name + '的来源已经导入。');
        sources.add(key);
    }
    return true;
}

export function modified(item) {
    return !!item.baseline && (item.title !== item.baseline.title || item.text !== item.baseline.text);
}

export function applyTarget(value, edit, prefs) {
    validate(value);
    const next = applyEdit(value, edit, prefs);
    validate(next);
    return next;
}

export function summary({ items }) {
    if (!items.length) return '暂无资料副本';
    const count = items.filter(item => item.kind === 'character').length;
    const people = items.filter(item => item.asPerson).length;
    const drafts = items.filter(item => item.pending).length;
    const peek = items.slice(0, 2).map(item => {
        const text = [item.title || '未命名', item.text].filter(Boolean).join(' · ').replace(/\s+/g, ' ');
        return text.length > 32 ? text.slice(0, 32) + '…' : text;
    });
    return '角色 ' + count + ' · 世界资料 ' + (items.length - count) +
        (people ? '（含人物资料 ' + people + '）' : '') + (drafts ? ' · 待核对结果 ' + drafts : '') + '　' + peek.join(' / ') +
        (items.length > 2 ? ' 等' : '');
}

export function describe({ items }, includeOriginal = false) {
    return items.map(item => {
        const source = item.origin ? item.origin.source + (modified(item) ? ' · 副本已改动' : '') : '自建';
        const baseline = includeOriginal && item.baseline && modified(item)
            ? '\n导入时的原文 · ' + item.baseline.title + '\n' + item.baseline.text : '';
        const sheet = (item.sheet ? ' · 已分区' : '') + (item.pending ? ' · 有待核对结果' : '');
        const matching = includeOriginal && item.matching !== undefined ? '\n匹配原文\n' + item.matching : '';
        return '【' + subject(item) + '】' + (item.title || '未命名') + '（' + source + sheet + '）\n' +
            item.text + baseline + matching;
    }).join('\n\n') || '暂无资料副本';
}

// Sharing a current excerpt must never also share the import baseline,
// original file name, private source ID or an earlier version of the text.
export function references({ items }, prefs, purpose = 'tool') {
    // Called without preferences for the owner's own save comparison.
    // The per-copy veto survives sheet removal, rebuilding and story rollback.
    const privateIds = privateCopies(prefs);
    if (!privateIds) return [];
    const visible = items.filter(item => !privateIds.has(item.id));
    // A linkage reference must not be a route around the proposal controls.
    // Reuse the exact candidate projection, without instructions or actor names.
    if (purpose === 'analysis') return targets({ items:visible }, prefs)
        .map(({ id, title, value }) => ({ id, title, text:value }));
    if (purpose !== 'tool') return [];
    return visible.map(item => ({ id: item.id, title: subject(item) + ' · ' + item.title, text: item.text }));
}

// The editor always receives strings. The progress service can share long
// passages between the import baseline and all later saved versions.
export function mapText(value, map) {
    const tree = rows => rows.map(row => row.children ? { ...row, children: tree(row.children) } :
        { ...row, value: map(row.value) });
    const pending = result => Array.isArray(result) ? result.map(row => ({
        ...row, before: map(row.before), after: map(row.after), reason: map(row.reason),
    })) : { ...result, text: map(result.text) };
    return { ...value, items: value.items.map(item => ({
        ...item, text: map(item.text),
        ...(item.pending ? {pending:{...item.pending, result: pending(item.pending.result)}} : {}),
        ...(item.sheet ? { sheet: { ...item.sheet, tree: tree(item.sheet.tree), initial: tree(item.sheet.initial),
            log: item.sheet.log.map(line => map(line)) } } : {}),
        ...(Object.hasOwn(item, 'matching') ? { matching: map(item.matching) } : {}),
        baseline: item.baseline === null ? null : { ...item.baseline, text: map(item.baseline.text) },
    })) };
}

export function restoreNote(before, after) {
    const sources = value => value.items.filter(i => i.origin).map(i => [i.origin, i.baseline, i.matching]);
    return JSON.stringify(sources(before)) !== JSON.stringify(sources(after))
        ? '导入来源或原文也有变化，会随副本一同恢复。' : '';
}

// Project only the approved fields. Never retain a reference to a live host record.
export function sourcesOf(rows, kind) {
    if (!Array.isArray(rows)) throw Error('无法读取当前聊天的资料来源，请稍后重试。');
    const seen = new Set();
    return Array.from(rows, row => {
        if (!row || row.kind !== kind || !label(row.id) || !label(row.source) || !content(row)) {
            throw Error('来源信息不完整，已停止导入。');
        }
        if (seen.has(row.id)) throw Error('来源编号重复，无法区分不同资料。请先核对原件。');
        seen.add(row.id);
        const { id, source, title, text } = row;
        return { id, kind, source, title, text };
    });
}

export function copyOf(source, id) {
    const { kind, title, text } = source;
    return { id, kind, title, text, origin: { id: source.id, source: source.source }, baseline: { title, text } };
}
