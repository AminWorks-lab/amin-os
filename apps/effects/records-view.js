import { activation, advance, describe, hasCheck, launch, maintain, pending, preview, state, summary, title } from './model.js';
import { text } from './library.js';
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

function fields(ui, box, data, skill, withChecks = false, people) {
    const { field, add } = ui;
    const controls = {};
    const input = (key, label, type, parent = box) => controls[key] = field(parent, label, 'use-' + key, data[key], type);
    const user = people ? add(people, 'div', '', 'stack') : box;
    input('user', '使用者', 'input', user);
    pickPerson(ui, user, controls.user, 'user');
    const scope = input('scope', '作用范围（选填，多处可分行）', 'textarea');
    scope.rows = 1;
    const setMode = mode => {
        scope.placeholder = mode === 'targeted' ? '留空仅作用于指定目标' : '留空不指定范围';
    };
    setMode(data.mode);
    input('command', '这次要做什么（选填）', 'textarea').placeholder = '可以填写具体指令或选用下方的检定';
    const actions = add(box, 'div', '', 'row');
    const rule = input('rule', '正文规则（选填）', 'textarea');
    rule.placeholder = '留空使用发动时的能力原文';
    const hint = ui.note(box, '', 'rule-hint');
    function explain() {
        hint.textContent = rule.value.trim() ? '正文使用上面的规则。清空即可改用原文。' :
            '正文将使用发动时的能力原文（' + skill.original.length + ' 字符）。';
    }
    explain();
    rule.addEventListener?.('input', explain);
    originalRuleButton(ui, box, rule, () => skill.original);
    input('condition', '解除条件');
    input('locked', '锁定范围和解除条件，禁止联动改写', 'check');
    const checkArea = withChecks && add(box, 'div', '', 'stack');
    return {
        actions, command: controls.command, checkArea, setMode,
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

// Only a confirmed read may move the saved ability clock. Read-only views
// receive expiry flags, and never advance the clock or pay an overdue cost.
async function timedBase(ui, timed) {
    if (!timed || !ui.timing?.behind) return ui.value;
    const tx = await openBatch(ui);
    if (!tx) return;
    const now = tx.query('amin.scene', 'minutes');
    if (!Number.isSafeInteger(now)) throw Error('场景分钟未知，请先核对剧情时间。');
    return advance(ui.value, now);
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
    const { page, panel, field, add, note, button, batch, value, newId } = ui;
    const box = panel(page);
    box.className += ' effects-form';
    add(box, 'strong', '发动 · ' + skill.name);
    const local = ui.library.source(skill) === 'shared' ? '共用能力' : '本聊天专用能力';
    note(box, [local, '规则留空用原文',
        skill.duration && '时限 ' + skill.duration + ' 分钟',
        skill.policy === 'stack' ? '同范围叠层，上限 ' + skill.cap : skill.policy === 'refresh' && '同范围刷新',
    ].filter(Boolean).join(' · '));
    const mode = field(box, '发动方式', 'use-mode', skill.mode, modes, selected => {
        targetRow.hidden = selected === 'direct';
        form.setMode(selected);
        ui.mark();
    });
    const people = add(box, 'div', '', 'effects-people');
    const targetRow = add(people, 'div', '', 'stack');
    const target = field(targetRow, '目标', 'use-target');
    pickPerson(ui, targetRow, target, 'target');
    targetRow.hidden = skill.mode === 'direct';
    const form = fields(ui, box, activation(skill), skill, !!batch, people);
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
                const combined = [form.command.value, chosen.text].filter(Boolean).join('\n');
                text(combined, '合并检定后的指令', 4000, true, 'command');
                selected.set(chosen.id, { tx, block: { id: chosen.id, text: chosen.text } });
                form.command.value = combined;
                form.command.oninput();
                showChecks();
            });
        });
    }
    const readCycle = batch ? cycleForm(ui, box) : () => null;
    if (skill.duration) note(box, ui.timing?.behind ? '预览时会请你核对当前场景分钟。' :
        '剧情分钟 · ' + (value.clock ?? '未知，请先到生效记录核对时间。'));
    button(form.actions, '预览发动', 'activate', async () => {
        const verify = ui.guard();
        if (ui.library.source(skill) === 'shared') await ui.verifySkill(skill);
        await verifyChecks();
        verify();
        const use = { ...activation(skill), ...form.read(), mode: mode.value, target: mode.value === 'direct' ? '' : target.value.trim() };
        const cycle = readCycle();
        const blocks = [...selected.values()].map(item => item.block);
        const base = await timedBase(ui, skill.duration || cycle);
        verify();
        if (!base) return;
        const next = launch(base, skill, use, newId(), cycle, blocks);
        const row = next.effects.find((r,i) => JSON.stringify(r) !== JSON.stringify(base.effects[i]));
        if (!row) throw Error('当前记录已是相同时限，无需再次刷新。');
        const warning = [base.clock !== value.clock && '按场景第 ' + base.clock + ' 分钟更新能力时钟并发动。不会自动结算。',
            blocks.length && '以下检定不能在本候选重复用于发动能力 · ' + blocks.map(b => b.id).join('、'),
            cycle && '每 ' + cycle.interval + ' 分钟 ' + cycle.delta + ' · ' + cycle.app + ' / ' + cycle.target +
                (cycle.scale ? ' · 按层数放大' : '')].filter(Boolean).join('\n');
        const record = preview({ clock: next.clock, effects:[row] }).rows[0];
        await ui.record(next, {
            kind: 'launch', title: '确认发动？', description: '保存到当前候选，不立即发送消息。', accept: '确认发动',
            preview: [warning, record.title, record.text].filter(Boolean).join('\n'), warning,
            verify: async () => {
                await verifyChecks();
                if (ui.library.source(skill) === 'shared') await ui.verifySkill(skill);
                verify();
                readCycle();
            },
        });
    }, 'primary');
}

function maintainForm(ui, row, action) {
    const { page, panel, field, button, value, newId, add } = ui;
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
        const affected = next.effects.filter(r => r === after || !value.effects.some(old => old.id === r.id));
        await ui.record(next, { kind: action, title: label + '效果？', description: '保存到当前候选并保留变更经过。',
            preview: preview({ clock: next.clock, effects: affected }).rows.map(r => r.title + '\n' + r.text).join('\n\n'),
            accept: label });
    }, 'primary');
}

function clockForm(ui) {
    const { value, details, page, field, button, batch } = ui;
    const box = details(page, '剧情时钟 · ' + (value.clock ?? '未知') + '（分钟）');
    ui.note(box, '核对剧情起点以来的总分钟。到期后仅保留历史，暂停不延长绝对时限。周期收支仅列为待结算。');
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
        await ui.record(next, { kind:'clock', title:'核对到第 ' + next.clock + ' 分钟？',
            description:'只保存本候选的能力时钟，不改变场景时钟或自动结算。', accept:'确认时间',
            preview:['新到期 ' + expired.length + ' 条', ...expired.map(title),
                '待结算 ' + pending(next).length + ' 条'].join('\n') });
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
    const { page, value, readOnly, panel, line, add, note, details, button, go } = ui;
    const expired = ui.timing?.expired;
    add(page, 'strong', summary(value, expired));
    if (!readOnly) {
        quickLaunch(ui);
        clockForm(ui);
    }
    if (!value.effects.length && readOnly) note(page, '本候选没有效果。');
    const due = pending(value);
    const past = new Set(value.effects.filter(r => ['ended','expired'].includes(state(r,value.clock,expired)) &&
        !due.some(item => item.id === r.id)));
    const current = past.size ? add(page, 'div', '', 'stack') : page;
    const archive = past.size && details(page, '已解除或到期 · ' + past.size + ' 条');
    for (const [i,r] of value.effects.entries()) {
        const card = panel(past.has(r) ? archive : current), status = state(r, value.clock, expired);
        ui.locate(card, r.id);
        const body = describe({ ...value, effects: [r] }, false, expired).split('\n');
        add(card, 'strong', r.skill.icon + ' ' + body.shift());
        note(card, body.join('\n')).style.whiteSpace = 'pre-wrap';
        note(card, [status === 'active' ? '生效中' : '仅历史', r.rule.trim() ? '自填规则' : '使用发动时的原文',
            r.locked ? '联动锁定' : '允许范围与解除条件联动'].join(' · '));
        const rolls = value.checks?.filter(c => c.effectId === r.id);
        if (rolls?.length) details(card, '已使用的固定检定 · ' + rolls.length + ' 批', rolls.map(c => c.rollId).join('\n'));
        if (r.cycle) {
            const c = r.cycle, item = due.find(d => d.id === r.id);
            note(card, '每 ' + c.interval + ' 分钟 ' + c.delta + (c.scale ? ' × 层数' : '') + ' · ' + c.app + ' / ' + c.target +
                (item ? ' · 待结算 ' + item.cycles + ' 期，共 ' + item.amount : ' · 无待结算'));
        }
        details(card, '发动时的定义', [r.skill.source, r.skill.original, r.skill.rule].filter(Boolean).join('\n\n'));
        details(card, '变更记录 · ' + r.history.length + ' 条', r.history.join('\n'));
        if (readOnly) continue;
        const bar = line(card);
        const edit = (name, key) => button(bar, name, key + '-' + i, () => go(current => maintainForm(current, r, key)));
        function action(name, key, dangerous = false) {
            button(bar, name, key + '-' + i, async () => {
                const verify = ui.guard();
                const base = await timedBase(ui, (r.cycle || r.until !== null) && (key !== 'remove' || r.cycle));
                verify();
                if (!base) return;
                const next = maintain(base, r.id, key);
                await ui.record(next, { kind: key, title: dangerous ? name + '？' : undefined,
                    description: key === 'end' ? '停止效果。发动和变更经过仍作为历史提供给正文。' :
                        '从当前候选移除这条能力及全部变更，不再用于正文。保留能力库、历史版本和已用的检定。',
                    preview: title(r), accept: name, dangerous });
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
        action('彻底撤销发动', 'remove', true);
    }
}

export function promptPage(ui) {
    const { page, value, saved, note, add } = ui;
    const mode = ui.effectMode?.();
    if (mode === 'legacy') {
        note(page, '本聊天仍只发送旧版勾选的生效提醒。确认后才会发送下面的完整记录。');
        if (ui.upgradePrompt) ui.button(page, '改用完整记录', 'upgrade', ui.upgradePrompt, 'primary');
    }
    if (mode === 'off' || mode === 'new') note(page, '正文提示已关闭。以下是开启后会提供的记录。');
    note(page, '暂停、解除和到期只保留经过。彻底撤销后移除。');
    function show(data, label) {
        const result = preview(data, undefined, ui.timing?.expired);
        add(page, 'strong', label + ' · ' + result.rows.length + ' 条 · ' + result.length + ' 字符');
        if (result.text) note(page, result.text, 'story-text').style.whiteSpace = 'pre-wrap';
        else note(page, '暂无发动记录。');
    }
    if (saved && JSON.stringify(saved) !== JSON.stringify(value)) {
        show(saved, '正文记录');
        show(value, '当前草稿（未发送）');
    } else show(value, '正文记录');
    note(page, '实际发送时按当前候选、场景时间和酒馆可用上下文核对。');
}
