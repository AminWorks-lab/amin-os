import { roles, methods, awareness, contrasts, how, sections, transfer, ruleFor, withRule, privateCopies } from './rules.js';
import { entries } from './tree.js';

const summary = rule => [
    roles[rule.role] + (rule.enabled ? ' · 允许名单内人物改写' : ' · 关闭剧情人物改写'),
    how(rule), ...rule.editors.map(a => a.name + ' → ' + a.sections.map(s => s.name).join('、')),
    'AI 锁定 ' + rule.locked.length + ' 项',
    rule.propose ? '允许剧情提议' + (rule.natural ? '，含普通变化' : '') : '不接受剧情提议',
    rule.send ? '参与正文 · ' + contrasts[rule.diff] + (rule.fallback ? ' · 未触发时允许另附' : '') : '不参与正文',
].join('\n');

export function settings(parent, ui) {
    const {add, button, check, select, input, item, value, preferences, approve, active, redraw, notice} = ui;
    if (!preferences) return;
    const snapshot = preferences.read();
    const prefs = snapshot.value;
    const rule = ruleFor(item, prefs);
    const box = add(parent, 'details', undefined, 'panel', 'rules');
    add(box, 'summary', '本聊天的面板与联动设置');
    const body = add(box, 'div', undefined, 'stack');
    add(body, 'p', '设置单独保存，读档不会恢复已撤销的授权。保存后生效，操作资料前请先保存设置。', 'muted');
    try { ruleFor(item, prefs, true); }
    catch (error) {
        add(body, 'p', error.message + ' 当前暂停联动，请重新核对并保存。', 'notice');
        const previous = prefs?.panels?.find(p => p.id === item.id && p.sheet === item.sheet?.id);
        if (Array.isArray(previous?.locked)) rule.locked = previous.locked.filter(v => typeof v === 'string');
    }
    const bind = (key, label) => {
        const el = check(body, label, key, rule[key]);
        el.onchange = () => { rule[key] = el.checked; };
    };
    const choose = (key, label, values) => {
        const el = select(body, label, key, Object.entries(values), rule[key]);
        el.onchange = () => { rule[key] = el.value; };
    };
    const privateIds = privateCopies(prefs);
    const share = check(body, '允许其他工具按次选取本副本', 'share', !!privateIds && !privateIds.has(item.id));
    share.disabled = !privateIds;
    if (!privateIds) add(body, 'p', '副本共享设置无法识别，已暂停提供。', 'notice');
    add(body, 'p', '普通工具可按次选取全文。剧情分析选取参考时只列允许提议且未锁定的字段。关闭后不能再选取本副本或读取已建关联。正文提示和剧情提议另行控制。', 'muted');
    bind('send', item.origin ? '本次生成提示中匹配并替换原文' : '将本资料附加到正文提示');
    if (item.kind === 'world' && item.origin) bind('fallback', '世界书未触发时允许另附一次');
    if (item.sheet) {
        choose('diff', '与初始分区对照', contrasts);
        choose('role', '用途', roles);
        if (item.kind === 'world' && item.origin)
            add(body, 'p', '从书里摘录的人物可选择人物面板，来源仍是原书条目。', 'muted');
        bind('propose', '允许按剧情提出字段改动');
        bind('natural', '允许没有署名的普通变化');
        bind('enabled', '允许以下人物按分区改写');
        add(body, 'p', '自动采纳另行授权。“自然显现”仍要署名。{{user}} 表示用户扮演的角色。', 'muted');
        choose('method', '改写方式', methods);
        const detail = input(body, '能力描述或自定义方式', 'detail', rule.detail);
        detail.oninput = () => { rule.detail = detail.value; };
        choose('aware', '是否察觉', awareness);
        const editors = add(body, 'div', undefined, 'stack');
        const choices = sections(item);
        function drawActors() {
            editors.replaceChildren();
            rule.editors.forEach((actor, i) => {
                const card = add(editors, 'section', undefined, 'panel stack');
                const name = input(card, '改写者', 'actor-' + i, actor.name);
                name.oninput = () => { actor.name = name.value.trim(); };
                ui.suggestNames(card, name, 'actor-name-' + i);
                choices.forEach(({node}, n) => {
                    const tick = check(card, (n + 1) + ' · ' + node.name, 'scope-' + i + '-' + n,
                        actor.sections.some(s => s.id === node.id));
                    tick.onchange = () => {
                        actor.sections = actor.sections.filter(s => s.id !== node.id);
                        if (tick.checked) actor.sections.push({ id: node.id, name: node.name });
                    };
                });
                button(card, '移除改写者', 'remove-actor-' + i, () => {
                    rule.editors.splice(i, 1);
                    drawActors();
                }, 'danger-text');
            });
        }
        drawActors();
        if (choices.length) button(body, '添加改写者', 'add-actor', () => {
            rule.editors.push({ name: '', sections: [] });
            drawActors();
        });
        else add(body, 'p', '请先添加分区或字段。', 'muted');
        const locks = add(body, 'details');
        add(locks, 'summary', 'AI 锁定 · 包括主动请求与剧情提议');
        entries(item.sheet.tree).forEach(({node, title}, n) => {
            if (node.type === 'raw') return;
            const lock = check(locks, (n + 1) + ' · ' + title, 'lock-' + n, rule.locked.includes(node.id));
            lock.onchange = () => {
                rule.locked = rule.locked.filter(id => id !== node.id);
                if (lock.checked) rule.locked.push(node.id);
            };
        });
    }
    let remember, story;
    if (ui.actor) {
        remember = check(body, '将本次署名设为本聊天默认值（留空可清除）', 'remember-by', false);
        story = check(body, '优先显示“修改并填回”（每次仍要确认）', 'story', ui.preferAppend);
    }
    async function persist(target, next, title, explanation = '', copying = false) {
        const updated = withRule(prefs, next, target);
        let ask = '';
        const sharing = share.checked;
        if (!copying && privateIds) {
            const blocked = new Set(privateIds);
            if (sharing) blocked.delete(target.id);
            else blocked.add(target.id);
            updated.privateCopies = [...blocked];
            ask += sharing ? '\n其他工具每次需手动勾选此副本' : '\n禁止其他工具选取此副本';
        }
        if (remember && !copying) {
            const by = remember.checked ? ui.actor.value.trim() : (prefs?.ask?.by ?? '');
            updated.ask = { by, story:story.checked };
            ask += '\n本聊天默认署名 · ' + (by || '无') + (story.checked ? ' · 优先显示填回' : '');
        }
        const data = JSON.stringify(next);
        const ok = await approve({ title, description: explanation || '仅更新本聊天的设置。资料正文仍需单独保存。',
            preview: target.title + '\n' + summary(next) + ask, accept: '保存设置' });
        if (!ok || !active()) return;
        if (data !== JSON.stringify(next) || preferences.read().version !== snapshot.version || (!copying && sharing !== share.checked) ||
            (!copying && remember && (updated.ask.by !== (remember.checked ? ui.actor.value.trim() : (prefs?.ask?.by ?? '')) ||
                updated.ask.story !== story.checked)) ||
            (copying && other.value !== copying))
            throw Error('设置已变化，请重新打开并核对。');
        await preferences.write(updated, snapshot.version);
        if (!active()) return;
        notice('已保存本聊天设置。');
        redraw();
    }
    button(body, '保存本聊天设置', 'save-rules', () => persist(item, rule, '保存本聊天设置？'), 'primary');
    const others = value.items.filter(other => other !== item && other.sheet);
    if (!item.sheet || !others.length) return;
    const other = select(body, '复制已保存的改写规则', 'other',
        others.map(o => [o.id, (value.items.indexOf(o) + 1) + ' · ' + o.title]), others[0].id);
    function copy(toOther) {
        const picked = others.find(o => o.id === other.value);
        const [from, to] = toOther ? [item, picked] : [picked, item];
        const result = transfer(from, to, prefs);
        return persist(to, result.rule, from.title + ' → ' + to.title,
            '覆盖名单、方式和察觉。保留目标开关和已有锁定，来源受限的分区在目标中整区锁定。分区匹配\n' +
            result.matches.join('\n'), picked.id);
    }
    const row = add(body, 'div', undefined, 'row');
    button(row, '从所选资料复制', 'copy-from', () => copy(false));
    button(row, '复制给所选资料', 'copy-to', () => copy(true));
}
