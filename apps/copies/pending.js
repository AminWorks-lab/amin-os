import { blankPanel, createSheet, entries, fieldValid, isId, singleLine } from './tree.js';
import { ruleFor, unlocked } from './rules.js';

const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const exact = (obj, names) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === names.length && names.every(name => Object.hasOwn(obj, name));
const version = ui => ui.preferences?.read().version ?? 0;

export function validatePending(p) {
    const bad = () => { throw Error('待核对的副本结果格式无效。'); };
    if (!exact(p, ['key','base','version','external','by','result']) || !hash(p.key) ||
        !hash(p.base) || !Number.isSafeInteger(p.version) || p.version < 0 ||
        typeof p.external !== 'boolean' || !singleLine(p.by) || p.by.length > 100 ||
        !p.result || typeof p.result !== 'object' || JSON.stringify(p.result).length > 240000) bad();
    const result = p.result;
    if (Array.isArray(result)) {
        const seen = new Set();
        if (!result.length) bad();
        for (const row of result) {
            if (!exact(row, ['id','title','before','after','reason']) || !isId(row.id) ||
                seen.has(row.id) || !isId(row.title) || !fieldValid(row.before) || !fieldValid(row.after) ||
                row.after === row.before || typeof row.reason !== 'string') bad();
            seen.add(row.id);
        }
    } else if (!exact(result, ['title','text']) || !isId(result.title) || typeof result.text !== 'string') bad();
    return true;
}

// Never store an app's permission list, reference material, model envelope,
// or the source prompt alongside an unaccepted suggestion.
function fingerprint(ui) {
    const { pending, ...copy } = ui.item;
    const rule = ruleFor(copy, ui.preferences?.read().value, true);
    return ui.draftScope.digest(JSON.stringify([copy, rule]));
}

function preview(p) {
    if (!Array.isArray(p.result)) return p.result.title + '\n' + p.result.text;
    return '署名 · ' + (p.by || '用户手动') + '\n' +
        p.result.map(row => row.title + ' · ' + row.before + ' → ' + row.after +
            (row.reason ? '\n' + row.reason : '')).join('\n');
}

export function keepButton(parent, ui, result, by, external, verifyUse) {
    const {item, draftScope, button, approve, active, update, redraw, notice} = ui;
    if (!hash(draftScope?.key) || typeof draftScope.digest !== 'function') return;
    button(parent, item.pending?.key === draftScope.key ? '覆盖已保留的结果' : '保留此结果', 'keep-result', async () => {
        await verifyUse();
        const p = { key:draftScope.key, base:fingerprint(ui), version:version(ui), external,
            by:by.trim(), result };
        validatePending(p);
        const accepted = await approve({ title:'保留这份待核对的结果？',
            description:'加入当前副本草稿，保存后随剧情存档导出和恢复。不会改写正文或发送。' +
                (external ? '使用过一次性参考或聊天的结果，重新打开后只能查看。' : '下次采用前还会重新核对。'),
            preview:preview(p), accept:'保留结果' });
        if (!accepted || !active()) return;
        await verifyUse();
        if (!active() || p.base !== fingerprint(ui) || p.version !== version(ui)) throw Error('副本或权限已变化。');
        item.pending = p;
        update();
        if (active()) { redraw(); notice('已加入副本草稿。请保存当前进度以便下次查看。'); }
    }, 'quiet');
}

export function pendingView(parent, ui) {
    const {item, draftScope, add, block, check, button, approve, update, redraw, guard, active, newId} = ui;
    const p = item.pending;
    if (!p || p.key !== draftScope?.key) return;
    validatePending(p);
    const box = add(parent, 'details', undefined, 'panel', 'pending');
    add(box, 'summary', '已保留 · 待核对的 AI 结果');
    const body = add(box, 'div', undefined, 'stack');
    block(body, preview(p));
    if (ui.readOnly) return;
    button(body, '移除此结果', 'discard-result', async () => {
        if (!await approve({ title:'移除待核对的结果？', description:'只移除当前副本草稿中的结果，已存历史不变。',
            dangerous:true, accept:'移除' }) || !active() || item.pending !== p) return;
        delete item.pending;
        update();
        if (active()) redraw();
    }, 'quiet');
    function verifyBase() {
        if (!active()) throw Error('当前候选已变化。');
        if (p.external) throw Error('使用过一次性参考或聊天。请重新选择资料并生成，原结果仅供查看。');
        if (item.pending !== p || p.key !== ui.draftScope.key || p.version !== version(ui) ||
            typeof draftScope.digest !== 'function' || p.base !== fingerprint(ui))
            throw Error('候选、资料或设置已变化。原结果仅供查看，请重新生成。');
    }
    let edits;
    try {
        verifyBase();
        if (Array.isArray(p.result)) {
            const rule = ruleFor(item, ui.preferences?.read().value, true);
            const available = new Map(entries(item.sheet.tree).filter(row => unlocked(row, rule)).map(r => [r.node.id,r]));
            edits = p.result.map(({id,title,before,after}) => {
                const row = available.get(id);
                if (!row || row.title !== title || row.node.value !== before) throw Error('原字段或锁定已变化，结果仅供查看。');
                return {row,before,after};
            });
        } else if (item.sheet && !blankPanel(item)) throw Error('资料已分区，结果仅供查看。');
    } catch (error) {
        add(body, 'p', error.message, 'muted');
        return;
    }
    if (!edits) {
        button(body, '核对并采用新面板', 'resume-new', async () => {
            verifyBase();
            const verify = guard();
            const sheet = createSheet(p.result.text, newId);
            if (!entries(sheet.tree).some(r => r.node.type === 'field')) throw Error('结果没有可用字段。');
            if (!await approve({ title:'采用保留的新面板？', description:'替换当前草稿，保留导入原文。新面板需重新授权。',
                preview:preview(p), dangerous:!!item.text, accept:'使用新草稿' }) || !active()) return;
            verify();
            verifyBase();
            delete item.pending;
            Object.assign(item, p.result, {sheet});
            update();
            if (active()) redraw();
        });
        return;
    }
    add(body, 'p', '请重新勾选改动，并将本次署名填为原署名。留空表示用户手动。', 'muted');
    const choices = edits.map(({row,after},i) => check(body,row.title + ' → ' + after,'resume-field-' + i,false));
    async function apply(append) {
        const verify = guard();
        const selected = choices.map(c => !!c.checked);
        const picked = edits.filter((_,i) => selected[i]);
        if (!picked.length) throw Error('请勾选要采用的字段。');
        function verifySelection() {
            verify();
            verifyBase();
            if (ui.actor.value.trim() !== p.by) throw Error('本次署名与原署名不同，请重新核对。');
            if (choices.some((c,i) => !!c.checked !== selected[i])) throw Error('勾选内容有变，请重新核对。');
        }
        await ui.changeFields(picked,p.by,append,verifySelection,undefined,() => { delete item.pending; });
        if (active() && !item.pending) redraw();
    }
    button(body, '核对并采用勾选项', 'resume', () => apply(false));
    if (ui.canWrite) button(body, '采用并填回', 'resume-append', () => apply(true));
}
