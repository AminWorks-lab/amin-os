import { ensure } from '../../core/guard.js';
import { sha256HexSync } from './digest.js';
import { comparison, destination, locate, parts, receipts } from './model.js';

const action = { undo: '撤销修改', load: '读取存档', recover: '恢复版本', restoreFile: '从备份恢复' };

function touched(graph, version) {
    const entry = graph.changes[version];
    const previous = parts(graph, entry.before);
    const owners = new Set([...Object.keys(previous), ...Object.keys(entry.refs)]
        .filter(id => previous[id] !== entry.refs[id]));
    // Restoring the same values can still change which events were settled.
    // Never treat such a restore as an empty edit or skip over it on undo.
    if (entry.source != null || entry.action === 'restoreFile') {
        const a = receipts(graph, entry.before), b = receipts(graph, version);
        for (const id of new Set([...a.keys(), ...b.keys()])) {
            const left = a.get(id), right = b.get(id);
            if (!left || !right || left.size !== right.size || [...left].some(mark => !right.has(mark))) owners.add(id);
        }
    } else for (const id of Object.keys(entry.claims ?? {})) owners.add(id);
    return [...owners];
}

function evidence(entry, message) {
    const result = [];
    for (const { at, length, digest } of entry.evidence ?? []) {
        const text = message.mes.slice(at, at + length);
        if (text && sha256HexSync(text) === digest) result.push(text);
    }
    return result;
}

// Bind badges to one exact path. Never look up a change by a floor number,
// a displayed candidate number or a matching quote alone. Descriptions and
// original quotes are only reconstructed when the user opens that floor.
export function turnIndex({ graph, models, name, ticket, chat, owners, validate, run }) {
    validate();
    const current = locate(graph, ticket.tokens);
    const path = [], floors = new Map(), labels = new Map();
    for (let node = current.node; node > 0; node = graph.nodes[node].parent) path.push(node);
    for (let i = 0; i <= ticket.end && path.length; i++) {
        const message = chat[i];
        if (!message || message.is_system) continue;
        const node = path.pop(), { head, base } = graph.nodes[node];
        if (base === head) continue;
        const edits = [], used = new Set();
        let hidden = false;
        for (let v = head; v !== base && v >= 0; v = graph.changes[v].before) {
            const entry = graph.changes[v];
            if (entry.action === 'erased') continue;
            const ids = touched(graph, v);
            const visible = ids.filter(id => owners.includes(id));
            // An earlier edit can belong only to a hidden participant. It
            // still falls inside a whole-floor rewind even if omitted here.
            if (visible.length !== ids.length) hidden = true;
            if (!visible.length) continue;
            for (const id of visible) used.add(id);
            edits.push({ version: v, visible, full: visible.length === ids.length });
        }
        if (!edits.length) continue;
        const latest = i === ticket.end && current.exact && current.node === node;
        let rewind = latest;
        if (rewind) {
            try { destination(graph, current, { type: 'rewind', version: base }); }
            catch (error) {
                if (error.code !== 'UNCHANGED') throw error;
                rewind = false;
            }
        }
        const names = [...used].map(name);
        const suffix = rewind && !message.is_user ? ' · 重生成沿用楼前进度' : '';
        labels.set(i, '本楼变更 · ' + edits.length + ' 次' + suffix);
        floors.set(i, { head, base, latest, edits, names, rewind: rewind && !hidden, hidden, changed: rewind });
    }
    const latest = floors.get(ticket.end);
    return {
        labels, verifySelection: ticket.assertActive,
        reminder() {
            validate();
            if (!latest?.changed || chat[ticket.end].is_user) return '';
            return '第 ' + (ticket.end + 1) + ' 楼已保存' + latest.names.join('、') +
                '。新回复沿用楼前进度。原候选的资料会保留，可从存档与历史找回。';
        },
        detail(floor) {
            validate();
            floor.assertActive();
            const index = floor.index, item = floors.get(index);
            if (!item) return;
            const { head, base, latest, edits, names, rewind } = item;
            const check = () => { validate(); floor.assertActive(); };
            const versions = edits.map(({ version, full, visible }) => {
                const entry = graph.changes[version];
                const title = !full ? '联合修改（仅列出已启用的应用）' :
                    entry.action === 'edit' ? name(entry.owner) + ' · 手动保存' :
                    entry.action === 'batch' ? entry.label : action[entry.action] ?? '修改';
                return { version, title, when: entry.when, before: entry.before, owners: visible.map(name),
                    quotes: full ? evidence(entry, chat[index]) : [],
                    compare() {
                        check();
                        const selected = Object.fromEntries(visible.map(id => [id, graph.owners[id]]));
                        const result = comparison(graph, entry.before, { ...graph, owners: selected }, version, models, name);
                        return { preview: result.preview, detail: result.detail.replaceAll('\n当前\n', '\n变更前\n')
                            .replaceAll('\n恢复后\n', '\n变更后\n') };
                    },
                };
            });
            return {
                versions, latest, names, head, base, rewind, hidden: item.hidden, historyOwner: edits[0].visible[0],
                canUndo: latest && edits[0].version === head && edits[0].full,
                async apply(type, caller) {
                    check();
                    ensure(latest && (type === 'undo' && edits[0].version === head && edits[0].full ||
                        type === 'rewind' && rewind), 'READ_ONLY', '这里只供核对。请到存档与历史另选恢复点。');
                    // Re-open a verified workspace. The complete multi-app diff,
                    // dirty checks and the durable CAS are shared with recovery.
                    return run({ type, head, version: base }, caller, () => floor.assertActive());
                },
                check,
            };
        },
    };
}
