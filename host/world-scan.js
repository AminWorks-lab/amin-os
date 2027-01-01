import { checkLive, ensure, uniqueId } from '../core/guard.js';
import { sha256HexSync } from '../services/progress/digest.js';

const valid = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !/[\x00-\x1f]/u.test(value);
const invalid = ok => ensure(ok, 'SCAN_RULE', '请选择带条目开关的文件世界书组合，最多 1,000 条、64 本。');
const changed = ok => ensure(ok, 'SCAN_STALE', '书名、原条目或授权有变化，请刷新后重新核对。');
const key = (name, uid) => JSON.stringify([name, String(uid)]);
const groups = ['globalLore', 'characterLore', 'chatLore', 'personaLore'];

// TT constructs fresh scan rows by adding "world" to each cached entry.
// Include the activation settings as well as the text in the comparison.
// The grant keeps only a digest and switch, never a second copy of the text.
function signature(row) {
    if (!row || row.uid == null || typeof row.content !== 'string' ||
        (row.disable != null && typeof row.disable !== 'boolean') ||
        row.disabled === true || row.enabled === false) return null;
    const { world, ...fields } = row;
    const raw = JSON.stringify(fields, (_, value) =>
        value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
    if (raw.length > 200000) return null;
    return sha256HexSync(raw);
}

export function createScanControl({ scope, supported, check, read, confirm, signal, store }) {
    function current() {
        check();
        const data = store?.read();
        if (!data) return null;
        const { name, rows, at } = data;
        const enabled = rows.filter(r => r.enabled).length;
        return { name, at, count: rows.length, books: new Set(rows.map(r => r.world)).size,
            switches: rows.map(({ world, uid, enabled }) => ({ world, uid, enabled })),
            enabled, disabled: rows.length - enabled };
    }
    async function set(label, input, view) {
        const live = () => {
            checkLive(view);
            check();
            ensure(store && supported(), 'SCAN_OFF', '宿主未提供生成时的世界书扫描接口。');
        };
        live();
        const previous = store.read()?.id, name = label?.trim?.();
        invalid(valid(name) && Array.isArray(input) && input.length <= 10128);
        const rules = structuredClone(input).filter(rule => rule?.uid !== null);
        invalid(rules.length && rules.length <= 1000);
        const grouped = new Map();
        for (const rule of rules) {
            invalid(valid(rule?.uid) && typeof rule.enabled === 'boolean' && typeof rule.key === 'string');
            if (!grouped.has(rule.key)) grouped.set(rule.key, new Map());
            const entries = grouped.get(rule.key);
            invalid(grouped.size <= 64 && !entries.has(rule.uid));
            entries.set(rule.uid, rule);
        }
        async function inspect() {
            const rows = [], lines = [];
            let size = 0;
            for (const [id, entries] of grouped) {
                live();
                const book = await read(id, entries);
                live();
                changed(!book.embedded && id === JSON.stringify(['file', book.name]));
                const index = new Map(book.rows.map(entry => [entry.uid, entry]));
                for (const [uid, rule] of entries) {
                    const row = index.get(uid);
                    changed(row && (!rule.id || rule.id === book.id) && row.source &&
                        String(row.source.uid) === uid && row.source.world == null);
                    size += JSON.stringify(row.source).length;
                    ensure(size <= 2000000, 'SCAN_SIZE', '所选原条目过大，请减少条目后分组使用。');
                    const stamp = signature(row.source);
                    changed(stamp);
                    lines.push(book.name + ' · #' + uid + ' ' + row.title + '　' +
                        (row.enabled ? '开' : '关') + ' → ' + (rule.enabled ? '开' : '关'));
                    rows.push({ world: book.name, uid, stamp, enabled: rule.enabled });
                }
            }
            return { rows, lines };
        }
        const plan = await inspect();
        const approved = await confirm({
            title: previous ? '替换本聊天的世界书生成快照？' : '本聊天生成时使用这组开关？',
            description: scope.label + ' · ' + name + ' · ' + plan.rows.length + ' 条。仅处理酒馆在正常生成时已加载、内容仍匹配的条目。' +
                '开启后条目有机会进入模型请求，仍按酒馆规则触发。不会加载其他书、改变全局选择或修改原件。撤销前持续有效。',
            preview: plan.lines.join('\n'), accept: previous ? '替换快照' : '仅本聊天启用',
            signal: view ? AbortSignal.any([view, signal]) : signal,
        });
        live();
        if (approved !== true) return false;
        changed(JSON.stringify(plan.rows) === JSON.stringify((await inspect()).rows));
        await store.save({ id: uniqueId(), at: new Date().toISOString(), name, rows: plan.rows }, previous, live);
        return true;
    }
    return Object.freeze({
        get supported() { return !!store && supported(); },
        current, set, async revoke() { check(); await store?.revoke(); },
    });
}

// The event passes arrays used by this scan only. Replace matching array
// slots with shallow copies. Never change a source row or a nested value.
export function projectWorldScan(event, rules) {
    const seen = new Map(), targets = new Map();
    for (const row of rules) {
        const id = key(row.world, row.uid);
        if (targets.has(id)) return { changed: 0, skipped: rules.length };
        targets.set(id, row);
    }
    for (const group of groups) {
        const array = event?.[group];
        if (!Array.isArray(array)) return { changed: 0, skipped: rules.length };
        for (let index = 0; index < array.length; index++) {
            const row = array[index];
            if (typeof row?.world !== 'string' || row.uid == null) continue;
            const id = key(row.world, row.uid);
            if (targets.has(id)) seen.set(id, seen.has(id) ? null : { array, index, row });
        }
    }
    const edits = [];
    let skipped = 0, size = 0;
    for (const [id, rule] of targets) {
        const slot = seen.get(id);
        if (!slot) { skipped++; continue; }
        const { array, index, row } = slot;
        size += JSON.stringify(row).length;
        if (size > 2400000 || !Object.getOwnPropertyDescriptor(array, index)?.writable ||
            signature(row) !== rule.stamp) { skipped++; continue; }
        if (!!row.disable === rule.enabled) edits.push({ array, index, value: { ...row, disable: !rule.enabled } });
    }
    for (const { array, index, value } of edits) array[index] = value;
    return { changed: edits.length, skipped };
}
