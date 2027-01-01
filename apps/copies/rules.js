import { entries, changes, printTree, singleLine, isId, fieldValid, sync } from './tree.js';

export const methods = { story: '随剧情', panel: '打开面板', ability: '使用能力', natural: '自然显现', custom: '自定义' };
export const awareness = { story: '随剧情', yes: '当事人察觉', no: '当事人未察觉' };
export const contrasts = { none: '不附变化', inline: '行内标出变化', end: '末尾列出变化' };
export const roles = { character: '人物面板', world: '世界面板' };

export function privateCopies(prefs) {
    if (prefs == null || !Object.hasOwn(prefs, 'privateCopies')) return new Set();
    const blocked = prefs.privateCopies;
    return Array.isArray(blocked) && blocked.every(isId) ? new Set(blocked) : null;
}

export function defaults(item) {
    return {
        id: item.id, sheet: item.sheet?.id ?? null, role: item.asPerson ? 'character' : item.kind,
        enabled: false, propose: false, natural: false, send: false, fallback: false,
        editors: [], locked: [], method: 'story', detail: '', aware: 'story', diff: 'none',
    };
}

export function sections(item) {
    return item.sheet ? entries(item.sheet.tree).filter(r => r.section === r.node && r.node.type !== 'raw') : [];
}

const actorValid = value => isId(value) && value === value.trim() && value.length <= 100;
const distinct = list => new Set(list).size === list.length;
const same = (a, b) => a.id === b.id && a.sheet === b.sheet;
export function checkRule(rule, item) {
    const defs = defaults(item);
    if (!same(rule, defs) || !Object.hasOwn(roles, rule.role) || !Object.hasOwn(methods, rule.method) ||
        !Object.hasOwn(awareness, rule.aware) || !Object.hasOwn(contrasts, rule.diff) ||
        !['role','method','aware','diff','detail'].every(key => singleLine(rule[key])) ||
        !['propose','enabled','send','natural','fallback'].every(key => typeof rule[key] === 'boolean') ||
        !Array.isArray(rule.locked) || !rule.locked.every(isId) || !Array.isArray(rule.editors) ||
        !distinct(rule.editors.map(a => a.name)) || (rule.method === 'custom' && !rule.detail.trim()))
        throw Error('请核对面板规则、重复姓名及自定义方式。');
    const top = new Map(sections(item).map(r => [r.node.id, r.node.name]));
    for (const actor of rule.editors) {
        if (!actorValid(actor.name) || !Array.isArray(actor.sections) || !actor.sections.length ||
            actor.sections.some(section => !isId(section.id) || top.get(section.id) !== section.name))
            throw Error('请为每位改写者指定现有分区。分区删除或改名后需重新授权。');
    }
    return rule;
}

export function ruleFor(item, prefs, strict = false) {
    const base = defaults(item);
    try {
        const found = prefs?.panels?.filter(rule => same(rule, base)) ?? [];
        if (found.length > 1) throw Error('面板规则重复，请重新设置。');
        if (found.length) return structuredClone(checkRule(found[0], item));
    } catch (error) {
        if (strict) throw error;
    }
    return base;
}

export function withRule(prefs, rule, item) {
    checkRule(rule, item);
    // A replacement sheet must not leave behind a second grant that could
    // silently reactivate when the user restores an older candidate.
    return { ...prefs, panels: [...(prefs?.panels ?? []).filter(row => row.id !== item.id), structuredClone(rule)] };
}

const normalized = name => name.normalize('NFKC').trim();
export function transfer(from, to, prefs) {
    if (from.id === to.id || !from.sheet || !to.sheet) throw Error('请选择另一份已分区资料。');
    const rule = ruleFor(from, prefs, true), target = ruleFor(to, prefs, true);
    const a = sections(from), b = sections(to), matches = [];
    const mapSection = s => {
        const match = r => normalized(r.node.name) === normalized(s.name);
        const mapped = b.filter(match);
        if (a.filter(match).length !== 1 || mapped.length !== 1 ||
            mapped[0].node.type !== a.find(x => x.node.id === s.id)?.node.type)
            throw Error('分区“' + s.name + '”缺少匹配或重名，未复制权限。');
        const section = mapped[0].node;
        matches.push(s.name + ' → ' + section.name);
        return { id: section.id, name: section.name };
    };
    if (!rule.editors.length) throw Error('来源没有可复制的改写者。');
    target.editors = rule.editors.map(actor => ({ name: actor.name, sections: actor.sections.map(mapSection) }));
    // Preserve all target locks. A restricted source section may not turn
    // into an unrestricted section by copying it to a different tree.
    for (const {node, section} of entries(from.sheet.tree)) {
        if (!rule.locked.includes(node.id)) continue;
        const affected = section ? [section] : a.map(r => r.node);
        for (const s of affected) {
            if (!rule.editors.some(actor => actor.sections.some(grant => grant.id === s.id))) continue;
            const id = mapSection(s).id;
            if (!target.locked.includes(id)) target.locked.push(id);
        }
    }
    for (const key of ['method','detail','aware']) target[key] = rule[key];
    return { rule: checkRule(target, to), matches: [...new Set(matches)] };
}

export function how(rule) {
    const description = ['ability','custom'].includes(rule.method) && rule.detail.trim() ? ' · ' + rule.detail.trim() : '';
    return methods[rule.method] + description + '，察觉情况 · ' + awareness[rule.aware];
}
export function narrative(item, row, before, after, actor, rule) {
    return '【面板改写】' + (actor.trim() || '用户手动') + '（' + how(rule) + '）改写了“' +
        item.title + '”的“' + row.title + '”，从“' + before + '”变为“' + after + '”。';
}

export const unlocked = (row, rule) => row.node.type === 'field' && !row.path.some(n => rule.locked.includes(n.id));
const entitled = (row, rule) => rule.enabled ? rule.editors.filter(a =>
    a.sections.some(s => s.id === row.section.id && s.name === row.section.name)).map(a => a.name) : [];
const targetId = (item, node) => JSON.stringify([item.id, item.sheet.id, node.id]);

function* candidates(value, prefs) {
    for (const item of value.items) {
        if (!item.sheet) continue;
        const rule = ruleFor(item, prefs);
        if (!rule.propose) continue;
        for (const row of entries(item.sheet.tree)) {
            if (!unlocked(row, rule)) continue;
            const actors = entitled(row, rule);
            if (!actors.length && !rule.natural) continue;
            yield { item, row, rule, actors, id: targetId(item, row.node) };
        }
    }
}

export function targets(value, prefs) {
    return Array.from(candidates(value, prefs), ({item, row, rule, actors, id}) => ({
        id, title: roles[rule.role] + ' · ' + item.title + ' › ' + row.title, kind: 'text', value: row.node.value,
        hint: [rule.natural ? '普通变化省略 by' : '禁止普通变化，必须指定 by',
            actors.length ? '仅允许 by 为 ' + JSON.stringify(actors) + '，' + how(rule) : '禁止署名改写'].join('。'),
    }));
}

export function applyTarget(value, edit, prefs) {
    const next = structuredClone(value);
    const found = Array.from(candidates(next, prefs)).filter(c => c.id === edit?.id);
    if (found.length !== 1) throw Error('资料目标已锁定、未授权或不存在。');
    const { item, row, rule, actors } = found[0];
    if (edit.before !== row.node.value || !fieldValid(edit.after) || edit.after === edit.before)
        throw Error('资料原值已变化或新值无效。');
    const signed = Object.hasOwn(edit, 'by');
    if (signed ? !actors.includes(edit.by) : !rule.natural) throw Error('当前改写者或普通变化未获此分区授权。');
    const line = signed ? narrative(item, row, edit.before, edit.after, edit.by, rule) :
        '【普通变化】' + row.title + ' · ' + edit.before + ' → ' + edit.after;
    row.node.value = edit.after;
    sync(item, line);
    return next;
}

function prompts(value, prefs, imported) {
    const output = [];
    for (const item of value.items) {
        const rule = ruleFor(item, prefs);
        if (!!item.origin !== imported || !rule.send || !item.text.trim()) continue;
        let text = item.text;
        if (item.sheet && rule.diff !== 'none') {
            const {notes, removed, now} = changes(item.sheet);
            const footer = removed.map(r => '已删除 ' + r.title);
            if (rule.diff === 'inline') text = printTree(item.sheet.tree, n => notes.has(n.id) ? '（' + notes.get(n.id) + '）' : '');
            else for (const [id, note] of notes) footer.push(now.get(id).title + ' · ' + note);
            if (footer.length) text += '\n【与初始分区对照】\n' + footer.join('\n');
        }
        if (rule.enabled && rule.editors.length) {
            text += '\n【' + roles[rule.role] + '】' + how(rule) + '\n' + rule.editors.map(actor =>
                actor.name + '可改写 ' + actor.sections.map(s => s.name).join('、')).join('\n');
        }
        const row = { id: item.id, title: item.title, text };
        if (imported) {
            const original = item.matching ?? item.baseline.text;
            if (!original.trim()) continue;
            Object.assign(row, { original, kind: item.kind, sourceId: item.origin.id,
                fallback: item.kind === 'world' && rule.fallback });
        }
        output.push(row);
    }
    return output;
}

export const reminders = (value, prefs) => prompts(value, prefs, false);
export const replacements = (value, prefs) => prompts(value, prefs, true);
