import { pathKey, resolveRules } from './model.js';

// These presets describe the request only. They never select sources, unlock
// a field or populate a saved board without a reviewed proposal.
export const audiences = [
    ['main', '主要人物', '从所选资料自动识别主要人物。用户角色有明确身份时与其他主要人物并列，别遗漏，也不要把所有人写成与用户的关系。'],
    ['all', '资料全员', '涵盖所选资料中有明确身份的全部故事人物，包括有身份的用户角色。排除仅作举例、书目署名、泛称和无关背景名词。'],
    ['named', '指定人物', '严格按名单逐人建组，组名与名单逐字一致。不要增加其他人、额外用户组或公共组。'],
];
export const themes = [
    ['adaptive', '按设定', '按题材挑选少量能持续追踪的近况。能用文字说清的状态不强行量化。'],
    ['daily', '日常生活', '关注各自当前所在、正在做的事、心情、近期安排、待办及随身物品，择有依据的项目。'],
    ['relations', '人际关系', '关注每人对具体对象的态度、称呼、约定、矛盾和最近互动。区分方向，不推定对方想法或双向好感。'],
    ['adventure', '冒险探索', '关注各自目标、行踪、身体状况、装备与补给，共同行程可单列。仅在设定明确给出数值或规则时使用。'],
    ['mystery', '悬疑调查', '区分每个人已经知道的线索、尚待求证的推测、行动和疑问，不把某人独知的秘密写成公共信息。'],
];

export function splitNames(text) {
    return text.split(/[、,，;；\r\n]+/u).map(s => s.trim()).filter(Boolean);
}

export function roster(text) {
    const names = splitNames(text);
    if (!names.length) throw Error('请填写要跟踪的人物名，或改用「主要人物」。');
    const seen = new Set();
    for (const name of names) {
        const key = pathKey(name);
        if (!key || name.includes('\0')) throw Error('请填写可以辨认的人物名。');
        if (seen.has(key)) throw Error('名单中有重名的“' + name + '”，请用身份或别称区分。');
        seen.add(key);
    }
    return names;
}

export function planFor({ mode, audience = 'main', theme = 'adaptive', names = [], rows, role, user, rules, roleOverride }) {
    const update = mode === 'update';
    const focus = themes.find(([id]) => id === theme);
    const cast = audiences.find(([id]) => id === audience);
    if (!focus || !update && !cast) throw Error('请重新选择生成预设。');
    if (!update && audience === 'named' && !names.length) throw Error('请填写要跟踪的人物名。');
    if (update) {
        const groups = new Map(), paths = new Set();
        for (const row of rows) {
            const person = pathKey(row.group), path = pathKey(row.group + ' · ' + row.name);
            if (groups.has(person) && groups.get(person) !== row.groupId || paths.has(path))
                throw Error('已选人物或字段有重名。请只勾选其中一项，或先改名区分。');
            groups.set(person, row.groupId);
            paths.add(path);
        }
    }
    const selected = update ? [...new Set(rows.map(r => r.group))] : audience === 'named' ? names : [];
    // Only explicitly selected groups, names and source labels can match
    // rules. Never search source prose for a name or send every private rule.
    const eligible = new Set(roleOverride ? [] : selected);
    if ((!update || roleOverride) && audience !== 'named' || selected.includes(role)) {
        if (role) eligible.add(role);
        if (!roleOverride && !update && audience !== 'named' && user) eligible.add(user);
    }
    const common = resolveRules(rules.filter(rule => !rule.role), mode,
        roleOverride && eligible.has(role) ? role : selected.length === 1 ? selected[0] : '本组人物', user);
    const matched = rules.filter(rule => rule.role && eligible.has(rule.role))
        .flatMap(rule => resolveRules([rule], mode, rule.role, user));
    return {
        instruction: update ? '只更新已选字段。按组区分人物，即使字段同名也不得互相套用。没有明确依据时返回 {"edits":[]}。' : cast[2],
        focus: focus[2],
        data: { 跟踪对象: update ? '已选字段' : cast[1], 内容预设: focus[1], 名单: selected, 规则: [...common, ...matched] },
    };
}

// A role name in a prompt is not a persistent ID. Only accept unambiguous
// new groups. Same-named fields in different groups are deliberately valid.
export function checkGroups(groups, { audience, names }) {
    function distinct(items, key, label) {
        const used = new Set();
        for (const row of items) {
            const value = pathKey(row[key]);
            if (!value || used.has(value)) throw Error('生成的' + label + '重复或不明确，请用身份区分后重试。');
            used.add(value);
        }
    }
    distinct(groups, 'title', '分组名');
    for (const group of groups) {
        if (!group.fields.length) throw Error('“' + group.title + '”没有状态项，请补充资料或调整名单。');
        distinct(group.fields, 'name', '字段名');
    }
    if (audience !== 'named') return;
    const byName = new Map(groups.map(g => [g.title.trim(), g]));
    if (groups.length !== names.length || names.some(n => !byName.has(n)))
        throw Error('返回的分组与指定名单不一致。请核对人名，确保一人一组。');
    groups.splice(0, groups.length, ...names.map(n => ({ ...byName.get(n), title:n })));
}
