import { ensure, uniqueId } from '../core/guard.js';
import { sha256HexSync } from './progress/digest.js';

const digest = value => sha256HexSync(JSON.stringify(value));
const stale = '同次更新对应的授权、候选或资料已变化，本次没有写入。';

// Build the exact same numbered list before and after the answer. Receipts
// belong to the previous answer, never to the one we are about to generate.
export function upcomingFields(permission, owners) {
    const allowed = new Set(permission.owners);
    const selected = owners.filter(group => allowed.has(group.id)).map(group => {
        const counts = new Map();
        for (const target of group.targets) counts.set(target.title, (counts.get(target.title) ?? 0) + 1);
        const targets = group.targets.filter(target => permission.permitted(group.id, target));
        ensure(group.id !== 'amin.status' || targets.every(target => counts.get(target.title) === 1), 'AMBIGUOUS',
            '同名状态需手动核对，请区分名称后重新授权。');
        return { id:group.id, name:group.name, targets };
    });
    return permission.fields({ owners:selected, applied:() => false });
}

export function previewInline(app, permission, owners, nonce = '0'.repeat(32)) {
    const fields = upcomingFields(permission, owners);
    const text = app.inlinePrompt(fields, nonce);
    ensure(permission.limit === null || text.length <= permission.limit, 'BUDGET',
        '同次更新需附加 ' + text.length + ' 字符，超过本聊天的自定上限。');
    return { fields, text };
}

export function prepareInline({ app, permission, rule, frame, list, preferences, base, parent }) {
    const owners = list.map(({id,name}) => {
        const { model, value } = frame.entries.get(id);
        return { id, name, targets:model.targets?.(structuredClone(value), preferences(id)) ?? [] };
    });
    const nonce = uniqueId().replaceAll('-', '');
    const { fields, text } = previewInline(app, permission, owners, nonce);
    const ticket = { nonce, rule:rule.id, stamp:rule.stamp, base, parent, fingerprint:digest(fields) };
    // Avoid adding the very same single status field twice. A compound
    // field (e.g. a progress bar) can have a separately authorized half.
    const covered = fields.filter(f => f.owner === 'amin.status').map(f => JSON.stringify([f.owner, f.id]));
    return { text, ticket, covered, assertActive:frame.verify, check:frame.check };
}

export function acceptInline(result, rule, base, selection, fields) {
    const { ticket, output } = result ?? {};
    ensure(ticket && ticket.rule === rule.id && ticket.stamp === rule.stamp && ticket.base === base &&
        ticket.parent === digest(selection.tokens.slice(0,-1)) && ticket.fingerprint === digest(fields),
        'EXPIRED', stale);
    ensure(typeof output === 'string' && output.trim(), 'EXPIRED',
        '本楼没有收到可用的同次更新。已保留正文，需要时可在剧情联动点「手动再分析本楼」。');
    return output;
}
