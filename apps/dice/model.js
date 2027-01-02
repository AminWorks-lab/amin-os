import { LIMITS, normalizeConfig, rollBatch, formatRoll, randomInt } from './engine.js';

export function empty() {
    return { rolls: [], links: [], actions: [] };
}

const object = x => !!x && typeof x === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(x));
const shape = (x, keys) => object(x) && keys.length === Object.keys(x).length && keys.every(k => Object.hasOwn(x, k));
const text = (x, limit) => typeof x === 'string' && !!x.trim() && x.length <= limit && !/[\r\n\0]/u.test(x);
const validId = id => text(id, 160) && /^[a-zA-Z0-9_-]+$/u.test(id);
const time = at => Number.isSafeInteger(at) && at >= 0 && at <= 8640000000000000;
const validLink = link => shape(link, ['id','floor','candidate','revision']) && validId(link.id) &&
    Number.isSafeInteger(link.floor) && link.floor >= 1 && text(link.revision, 512) && text(link.candidate,512);

function checkConfig(settings) {
    const normalized = normalizeConfig(settings);
    const keys = Object.keys(normalized);
    if (!shape(settings, keys) || !keys.every(key => settings[key] === normalized[key])) {
        throw Error('骰子设置不完整，请核对保存记录。');
    }
}

// The record stores the physical faces, including any discarded dice. Verdicts
// and text are deterministic projections; history never requests fresh entropy.
export function makeRoll(value, config, id, rng = randomInt, createdAt = Date.now()) {
    if (!validId(id) || !time(createdAt) || [...value.rolls, ...value.actions].some(item => item.id === id)) {
        throw Error('骰点编号重复或时间无效。');
    }
    const faces = [];
    const { settings } = rollBatch(config, sides => {
        const face = rng(sides);
        if (!Number.isSafeInteger(face)) throw Error('随机骰点无效。');
        faces.push(face);
        return face;
    });
    return { id, createdAt, settings, faces };
}

export function replay(roll) {
    if (!shape(roll, ['id', 'createdAt', 'settings', 'faces']) || !validId(roll.id) || !time(roll.createdAt) ||
        !Array.isArray(roll.faces) || roll.faces.length > LIMITS.batchDice || !roll.faces.every(Number.isSafeInteger)) {
        throw Error('固定骰点记录不完整。');
    }
    checkConfig(roll.settings);
    let cursor = 0;
    const batch = rollBatch(roll.settings, () => roll.faces[cursor++]);
    if (cursor !== roll.faces.length) throw Error('骰点个数与公式不符。');
    return { ...batch, text: formatRoll({ id: roll.id, ...batch }) };
}

export function rollName(roll) {
    const { label, mode, formula } = roll.settings;
    return label || (mode === 'generic' ? formula : mode === 'dnd' ? 'D20 检定' : 'CoC 7 检定');
}

export function validate(value) {
    if (!shape(value, ['rolls','links','actions']) || !Array.isArray(value.rolls) ||
        !Array.isArray(value.links) || !Array.isArray(value.actions)) {
        throw Error('骰子历史格式错误。');
    }
    const ids = new Set();
    for (const roll of value.rolls) {
        if (ids.has(roll?.id)) throw Error('固定骰点编号重复。');
        replay(roll);
        ids.add(roll.id);
    }
    const rolls = new Set(ids);
    const linked = new Set();
    for (const link of value.links) {
        if (!validLink(link) || !rolls.has(link.id) || linked.has(link.id)) throw Error('已发消息关联无效。');
        linked.add(link.id);
    }
    const used = new Set();
    for (const row of value.actions) {
        if (!shape(row, ['id','name','lines','rollId','createdAt']) || !validId(row.id) || ids.has(row.id) ||
            !time(row.createdAt) || !text(row.name,120) || !Array.isArray(row.lines) || !row.lines.length ||
            !row.lines.every(line => text(line, 2000)) || (row.rollId !== null &&
                (!rolls.has(row.rollId) || used.has(row.rollId)))) {
            throw Error('行动记录缺少来源或编号重复。');
        }
        ids.add(row.id);
        if (row.rollId !== null) used.add(row.rollId);
    }
    return true;
}

export function blocks(value) {
    return value.rolls.map(roll => ({ id: roll.id, text: replay(roll).text }));
}

export function receipt(value, row) {
    validate(value);
    if (value.actions.some(item => item.id === row?.id || (row?.rollId && item.rollId === row.rollId))) {
        throw Error('此次行动或所选固定骰点已结算，未重复提交。');
    }
    const next = structuredClone(value);
    next.actions.push(structuredClone(row));
    validate(next);
    return next;
}

export function actionText(row, value) {
    const lines = ['【已结算 · ' + row.name + '】', ...row.lines];
    if (row.rollId !== null) {
        const roll = value.rolls.find(r => r.id === row.rollId);
        if (!roll) throw Error('行动引用的固定骰点不存在。');
        lines.push(replay(roll).text);
    }
    lines.push('以上为已确认的记录，请勿再次扣除或发放。');
    return lines.join('\n');
}

export function summary(value) {
    const last = value.rolls.at(-1);
    const recent = last ? ' · ' + rollName(last) + ' ' + replay(last).results.map(r => r.total).join(' / ') : '';
    return value.rolls.length + ' 批骰点 · ' + value.actions.length + ' 次结算' + recent;
}

export function describe(value) {
    const links = new Map(value.links.map(link => [link.id, link.floor]));
    return references(value).map(row => row.text +
        (links.has(row.id) ? '\n关联第 ' + links.get(row.id) + ' 楼' : '')).join('\n\n') || '暂无骰点或结算';
}

export function references(value) {
    return [
        ...value.rolls.map(roll => ({ id: roll.id, title: rollName(roll), text: replay(roll).text })),
        ...value.actions.map(row => ({ id: row.id, title: '已结算 · ' + row.name, text: actionText(row, value) })),
    ];
}

// Both the exact message match and result evidence depend on the original label.
// No part of an existing roll or receipt is a writable suggestion target.
export function mapText(value) {
    return structuredClone(value);
}

function validateDefinitions(presets) {
    if (!Array.isArray(presets) || presets.length > LIMITS.presets ||
        Object.keys(presets).length !== presets.length)
        throw Error('骰子预设格式无效或超过 ' + LIMITS.presets + ' 份。');
    const ids = new Set(), names = new Set();
    for (const row of presets) {
        if (!shape(row, ['id','name','settings']) || !validId(row.id) || !text(row.name,60) ||
            ids.has(row.id) || names.has(row.name.trim())) throw Error('骰子预设名称或编号无效。');
        ids.add(row.id);
        names.add(row.name.trim());
        checkConfig(row.settings);
    }
}

// Shared storage has no slot for the message fingerprints kept by this chat.
export function validateSharedLibrary(value) {
    if (!shape(value, ['presets'])) throw Error('共用骰子库只能包含命名预设。');
    validateDefinitions(value.presets);
    return true;
}

export function loadPresets(value) {
    if (value == null) return [];
    if (!shape(value, ['presets']) && !shape(value,['presets','links']))
        throw Error('本聊天的骰子预设格式无效，原预设已保留。');
    if ('links' in value && (!Array.isArray(value.links) || !value.links.every(validLink) ||
        new Set(value.links.map(r => r.id)).size !== value.links.length)) throw Error('已发消息的关联记录不完整。');
    validateDefinitions(value.presets);
    return structuredClone(value.presets);
}

export function savePreset(presets, name, config, newId) {
    const title = name.trim();
    if (!text(title, 60)) throw Error('请输入 1 至 60 字的预设名。');
    if (presets.some(item => item.name.trim() === title)) throw Error('已有同名预设，请换个名称。');
    if (presets.length >= LIMITS.presets) throw Error('每个预设库最多保存 ' + LIMITS.presets + ' 份骰子预设。');
    return loadPresets({ presets: [...presets, { id: newId(), name: title, settings: normalizeConfig(config) }] });
}
