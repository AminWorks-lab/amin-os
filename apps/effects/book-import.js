import { definition, requireValue, validatePreferences } from './library.js';

// A world entry keeps its identity across changes to its title, route or
// saved ability. Older definitions only have a human-readable source.
function imported(skills) {
    const ids = new Map(), legacy = new Map();
    for (const skill of skills) {
        if (skill.sourceId) ids.set(skill.sourceId, skill);
        else if (skill.source) {
            if (!legacy.has(skill.source)) legacy.set(skill.source, []);
            legacy.get(skill.source).push(skill);
        }
    }
    return row => {
        if (ids.has(row.id)) return ids.get(row.id);
        const labels = [row.source];
        if (row.source.startsWith('世界书 · ')) {
            const tail = row.source.slice('世界书 · '.length);
            labels.push('全局已启用 · ' + tail, '人设绑定 · ' + tail);
        }
        for (const label of labels) {
            const skill = legacy.get(label)?.find(item => row.uid || item.name === row.title);
            if (skill) return skill;
        }
    };
}

export function bookRows(prefs, rows) {
    const find = imported(prefs.skills);
    const seen = new Set(), repeated = new Set();
    for (const row of rows) {
        if (seen.has(row.id)) repeated.add(row.id);
        seen.add(row.id);
    }
    return rows.map((row, index) => {
        let block = row.problem;
        if (!block && (!row.id || repeated.has(row.id))) block = '来源编号无法区分';
        if (!block) {
            const match = find(row);
            if (match) block = match.deleted ? '已在回收站，可找回' : match.hidden ? '已入库 · 隐藏' : '已入库';
        }
        return { row, index, block };
    });
}

// Re-read just this book immediately before either kind of save. Changes
// outside the selection are fine, but never substitute a different entry.
export async function verifyBook(library, book, selected, guard) {
    guard();
    const fresh = await library.read(book.key);
    guard();
    requireValue(fresh.key === book.key && fresh.token === book.token && fresh.name === book.name,
        '世界书或绑定已变化。请重新读取本书，核对后再入库。');
    const current = new Map();
    for (const row of fresh.rows) {
        if (row.id) current.set(row.id, current.has(row.id) ? null : row);
    }
    for (const row of selected) {
        const next = current.get(row.id);
        requireValue(next && !row.problem && !next.problem && row.title === next.title &&
            row.uid === next.uid && row.source === next.source && row.enabled === next.enabled &&
            row.text === next.text && JSON.stringify(row.keys) === JSON.stringify(next.keys),
            '「' + row.title + '」已变化或不可用。请重新读取本书，核对后再入库。');
    }
}

export function appendSkills(prefs, selected, group, newId) {
    requireValue(selected.length && bookRows(prefs, selected).every(entry => !entry.block),
        '请选择可用且未入库的条目。');
    requireValue(prefs.skills.length + selected.length <= 500, '能力库最多 500 项（含回收站），请减少勾选。');
    const skills = selected.map(row => ({ ...definition(newId(), row), group }));
    const next = { ...prefs, skills: [...prefs.skills, ...skills] };
    validatePreferences(next);
    return next;
}
