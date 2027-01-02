import { controls } from './controls.js';
import { normalizeConfig } from './engine.js';
import { actionText, loadPresets, makeRoll, replay, rollName, savePreset } from './model.js';
import { append, undoAppend, checkMessage } from './draft.js';
import { actionPanel } from './actions.js';
import { checkConfig } from './settlement.js';

export async function quick(action, { view, host, newId, assertActive }) {
    assertActive();
    if (action !== 'd20') throw Error('未知骰子动作。');
    const state = view.read();
    if (state.readOnly || state.draft) throw Error('请从当前进度操作，先保存或放弃骰子草稿。');
    const roll = makeRoll(state.saved, { formula:'1d20', label:'快捷 d20' }, newId());
    const value = { ...state.saved, rolls:[...state.saved.rolls,roll] };
    if (!await view.run({ type:'edit',head:state.head,value })) throw Error('未保存本次骰点。');
    const message = replay(roll).text;
    return { message, ...(host?.input && host?.setInput ? {
        append() {
            assertActive();
            const live = view.read();
            if (live.readOnly || !live.saved.rolls.some(r => r.id===roll.id && replay(r).text===message))
                throw Error('本次骰点已失效，请重新核对。');
            append(host,[message]);
        },
    } : {}) };
}

function characterModifier(parent, ui, number, modifier) {
    const { add, field } = ui;
    const pair = add(parent, 'div', 'pair');
    const conversion = field(pair, 'check-conversion', '人物属性用法', 'modifier', [
        ['modifier', '原值作修正（不换算）'], ['score', '属性分换算修正'], ['manual', '手填总修正'],
    ]);
    const extra = field(pair, 'check-extra', '额外修正', '0');
    const preview = add(parent, 'p', 'muted', '', 'check-preview');
    const signed = value => (value > 0 ? '+' : '') + value;
    function calculate() {
        return checkConfig({ value:number }, { mode:'dnd', conversion:conversion.value, extra:extra.value }).modifier;
    }
    function update() {
        extra.disabled = conversion.value === 'manual';
        if (extra.disabled) {
            extra.value = '0';
            preview.textContent = '使用手填总修正 ' + modifier.value + '，不再叠加人物属性或额外修正。';
            return;
        }
        try {
            const total = calculate(), adjustment = Number(extra.value);
            const source = conversion.value === 'score'
                ? '属性分 ' + number + ' 换算为 ' + signed(total - adjustment)
                : '原值 ' + number + ' 未换算';
            modifier.value = conversion.value === 'modifier' && adjustment === 0 ? number : String(total);
            preview.textContent = source + ' · 额外修正 ' + signed(adjustment) + ' · D20 总修正 ' + signed(total);
        } catch (error) {
            modifier.value = '';
            preview.textContent = error.message;
        }
    }
    function manual() {
        conversion.value = 'manual';
        update();
    }
    conversion.onchange = extra.oninput = update;
    modifier.oninput = manual;
    update();
    return { manual, stamp: () => [conversion.value, extra.value], verify() {
        if (conversion.value !== 'manual' && calculate() !== Number(modifier.value))
            throw Error('属性换算已变化，请核对总修正。');
    } };
}

function configuration(parent, ui, options, roll) {
    const { add, button, field, fold, say, live } = ui;
    const { value, preferences, newId, confirm } = options;
    const quick = add(parent, 'div', 'row');
    add(quick, 'strong', '', '单掷');
    for (const sides of [4, 6, 8, 10, 12, 20, 100]) {
        const shortcut = button(quick, 'quick-' + sides, 'd' + sides, () => roll({ formula: '1d' + sides }), 'quiet');
        shortcut.title = '单独掷一枚 ' + sides + ' 面骰并保存';
    }
    const panel = add(parent, 'div', 'panel stack');
    const top = add(panel, 'div', 'pair');
    const mode = field(top, 'mode', '规则', 'generic', [['generic','通用公式'], ['dnd','D20'], ['coc','CoC 7']]);
    const batch = field(top, 'batch', '次数', '1');
    batch.inputMode = 'numeric';
    const label = field(panel, 'label', '名称（可选）', '');
    label.maxLength = 80;
    label.placeholder = '例如，挑选路线';
    const body = add(panel, 'div', 'stack');
    const sections = new Map();
    function section(key) {
        const area = add(body, 'div', 'stack');
        sections.set(key, area);
        return area;
    }
    const generic = section('generic');
    const formula = field(generic, 'formula', '公式', '1d6');
    add(generic, 'p', 'muted', '例如 2d6+3、4d6kh3（保高）、3d8kl2（保低）。每批最多 20 次。');
    const dnd = section('dnd');
    const critical = field(dnd, 'critical', '自然骰规则', 'check', [
        ['check', '检定或普通豁免 · 只比较总值'], ['attack', '攻击 · 自然 1 未命中，20 重击'],
        ['house', '自订 · 自然 1 失败，20 成功'],
    ]);
    const advantage = field(dnd, 'advantage', '骰法', 'normal',
        [['normal','普通'], ['advantage','优势取高'], ['disadvantage','劣势取低']]);
    const from = options.shortcut;
    const conversion = from?.id === 'check' && add(dnd, 'div', 'stack');
    const target = add(dnd, 'div', 'pair');
    const modifier = field(target, 'modifier', '总修正', '0');
    const dc = field(target, 'dc', '目标 DC / AC', '');
    dc.placeholder = '可留空';
    const coc = section('coc');
    const level = add(coc, 'div', 'pair');
    const skill = field(level, 'skill', '技能值', '50');
    const difficulty = field(level, 'difficulty', '需要达到', 'regular',
        [['regular','普通'], ['hard','困难'], ['extreme','极难']]);
    const extra = add(coc, 'div', 'pair');
    const optionsDice = [[0,'无'], [1,'1 枚'], [2,'2 枚']];
    const bonus = field(extra, 'bonus', '奖励骰', '0', optionsDice);
    const penalty = field(extra, 'penalty', '惩罚骰', '0', optionsDice);
    add(coc, 'p', 'muted', '奖惩相抵，多个十位骰共用个位。00 与 0 合计为 100。');
    const values = { mode, batch, label, formula, critical, advantage, modifier, dc, skill, difficulty, bonus, penalty };
    let adjustments;
    const snapshot = () => Object.fromEntries(Object.entries(values).map(([key, node]) => [key, node.value]));
    const stamp = () => JSON.stringify([snapshot(), adjustments?.stamp()]);
    function config() {
        if (mode.value === 'dnd') adjustments?.verify();
        return snapshot();
    }
    mode.onchange = () => {
        for (const [key, node] of sections) node.hidden = key !== mode.value;
    };
    function set(settings) {
        for (const [key, val] of Object.entries(normalizeConfig(settings))) values[key].value = String(val ?? '');
        if (mode.value === 'dnd') adjustments?.manual();
        mode.onchange();
    }
    if (from?.id === 'check') {
        const title = from.name + ' · ' + from.attribute;
        const safe = title.replace(/[{}\u0000-\u001f\u007f<>【】]/gu, '').slice(0, 80).replace(/[\ud800-\udbff]$/u, '');
        set({ mode: from.mode, label: safe, modifier: from.number, skill: from.number });
        // Do not fall back to an unrelated default if the user switches rule sets.
        modifier.value = skill.value = from.number;
        adjustments = characterModifier(conversion, ui, from.number, modifier);
        add(panel, 'p', 'muted', title + ' · 原值 ' + from.number +
            '。D20 默认不换算，CoC 7 默认作为技能值。请核对规则和数值后再掷骰。', 'check-origin');
    } else set(value.rolls.at(-1)?.settings || { formula: '1d6' });
    button(panel, 'roll', options.save ? '掷骰并保存' : '掷骰', () => roll(config()), 'primary');
    if (preferences) {
        const prefs = fold(panel, 'presets', '本聊天预设');
        const name = field(prefs, 'preset-name', '预设名', '');
        name.maxLength = 60;
        const list = add(prefs, 'div', 'stack');
        let entries, version, selected, busy = false;
        const update = button(prefs, 'update-preset', '更新选中预设', async () => {
            if (busy || !selected) return;
            const entry = selected, title = name.value.trim(), before = version;
            const settings = normalizeConfig(config());
            const next = entries.map(row => row === entry ? { ...row, name: title, settings } : row);
            loadPresets({ presets: next });
            const yes = await confirm({ title: '更新“' + entry.name + '”？',
                description: '按表单中的当前设置保存为“' + title + '”，固定历史不受影响。',
                accept: '更新预设', signal: options.signal });
            if (!yes || !live()) return;
            if (version !== before || selected !== entry || title !== name.value.trim() ||
                JSON.stringify(settings) !== JSON.stringify(normalizeConfig(config())))
                throw Error('预设或表单已变化，请重新核对。');
            await save(next);
        });
        update.hidden = true;
        function load() {
            const stored = preferences.read();
            entries = loadPresets(stored.value);
            version = stored.version;
            draw();
        }
        async function save(next) {
            if (busy) return;
            busy = true;
            try {
                const current = preferences.read();
                loadPresets(current.value);
                if (current.version !== version && JSON.stringify(current.value?.presets || []) !== JSON.stringify(entries)) {
                    throw Error('预设已变化，请重新打开核对。');
                }
                const saved = await preferences.write({ ...current.value, presets: next }, current.version);
                if (!live()) return;
                entries = next;
                version = saved.version;
                name.value = '';
                selected = undefined;
                update.hidden = true;
                draw();
                say('本聊天预设已保存，没有掷骰。');
            } finally { busy = false; }
        }
        function draw() {
            list.replaceChildren();
            for (const [i, entry] of entries.entries()) {
                const row = add(list, 'div', 'row');
                button(row, 'load-' + i, entry.name, () => {
                    set(entry.settings);
                    selected = entry;
                    name.value = entry.name;
                    update.textContent = '更新“' + entry.name + '”';
                    update.hidden = false;
                    say('已填入预设，按“掷骰”后才会产生结果。');
                }, 'stretch');
                button(row, 'remove-preset-' + i, '删除', async () => {
                    const before = version;
                    if (!await confirm({ title: '删除“' + entry.name + '”？',
                        description: '固定历史中的骰点不受影响。', accept: '删除预设', dangerous: true })) return;
                    if (live() && version === before) await save(entries.filter(p => p.id !== entry.id));
                }, 'quiet');
            }
        }
        try {
            load();
            button(prefs, 'save-preset', '保存当前设置为预设', () =>
                save(savePreset(entries, name.value, config(), newId)));
        } catch (error) {
            add(prefs, 'p', 'notice error', error.message);
        }
    }
    return { config, set, roll, stamp };
}

export function mountEditor(root, options) {
    const { value, readOnly, saved, host, signal, newId, change, save } = options;
    if (signal.aborted) return () => {};
    const jump = options.focusId;
    if (jump) options.assertActive?.();
    const ui = controls(root, options);
    const { add, button, check, fold, page, say, live } = ui;
    const canAppend = !readOnly && host?.input && host?.setInput;
    const initial = JSON.stringify(saved ?? value);
    const fixed = new Set((saved ?? value).rolls.map(row => row.id));
    const clean = () => JSON.stringify(value) === initial;
    const selected = new Set();
    let undo, offset = 0, busy = false;
    const pageSize = 6;
    // The fixed history is newest first. Locate a saved ID without rolling
    // again or loading its settings into the next roll.
    function pageOf(kind) {
        if (!jump || !(saved ?? value)[kind].some(row => row.id === jump)) return -1;
        const rows = value[kind], index = rows.findIndex(row => row.id === jump);
        return index < 0 ? -1 : Math.floor((rows.length - 1 - index) / pageSize) * pageSize;
    }
    const rollPage = pageOf('rolls'), receiptPage = pageOf('actions');
    if (rollPage >= 0) offset = rollPage;
    let focusBox, locating = !!jump;
    function locate(node, id) {
        if (locating && id === jump) focusBox = add(node, 'span', 'badge', '已定位', 'focus');
    }

    const feedback = add(page, 'p', 'muted', '');
    if (jump && rollPage < 0 && receiptPage < 0) {
        add(page, 'p', 'notice', '当前候选找不到这条已保存的骰点或结算记录。', 'missing-focus');
    }
    const latest = add(page, 'div', 'stack', '', 'result');
    const toolbar = add(page, 'div', 'row');
    const undoButton = canAppend && button(toolbar, 'undo', '撤销上次追加', () => {
        undoAppend(host, undo);
        undo = undefined;
        undoButton.hidden = true;
        say('已恢复追加前的输入。');
    }, 'quiet');
    if (undoButton) undoButton.hidden = true;

    function appendBlocks(blocks, embedded) {
        undo = append(host, blocks, embedded);
        undoButton.hidden = false;
        say('已追加至聊天输入框，未发送。');
    }

    async function storeEdit() {
        change(value);
        draw();
        if (save) await save();
        if (live()) feedback.textContent = '尚未确认保存。请使用上方“保存修改”重试，固定结果不会重掷。';
    }
    let nav;
    async function roll(config) {
        if (busy || !live() || readOnly) return;
        if (!clean()) throw Error('上次编辑尚未保存，请先点“保存修改”或放弃编辑。');
        busy = true;
        try {
            if (options.shortcut?.id === 'check') {
                const before = editor.stamp();
                await options.shortcut.verify();
                if (!live()) return;
                if (!clean() || before !== editor.stamp()) throw Error('表单已变化，请核对后重新掷骰。');
            }
            options.assertActive?.();
            const record = makeRoll(value, config, newId());
            value.rolls.push(record);
            offset = 0;
            nav?.select('roll');
            await storeEdit();
        } finally { busy = false; }
    }
    const form = !readOnly && add(page, 'div', 'stack', '', 'form');
    const editor = form && configuration(form, ui, options, roll);
    const settle = !readOnly && options.batch && add(page, 'div', 'stack', '', 'action-form');
    if (settle) actionPanel(settle, ui, options, editor);
    const records = add(page, 'div', 'stack', '', 'records');
    const actions = add(page, 'div', 'stack', '', 'actions');
    if (form && options.pages) {
        const tabs = [
            { key:'roll', label:'掷骰', panel:[latest,form] },
            { key:'history', label:'历史', panel:records },
        ];
        if (settle || value.actions.length) tabs.push({
            key:'settle', label:'结算', panel:settle ? [settle,actions] : actions,
        });
        const initial = rollPage >= 0 ? 'history' : receiptPage >= 0 ? 'settle' : 'roll';
        nav = options.pages(page, {prefix:'dice', label:'骰子', initial, tabs});
        if (jump || options.shortcut?.id === 'check') nav?.select(initial);
    }
    const fmt = at => new Date(at).toLocaleString('zh-CN', { hour12: false });
    const timeline = () => {
        if (readOnly) return [];
        if (host?.timeline) return host.timeline();
        if (host?.recent) return host.recent(40);
        return [];
    };

    function draw() {
        latest.replaceChildren();
        records.replaceChildren();
        actions.replaceChildren();
        if (!clean()) feedback.textContent = '当前为未保存的编辑。保存后可将固定结果追加到输入框。';
        if (value.actions.length) {
            const body = fold(actions, 'receipts', '结算记录 · ' + value.actions.length);
            let count = locating && receiptPage > 0 ? receiptPage : 0;
            if (locating && receiptPage >= 0) body.parentNode.open = true;
            const rows = value.actions.slice().reverse();
            if (count) button(body, 'latest-actions', '从最新结算开始查看', () => {
                draw();
                actions.children[0].open = true;
            }, 'quiet');
            const holder = add(body, 'div', 'stack');
            function more() {
                for (const row of rows.slice(count, count + pageSize)) {
                    const node = add(holder, 'div', 'stack panel');
                    if (receiptPage >= 0) locate(node, row.id);
                    const copy = actionText(row, value);
                    add(node, 'span', 'muted', fmt(row.createdAt));
                    add(node, 'div', 'sub', copy, 'receipt-' + count).style.whiteSpace = 'pre-wrap';
                    if (canAppend) button(node, 'append-action-' + count, '追加已结算记录', () => {
                        const roll = row.rollId && value.rolls.find(r => r.id === row.rollId);
                        appendBlocks([copy], roll ? [replay(roll).text] : []);
                    });
                    count++;
                }
                next.hidden = count >= rows.length;
            }
            const next = button(body, 'more-actions', '查看更多记录', more);
            more();
        }
        if (!value.rolls.length) {
            add(latest, 'p', 'muted', '还没有骰点。' + (readOnly ? '' : '单掷只掷一枚，不使用下方公式。'));
            if (nav) add(records, 'p', 'muted', '当前候选没有骰点。');
            return;
        }
        const rolls = value.rolls.slice().reverse();
        const recent = rolls[0], results = replay(recent).results;
        const result = add(latest, 'div', 'panel stack');
        const row = add(result, 'div', 'row');
        add(row, 'strong', 'stretch', rollName(recent));
        add(row, 'span', 'badge', fixed.has(recent.id) ? '已保存' : '待保存', 'fixed');
        add(result, 'h2', '', results.map(r => r.total).join(' / '), 'latest');
        const breakdown = results.map(r => r.breakdown).join('\n');
        const detail = results.length > 3 || breakdown.length > 220 ? fold(result, 'detail', '查看掷骰明细') : result;
        add(detail, 'div', 'sub', breakdown, 'breakdown').style.whiteSpace = 'pre-wrap';
        if (canAppend && fixed.has(recent.id)) button(result, 'append', '追加本批到输入框',
            () => appendBlocks([replay(recent).text]));
        add(records, 'h3', '', '固定历史 · ' + rolls.length);
        let multi;
        const updateCount = () => {
            multi.disabled = !selected.size;
            multi.textContent = '按时间追加所选' + (selected.size ? ' · ' + selected.size + ' 批' : '');
        };
        if (canAppend) {
            multi = button(records, 'append-selected', '', () => {
                appendBlocks(value.rolls.filter(r => selected.has(r.id)).map(row => replay(row).text));
                selected.clear();
                draw();
            });
            updateCount();
        }
        let rows, bound = [];
        if (!readOnly && (host?.timeline || host?.recent)) {
            try {
                const prefs = options.preferences?.read().value;
                loadPresets(prefs);
                bound = prefs?.links ?? [];
                rows = timeline();
            }
            catch (error) { add(records, 'p', 'muted', '消息暂时无法核对。' + error.message); }
        }
        for (const [i, record] of rolls.slice(offset, offset + pageSize).entries()) {
            const card = add(records, 'section', 'panel stack');
            if (rollPage >= 0) locate(card, record.id);
            const text = replay(record).text;
            if (canAppend && fixed.has(record.id)) {
                const box = check(card, 'select-' + i, fmt(record.createdAt));
                box.checked = selected.has(record.id);
                box.onchange = () => {
                    if (box.checked) selected.add(record.id);
                    else selected.delete(record.id);
                    updateCount();
                };
            } else add(card, 'div', 'muted', fmt(record.createdAt));
            add(card, 'div', 'sub', text, 'history-' + i).style.whiteSpace = 'pre-wrap';
            const buttons = add(card, 'div', 'row');
            if (!readOnly) {
                button(buttons, 'settings-' + i, '载入设置', () => {
                    editor.set(record.settings);
                    nav?.select('roll');
                    say('已载入，未掷骰。');
                });
                button(buttons, 'reroll-' + i, '同设置再掷', () => roll(record.settings), 'quiet');
                if (fixed.has(record.id)) button(buttons, 'copy-' + i, '复制结果', async () => {
                    options.assertActive?.();
                    try { await root.ownerDocument.defaultView.navigator.clipboard.writeText(text); }
                    catch { throw Error('剪贴板不可用，请选中固定结果文字手动复制。'); }
                    say('已复制固定结果。');
                }, 'quiet');
                if (canAppend && fixed.has(record.id)) button(buttons, 'append-' + i, '追加', () => appendBlocks([text]));
            }
            const link = bound.find(row => row.id === record.id) || value.links.find(row => row.id === record.id);
            if (rows && fixed.has(record.id)) {
                const match = checkMessage(record, text, rows, link);
                if (match.state === 'available') button(card, 'link-' + i, match.label, async () => {
                    if (!clean()) throw Error('请先保存当前修改。');
                    const current = checkMessage(record, text, timeline(), link);
                    if (JSON.stringify(current.link) !== JSON.stringify(match.link)) throw Error('原消息已变化，请重新打开核对。');
                    if (options.preferences) {
                        // Editing the sent message creates a different progress branch.
                        // Only its fingerprints live outside that branch, so we can
                        // report a mismatch without copying chat text or roll results.
                        const prefs = options.preferences.read();
                        const presets = loadPresets(prefs.value);
                        const next = { presets, links: [...(prefs.value?.links || []), match.link] };
                        loadPresets(next);
                        await options.preferences.write(next, prefs.version);
                        if (live()) {
                            draw();
                            say('已在本聊天记录消息关联。原文和骰点未改动。');
                        }
                    } else {
                        value.links.push(match.link);
                        await storeEdit();
                    }
                });
                else add(card, 'span', match.state === 'mismatch' ? 'notice error' : 'muted', match.label, 'match-' + i);
            } else if (link) add(card, 'span', 'muted', '曾关联第 ' + link.floor + ' 楼');
        }
        if (rolls.length > pageSize) {
            const nav = add(records, 'div', 'row');
            button(nav, 'prev', '上一页', () => { offset -= pageSize; draw(); }).disabled = offset === 0;
            add(nav, 'span', 'muted', (1 + offset / pageSize) + ' / ' + Math.ceil(rolls.length / pageSize));
            button(nav, 'next', '下一页', () => { offset += pageSize; draw(); }).disabled = offset + pageSize >= rolls.length;
        }
    }

    draw();
    locating = false;
    focusBox?.scrollIntoView?.({ block: 'center' });
    return ui.dispose;
}
