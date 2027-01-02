import { activation, advance, describe, hasCheck, launch, maintain, pending, preview, state, summary, title } from './model.js';
import { creationTools, modes, originalRuleButton } from './library-view.js';
import { launchChoices } from './shared.js';

function pickPerson(ui, parent, input, key) {
    const refs = ui.references;
    if (!refs?.canPickNames?.()) return;
    ui.button(parent, '从人物卡选姓名', 'pick-' + key, async () => {
        if (parent.hidden) return;
        const verify = ui.guard(), before = input.value;
        if (before.trim() && !await ui.ask('替换已填姓名？', '选定后替换，取消时保留原文。', before, '继续选人')) return;
        verify();
        const names = await refs.pickNames({ floor: ui.floor, signal: ui.signal, multiple: false });
        verify();
        if (!names || names.length !== 1 || parent.hidden || input.value !== before) return;
        const [name] = names;
        if (!name.trim() || /[\r\n]/u.test(name) || name.length > 512) throw Error('请选择单行姓名，或手写简称。');
        if (before === name) return;
        ui.assertActive?.();
        input.value = name;
        input.oninput();
    }, 'quiet');
}

function fields(ui, box, data, skill, withChecks = false) {
    const { field } = ui;
    const controls = {};
    const input = (key, label, type) => controls[key] = field(box, label, 'use-' + key, data[key], type);
    input('user', '使用者');
    pickPerson(ui, box, controls.user, 'user');
    input('command', '指令与已确认的检定结果', 'textarea');
    const checkArea = withChecks && ui.add(box, 'div', '', 'stack');
    input('scope', '范围 · 分割时每行独立选择', 'textarea');
    input('condition', '解除条件');
    input('rule', '本条提醒规则', 'textarea');
    originalRuleButton(ui, box, controls.rule, () => skill.original);
    input('notify', '允许这条生效记录用于正文提醒', 'check');
    input('locked', '锁定范围和解除条件，禁止联动改写', 'check');
    return {
        command: controls.command, checkArea,
        read: () => Object.fromEntries(Object.entries(controls).map(([key, el]) =>
            [key, el.type === 'checkbox' ? el.checked : el.value])),
    };
}

async function openBatch(ui) {
    const verify = ui.guard();
    const tx = await ui.batch.open({ signal: ui.signal });
    verify();
    tx?.assertActive();
    return tx;
}

function cycleForm(ui, box) {
    const { field, button, note, add } = ui;
    const form = ui.details(box, '按剧情时间结算收支（可选）');
    note(form, '由骰子面板预览并统一确认，不会在推进时间时自动扣款。');
    const enabled = field(form, '启用周期变化', 'cycle', false, 'check');
    const interval = field(form, '间隔分钟 · 正整数', 'interval');
    const delta = field(form, '每期整数变化 · 消耗为负', 'delta');
    const scale = field(form, '按层数放大变化', 'scale', false, 'check');
    const list = add(form, 'div', '', 'stack');
    let tx, choices, select;
    button(form, '选取数值字段', 'choose-target', async () => {
        const result = await openBatch(ui);
        if (!result) return;
        tx = result;
        choices = tx.owners.filter(owner => owner.id !== 'amin.journal').flatMap(owner => owner.targets.filter(t => t.kind === 'number')
            .map(t => ({ app: owner.id, target: t.id, label: owner.name + ' · ' + t.title })));
        list.replaceChildren();
        select = field(list, '结算目标', 'cycle-target', '', [['','请选择'], ...choices.map((c,i) => [String(i), c.label])]);
    });
    return () => {
        if (!enabled.checked) return null;
        const selected = choices?.[select?.value];
        if (!selected) throw Error('请选择周期结算的数值字段。');
        tx.assertActive();
        if (!/^[1-9]\d{0,8}$/.test(interval.value)) throw Error('周期请填写 1 到 999999999 分钟。');
        return { app: selected.app, target: selected.target, interval: Number(interval.value), delta: delta.value, scale: scale.checked };
    };
}

export function launchForm(ui, skill) {
    const { page, panel, field, add, note, button, batch, value, newId, ask, commit } = ui;
    const box = panel(page);
    add(box, 'strong', '发动 · ' + skill.name);
    if (ui.library.available) note(box, ui.library.source(skill) === 'shared'
        ? '共用能力 · 只在本聊天当前候选生效。' : '本聊天专用能力');
    note(box, '确认只会生成当前候选的效果草稿，不发送消息。' +
        (skill.duration ? ' 时限 ' + skill.duration + ' 分钟。' : '') +
        (skill.policy === 'stack' ? ' 同范围叠层，上限 ' + skill.cap + '。' : skill.policy === 'refresh' ? ' 同范围刷新。' : ' 独立记录。'));
    const mode = field(box, '发动方式', 'use-mode', skill.mode, modes, selected => {
        targetRow.hidden = selected === 'direct';
        ui.mark();
    });
    const targetRow = add(box, 'div', '', 'stack');
    const target = field(targetRow, '目标', 'use-target');
    pickPerson(ui, targetRow, target, 'target');
    targetRow.hidden = skill.mode === 'direct';
    const form = fields(ui, box, activation(skill), skill, !!batch);
    const selected = new Map();
    async function verifyChecks() {
        const verify = ui.guard();
        for (const { block, tx } of selected.values()) {
            await tx.verify?.();
            verify();
            tx.assertActive();
            const current = tx.query('amin.dice','blocks').find(b => b.id === block.id);
            if (!current || current.text !== block.text || hasCheck(value, block.id))
                throw Error('固定结果已变更、移除或使用，请重新核对。');
        }
    }
    if (batch) {
        const visit = ui.related?.('amin.dice');
        const tools = ui.line(form.checkArea);
        if (visit) button(tools, '去检定，保留这份表单', 'new-check', visit, 'quiet');
        if (ui.refreshForChecks) note(form.checkArea, '检定保存后，切回这里选用结果。填入后仍需确认发动。');
        const checks = add(form.checkArea, 'div', '', 'stack');
        const linked = add(form.checkArea, 'div', '', 'stack');
        function showChecks() {
            linked.replaceChildren();
            for (const { block } of selected.values()) {
                const row = ui.line(linked);
                note(row, '已关联固定检定 · ' + block.id);
                button(row, '取消关联', 'unlink-' + block.id, () => {
                    selected.delete(block.id);
                    form.command.value = form.command.value.replace(block.text, '').trim();
                    form.command.oninput();
                    showChecks();
                });
            }
        }
        const load = button(tools, '选用已保存的固定检定', 'checks', async () => {
            const verify = ui.guard();
            if (ui.refreshForChecks) {
                if (!await ui.refreshForChecks()) throw Error('无法刷新检定，请重新打开能力面板。');
                verify();
            }
            const tx = await openBatch(ui);
            if (!tx) return;
            const blocks = tx.query('amin.dice','blocks');
            checks.replaceChildren();
            load.textContent = '重新读取已保存的固定检定';
            for (const { block } of selected.values()) {
                if (!blocks.some(b => b.id === block.id && b.text === block.text)) {
                    throw Error('原先关联的固定结果已变化，请先取消关联后再选。');
                }
            }
            for (const item of selected.values()) item.tx = tx;
            if (!blocks.length) return note(checks, '请先在骰子面板检定并保存。');
            const available = blocks.filter(b => !hasCheck(value, b.id)).reverse();
            if (!available.length) return note(checks, '这些固定结果已用于发动能力，不能重复发动。');
            const newest = available.find(b => !selected.has(b.id));
            if (!newest) return note(checks, '可用结果均已关联。');
            const choice = field(checks, '固定结果 · 新记录在前', 'fixed', newest.id, available.map(b => [b.id,b.text]), display);
            const preview = note(checks, '', 'fixed-preview');
            preview.style.whiteSpace = 'pre-wrap';
            function display() {
                const chosen = available.find(b => b.id === choice.value);
                preview.textContent = chosen ? chosen.text + '\n编号 · ' + chosen.id : '';
            }
            display();
            button(checks, '填入指令', 'fill', async () => {
                const verify = ui.guard();
                await tx.verify?.();
                verify();
                if (!box.contains(checks) || !checks.contains(choice)) return;
                tx.assertActive();
                const chosen = available.find(b => b.id === choice.value);
                if (!chosen) throw Error('请选择固定检定结果。');
                if (selected.has(chosen.id)) throw Error('这个固定结果已关联，不能重复填入。');
                selected.set(chosen.id, { tx, block: { id: chosen.id, text: chosen.text } });
                form.command.value = [form.command.value, chosen.text].filter(Boolean).join('\n');
                form.command.oninput();
                showChecks();
            });
        });
    }
    const readCycle = batch ? cycleForm(ui, box) : () => null;
    note(box, '已核对剧情分钟 · ' + (value.clock ?? '未知，请先到生效记录核对再使用时限或周期。'));
    button(box, '预览发动', 'activate', async () => {
        const verify = ui.guard();
        if (ui.library.source(skill) === 'shared') await ui.verifySkill(skill);
        await verifyChecks();
        verify();
        const use = { ...form.read(), mode: mode.value, target: mode.value === 'direct' ? '' : target.value.trim() };
        const cycle = readCycle();
        const blocks = [...selected.values()].map(item => item.block);
        const next = launch(value, skill, use, newId(), cycle, blocks);
        const row = next.effects.find((r,i) => JSON.stringify(r) !== JSON.stringify(value.effects[i]));
        if (!row) throw Error('当前记录已是相同时限，无需再次刷新。');
        const lines = [describe({ clock: next.clock, effects: [row] }), row.history.at(-1),
            blocks.length && '确认后本候选不能再用以下检定发动能力：' + blocks.map(b => b.id).join('、'),
            row.notify ? '本条允许正文提醒' : '本条不提供正文提醒',
            cycle && '每 ' + cycle.interval + ' 分钟 ' + cycle.delta + ' · ' + cycle.app + ' / ' + cycle.target +
                (cycle.scale ? ' · 按层数放大' : '')];
        if (await ask('确认发动？', '请核对使用者、范围和解除条件。', lines.filter(Boolean).join('\n'), '确认发动')) {
            await verifyChecks();
            if (ui.library.source(skill) === 'shared') await ui.verifySkill(skill);
            verify();
            readCycle();
            commit(next);
        }
    }, 'primary');
}

function maintainForm(ui, row, action) {
    const { page, panel, field, button, value, newId, ask, commit, add } = ui;
    const box = panel(page);
    const label = { transfer: '转让', adjust: '调整', split: '分割范围' }[action];
    add(box, 'strong', label + ' · ' + title(row));
    let read;
    if (action === 'transfer') {
        const target = field(box, '新目标', 'recipient');
        pickPerson(ui, box, target, 'recipient');
        read = () => ({ target: target.value.trim() });
    } else if (action === 'split') {
        ui.note(box, '选择一部分范围另建效果。原记录保留全部周期收支。');
        const choices = row.scope.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
            .map((s,i) => [s,field(box, s, 'part-' + i, false, 'check')]);
        read = () => ({ id: newId(), parts: choices.filter(([,el]) => el.checked).map(([s]) => s) });
    } else read = fields(ui, box, row, row.skill).read;
    button(box, '确认' + label, 'apply', async () => {
        const next = maintain(value, row.id, action, read());
        const after = next.effects.find(r => r.id === row.id);
        if (await ask(label + '效果？', '仅修改当前候选中的记录。', after.history.at(-1), label)) commit(next);
    }, 'primary');
}

function clockForm(ui) {
    const { value, details, page, field, button, batch, ask, commit } = ui;
    const box = details(page, '剧情时钟 · ' + (value.clock ?? '未知') + '（分钟）');
    ui.note(box, '核对剧情起点以来的总分钟。到期停止提醒，暂停不延长绝对时限。周期收支仅列为待结算。');
    const time = field(box, '剧情总分钟', 'clock', String(value.clock ?? ''));
    if (batch) button(box, '读取场景分钟', 'sample-clock', async () => {
        const tx = await openBatch(ui);
        if (!tx) return;
        const now = tx.query('amin.scene','minutes');
        if (!Number.isSafeInteger(now)) throw Error('场景时钟未知。');
        time.value = String(now);
        time.oninput();
    });
    button(box, '核对时间', 'advance', async () => {
        if (!/^\d{1,13}$/.test(time.value)) throw Error('请填写剧情总分钟。');
        const next = advance(value, Number(time.value));
        const expired = next.effects.filter(r => state(r, next.clock) === 'expired' && state(r, value.clock) !== 'expired');
        if (await ask('核对到第 ' + next.clock + ' 分钟？', '不改变场景时钟。', ['新到期 ' + expired.length + ' 条',
            ...expired.map(title), '待结算 ' + pending(next).length + ' 条'].join('\n'), '确认时间')) commit(next);
    });
}

function quickLaunch(ui) {
    const { page, library, line, field, button, launch, add } = ui;
    const prefs = library.all;
    const available = launchChoices(library, prefs);
    if (!available.length) {
        creationTools(ui, line(page));
        return;
    }
    const row = line(page);
    const groups = new Map(prefs.groups.map(g => [g.id, g.name]));
    const title = skill => [skill.icon + ' ' + skill.name, groups.get(skill.group),
        library.available && (library.source(skill)==='shared'?'共用':'本聊天')].filter(Boolean).join(' · ');
    if (available.length <= 3 && available.every(s => title(s).length <= 18) &&
        new Set(available.map(title)).size === available.length) {
        add(row, 'strong', '发动能力');
        available.forEach((skill,i) => button(row, title(skill), 'quick-' + i, () => launch(skill), 'quiet'));
    } else {
        const choice = field(row, '可用能力', 'quick-skill', available[0].id,
            available.map((skill,i) => [skill.id, (i + 1) + ' · ' + title(skill)]), () => {});
        if (choice.parentNode) choice.parentNode.className = 'field stretch';
        button(row, '发动', 'quick-launch', () => {
            const skill = available.find(item => item.id === choice.value);
            if (!skill) throw Error('请选择可用能力。');
            return launch(skill);
        }, 'primary');
    }
}

export function renderEffects(ui) {
    const { page, value, readOnly, panel, line, add, note, details, button, go, ask, commit } = ui;
    add(page, 'strong', summary(value));
    if (!readOnly) {
        quickLaunch(ui);
        clockForm(ui);
    }
    if (!value.effects.length && readOnly) note(page, '本候选没有效果。');
    const due = pending(value);
    const past = new Set(value.effects.filter(r => ['ended','expired'].includes(state(r,value.clock)) &&
        !due.some(item => item.id === r.id)));
    const current = past.size ? add(page, 'div', '', 'stack') : page;
    const archive = past.size && details(page, '已解除或到期 · ' + past.size + ' 条');
    for (const [i,r] of value.effects.entries()) {
        const card = panel(past.has(r) ? archive : current), status = state(r, value.clock);
        ui.locate(card, r.id);
        const body = describe({ ...value, effects: [r] }).split('\n');
        add(card, 'strong', r.skill.icon + ' ' + body.shift());
        note(card, body.join('\n')).style.whiteSpace = 'pre-wrap';
        note(card, [r.notify ? '已勾选正文提醒' : '未勾选正文提醒', r.locked ? '联动锁定' : '允许范围与解除条件联动'].join(' · '));
        const rolls = value.checks?.filter(c => c.effectId === r.id);
        if (rolls?.length) details(card, '已使用的固定检定 · ' + rolls.length + ' 批', rolls.map(c => c.rollId).join('\n'));
        if (r.cycle) {
            const c = r.cycle, item = due.find(d => d.id === r.id);
            note(card, '每 ' + c.interval + ' 分钟 ' + c.delta + (c.scale ? ' × 层数' : '') + ' · ' + c.app + ' / ' + c.target +
                (item ? ' · 待结算 ' + item.cycles + ' 期，共 ' + item.amount : ' · 无待结算'));
        }
        details(card, '发动时的定义', [r.skill.source, r.skill.original, r.skill.rule].filter(Boolean).join('\n\n'));
        details(card, '变更记录 · 最近 ' + r.history.length + ' 条', r.history.join('\n'));
        if (readOnly) continue;
        const bar = line(card);
        const edit = (name, key) => button(bar, name, key + '-' + i, () => go(current => maintainForm(current, r, key)));
        function action(name, key, dangerous = false) {
            button(bar, name, key + '-' + i, async () => {
                const next = maintain(value, r.id, key);
                if (dangerous && !await ask(name + '？', key === 'end' ? '解除将保留记录和历史。' :
                    '移除会一并删除本条的变更记录。', title(r), name, true)) return;
                commit(next);
            }, dangerous ? 'danger-text' : '');
        }
        if (['active','paused'].includes(status)) {
            edit('调整', 'adjust');
            if (r.mode === 'targeted') edit('转让', 'transfer');
            if (r.scope.trim().includes('\n')) edit('分割范围', 'split');
            if (status === 'active') action('暂停', 'pause');
            else action('恢复', 'resume');
            action('解除', 'end', true);
        }
        action('移除记录', 'remove', true);
    }
}

export function promptPage(ui) {
    const { page, value, saved, note, field, button, savePrefs, add } = ui;
    const prefs = ui.library.local;
    const enabled = field(page, '向正文提供已勾选的生效提醒', 'enabled', prefs.enabled, 'check');
    const limit = field(page, '提醒总字符上限 · 1 到 20000', 'limit', prefs.limit);
    button(page, '保存提醒偏好', 'save-prefs', () => savePrefs({ ...prefs, enabled: enabled.checked, limit: limit.value }, promptPage,
        '已保存本聊天的提醒偏好。','local'));
    note(page, '以下按已保存的开关和长度限制预览。正文还需平台授权，只使用已保存进度，暂停、解除和到期记录不提供。');
    function show(data, label) {
        const result = preview(data, prefs);
        add(page, 'strong', label + ' · ' + result.length + ' / ' + result.limit);
        note(page, [prefs.enabled ? '面板已开启' : '面板未开启', result.overflow ? '超限，整组不提供，请缩短规则或减少勾选。' :
            '符合条件 ' + result.rows.length + ' 条'].join(' · '));
        for (const item of result.rows) note(page, item.title + '\n' + item.text).style.whiteSpace = 'pre-wrap';
    }
    if (saved && JSON.stringify(saved) !== JSON.stringify(value)) {
        show(saved, '已保存');
        show(value, '当前草稿');
    } else show(value, '提醒预览');
}
