import { ensure, uniqueId, packageId, object } from '../core/guard.js';
import { sha256HexSync } from './progress/digest.js';

const modes = { read: '只作参考', review: '由我逐次确认', auto: '仅完整的单项明文赋值可自动保存' };
const identity = (owner, target) => JSON.stringify([owner, target.id]);
const fingerprint = target => sha256HexSync(JSON.stringify([target.title, target.kind, target.hint, target.choices]));
const expired = '之前授权的字段、模型或权限已经变化。请重新选择并确认范围。';

const validLimit = n => Number.isSafeInteger(n) && n >= 1000 && n <= 78000;

export function makeRule(tx, { fields, includeUser, limit = 24000 }, { state, route }) {
    tx.assertActive();
    ensure(validLimit(limit), 'DENIED', '自动分析上限须为 1000 到 78000 之间的整数。');
    ensure(typeof includeUser === 'boolean' && Array.isArray(fields) && fields.length && fields.length <= 120 &&
        fields.some(row => row.mode !== 'read'), 'DENIED', '至少选择一个可核对的字段，每次最多授权 120 项。');
    const seen = new Set();
    const selected = fields.map(({ owner, id, mode }) => {
        const app = state.apps[owner], group = tx.owners.find(item => item.id === owner);
        const target = group?.targets.find(t => t.id === id);
        ensure(packageId(owner) && app?.enabled && target && !target.manualOnly && Object.hasOwn(modes, mode) &&
            (mode !== 'auto' || owner === 'amin.status' && target.kind === 'number' &&
            group.targets.filter(t => t.title === target.title).length === 1), 'DENIED', '只能授权可核对的唯一字段。');
        const key = identity(owner, target);
        ensure(!seen.has(key), 'DENIED', '授权列表存在重复字段。');
        seen.add(key);
        return { key, title: target.title, name: group.name, owner, id, mode, instance: app.instance,
            signature: fingerprint(target), version: state.preferences?.[owner]?.version ?? 0 };
    });
    return { id: uniqueId(), fields: selected, includeUser, limit, route: route.label, stamp: route.stamp };
}

export function confirmRule(rule, label) {
    return {
        title: '在这个聊天自动分析新回复？',
        description: label + ' · ' + rule.route + '。每次完成新回复时另发一次模型请求，可能产生费用。' +
            '本机重新打开此聊天后继续生效，连接或选用范围变化会暂停。可随时在剧情联动中撤销。',
        preview: ['仅发送完整的新回复' + (rule.includeUser ? '、紧邻的用户输入' : '') +
            '和下列字段的名称、当前内容与填入规则。模型服务可能附加预设。',
            '每次组装的提示最多 ' + (rule.limit ?? 24000) + ' 个字符，超限不发。服务附加的预设另计。',
            ...rule.fields.map(row => row.name + ' · ' + row.title + ' · ' + modes[row.mode])].join('\n'),
        accept: '允许本聊天自动分析',
    };
}

export function authorization(rule, state, route, timeline) {
    ensure(rule && route?.stamp === rule.stamp && (rule.limit === undefined || validLimit(rule.limit)) && Array.isArray(rule.fields) &&
        rule.fields.length > 0 && rule.fields.length <= 120 && typeof rule.includeUser === 'boolean', 'EXPIRED', expired);
    const table = new Map();
    for (const row of rule.fields) {
        const app = state.apps[row?.owner];
        ensure(object(row) && packageId(row.owner) && Object.hasOwn(modes, row.mode) && app?.enabled &&
            app.instance === row.instance && (state.preferences?.[row.owner]?.version ?? 0) === row.version &&
            row.key === identity(row.owner, row) && !table.has(row.key), 'EXPIRED', expired);
        table.set(row.key, row);
    }
    return {
        owners: [...new Set(rule.fields.map(row => row.owner))],
        permitted(owner, target) {
            const row = table.get(identity(owner, target));
            return !!row && !target.manualOnly && row.signature === fingerprint(target);
        },
        canWrite(owner, id) {
            const row = table.get(identity(owner, { id }));
            return !!row && row.mode !== 'read';
        },
        mayAuto(commands) {
            if (commands.length !== 1) return false;
            const [{ owner, method, arg }] = commands;
            const row = table.get(identity(owner, arg));
            const last = timeline().at(-1);
            return owner === 'amin.status' && method === 'applyTarget' && row?.mode === 'auto' &&
                !Object.hasOwn(arg, 'by') && typeof arg.after === 'string' && /^-?\d+(?:\.\d+)?$/u.test(arg.after) &&
                last && !last.isUser && [row.title + '=' + arg.after, row.title + '＝' + arg.after].includes(last.text.trim());
        },
        fields(tx) {
            const selected = tx.owners.flatMap(group => group.targets.map(target => {
                const row = table.get(identity(group.id, target));
                ensure(row && !target.manualOnly && row.signature === fingerprint(target) &&
                    !tx.applied(group.id, target.id), 'EXPIRED', expired);
                return { ...target, name: group.name, owner: group.id, mode: row.mode, key: row.key,
                    paid: group.id === 'amin.inventory' && target.id.endsWith('.balance') };
            }));
            ensure(selected.length === table.size, 'EXPIRED', expired);
            return selected;
        },
    };
}
