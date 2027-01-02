import { resources, buildAction, checkConfig, targetKey } from './settlement.js';
import { rollName, replay } from './model.js';

export function actionPanel(root, ui, options, editor) {
    const { add, button, field, check, live, say, fold } = ui;
    const { value, saved, batch, signal, newId } = options;
    const box = options.pages ? root : fold(root, 'settlement', '属性检定与行动结算');
    if (options.pages) add(box, 'strong', '', '属性检定与行动结算', 'settlement');
    add(box, 'p', 'muted', '按需读取已启用应用的可操作字段。先保存编辑，再预览所有变更。');
    let current;
    button(box, 'connect', '选择可用资料', async () => {
        if (saved && JSON.stringify(value) !== JSON.stringify(saved)) throw Error('请先保存固定骰点和楼层关联。');
        const tx = await batch.open({ signal });
        if (!live() || !tx) return;
        const source = resources(tx);
        current = tx;
        data.replaceChildren();
        render(tx, source);
    });
    const data = add(box, 'div', 'stack');

    function render(tx, source) {
        const fields = [...source.fields.values()];
        const choices = [['', '请选择已保存的数字'], ...fields.map(f => [f.key, f.title + ' · ' + f.value])];
        if (fields.length) {
            const binding = fold(data, 'bound', '按当前属性检定');
            const selected = field(binding, 'bound-field', '来源', '', choices);
            const mode = field(binding, 'bound-mode', '应用方式', '', [
                ['', '请选择检定方式'], ['score','D20 · 属性分换算修正值'],
                ['modifier','D20 · 直接用作修正值'], ['coc','CoC 7 · 直接用作技能值'],
            ]);
            const adjust = field(binding, 'bound-extra', '额外修正', '0');
            const where = options.pages ? '「掷骰」页' : '上方';
            add(binding, 'p', 'muted', '先在' + where + '选择 D20 或 CoC 7 并设置目标和规则。这里替换其总修正或技能值，只掷骰，不消耗资源。');
            function config() {
                tx.assertActive();
                if (!selected.value || !mode.value) throw Error('请先选择来源和检定方式。');
                const sourceField = source.fields.get(selected.value);
                const settings = editor.config();
                if (settings.mode !== (mode.value === 'coc' ? 'coc' : 'dnd')) {
                    throw Error('请在' + where + '选择与检定方式相符的规则。');
                }
                return checkConfig(sourceField, { ...settings, conversion: mode.value, extra: adjust.value });
            }
            button(binding, 'bound-roll', '核对属性并掷骰', async () => {
                const selectedConfig = config();
                const f = source.fields.get(selected.value);
                const preview = f.title + ' · ' + f.value + '\n' +
                    (selectedConfig.mode === 'dnd' ? 'D20 总修正 ' + selectedConfig.modifier : 'CoC 7 技能值 ' + selectedConfig.skill);
                if (!await options.confirm({ title: '按此属性检定？', description: '按当前规则掷 ' + selectedConfig.batch +
                    ' 次。不会发动能力或触发行动结算。', preview, accept: '掷骰并保存' })) return;
                if (!live() || tx !== current) return;
                await tx.verify();
                if (!live() || tx !== current) return;
                if (JSON.stringify(selectedConfig) !== JSON.stringify(config())) throw Error('检定选项已变化，请重新核对。');
                await editor.roll(selectedConfig);
            });
        }
        if (!fields.length && !source.tasks.length && source.nowMinutes === null && !source.pending.length) {
            add(data, 'p', 'muted', source.warning || '暂无可结算的数字、任务或剧情时钟。可以独立掷骰。');
            return;
        }
        const form = add(data, 'section', 'stack panel');
        add(form, 'h3', '', '行动草稿');
        const templates = add(form, 'div', 'row');
        const name = field(form, 'action-name', '行动名称', '');
        const minutes = field(form, 'minutes', '推进剧情分钟', '0');
        minutes.inputMode = 'numeric';
        minutes.disabled = source.nowMinutes === null;
        if (minutes.disabled) add(form, 'p', 'muted', '尚无已确认的场景时钟，不推进时间。');
        for (const [id,title,amount] of [['heal','治疗',0],['short','短休',60],['long','长休',480],['travel','旅行',0],['other','自定义',0]]) {
            button(templates, 'template-' + id, title, () => {
                name.value = title === '自定义' ? '' : title;
                minutes.value = String(minutes.disabled ? 0 : amount);
            }, 'quiet');
        }
        add(form, 'p', 'muted', '模板只填名称和分钟，可继续修改。旅行不会移动地图或切换场景。');
        const used = new Set(value.actions.map(row => row.rollId));
        const rolls = value.rolls.filter(row => !used.has(row.id)).reverse();
        const roll = rolls.length ? field(form, 'action-roll', '已有骰点（可不选）', '',
            [['', '不使用骰点'], ...rolls.map(r => [r.id, rollName(r) + ' · ' +
                replay(r).results.map(item => item.total).join(' / ') + ' · #' + r.id.slice(0,8)])]) : null;
        if (roll) add(form, 'p', 'muted', '固定骰点仅作记录，不自动判定增减。一次结算只可引用一批尚未结算的结果。');
        const changes = new Set();
        let counter = 0;
        if (fields.length) {
            const holder = add(form, 'div', 'stack');
            button(form, 'add-change', '添加消耗、增减或奖励', () => {
                if (changes.size >= 32) throw Error('最多添加 32 项手动变化。');
                const i = counter++;
                const row = add(holder, 'div', 'stack panel');
                const target = field(row, 'target-' + i, '字段', '', choices);
                const help = add(row, 'div', 'muted');
                target.onchange = () => { help.textContent = source.fields.get(target.value)?.hint || ''; };
                const pair = add(row, 'div', 'pair');
                const mode = field(pair, 'change-mode-' + i, '方式', 'cost',
                    [['cost', '消耗'], ['delta','增减'], ['reward','任务奖励']]);
                const amount = field(pair, 'amount-' + i, '数量', '');
                amount.placeholder = '增减可填负数';
                const item = { target, mode, amount };
                changes.add(item);
                button(row, 'remove-' + i, '移除此项', () => { changes.delete(item); row.remove(); }, 'quiet');
            });
        }

        let task;
        const eligible = source.tasks.filter(row => !row.rewardClaimed);
        if (eligible.length) {
            const selected = field(form, 'task', '关联任务', '', [['', '不修改任务'], ...eligible.map(row =>
                [row.id, row.title + ' · ' + row.progress + '%'])]);
            const details = add(form, 'div', 'stack');
            selected.onchange = () => {
                task = undefined;
                details.replaceChildren();
                const row = eligible.find(t => t.id === selected.value);
                if (!row) return;
                const pair = add(details, 'div', 'pair');
                const status = field(pair, 'task-status', '状态', row.status,
                    [['open','进行中'],['done','已完成'],['failed','失败']]);
                const progress = field(pair, 'task-progress', '进度 %', row.progress);
                status.onchange = () => { if (status.value === 'done') progress.value = '100'; };
                add(details, 'p', 'sub', '奖励说明 · ' + (row.reward || '未填写'));
                const claim = check(details, 'claim', '领取手动填写的奖励');
                add(details, 'p', 'muted', '完成不会自动领奖。领取时还需选择“任务奖励”并逐项填写。');
                task = { id: row.id, status, progress, claim };
            };
        }
        const cycles = [];
        if (source.warning) add(form, 'p', 'notice error', source.warning);
        if (source.pending.length) {
            add(form, 'h3', '', '当前已到期的周期');
            for (const [i, row] of source.pending.entries()) {
                const target = source.fields.get(targetKey(row.app, row.target));
                const input = check(form, 'cycle-' + i, row.title + ' · ' + row.cycles + ' 期 · ' + row.layers +
                    ' 层 · ' + (target?.title || '目标未提供') + ' 共 ' + row.amount);
                input.disabled = !target;
                cycles.push({ id: row.id, input });
            }
            add(form, 'p', 'muted', '只结算勾选的周期。推进时间后新到期的效果，请再次核对。');
        }
        let submitting = false;
        // A retry of this open form retains its operation ID. A different
        // transaction must be explicitly opened after a successful commit.
        const id = newId(), createdAt = Date.now();
        button(form, 'settle', '预览整组结算', async () => {
            if (submitting || current !== tx) return;
            tx.assertActive();
            const draft = { name: name.value, minutes: minutes.value, rollId: roll?.value,
                changes: [...changes].map(c => ({ key: c.target.value, amount: c.amount.value, mode: c.mode.value })),
                task: task && { id: task.id, progress: task.progress.value, status: task.status.value, claim: task.claim.checked },
                cycles: cycles.filter(c => c.input.checked).map(c => c.id) };
            const commands = buildAction(source, draft, value, id, createdAt);
            submitting = true;
            try {
                const done = await tx.commit(commands, '行动结算 · ' + draft.name.trim());
                if (!live() || !done) return;
                current = null;
                data.replaceChildren();
                say('整组已保存。再次结算请重新选择资料。');
            } finally { submitting = false; }
        }, 'primary');
    }
}
