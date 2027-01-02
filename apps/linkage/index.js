import { fieldsOf, automaticPlan, defaultAutoLimit, validLimit, sourceOf, evaluate, selectedActions, literalStatus, requestFor } from './analysis.js';
import { mountGeneration } from './generation.js';
import { manualOptions, copyPreview } from './manual.js';
import { planRequest } from './selection.js';
import { mountRangePresets } from './range-presets.js';
import { verifyWorld } from './books.js';
import { recoverEvents } from './recovery.js';
import { inlinePrompt } from './inline.js';

function elements(root, visible) {
    let working = 0;
    function add(parent, tag, text, css = '', test = '') {
        const el = root.ownerDocument.createElement(tag);
        if (text !== undefined) el.textContent = text;
        if (css) el.className = css;
        if (test) el.dataset.testid = 'link-' + test;
        parent.append(el);
        return el;
    }
    function run(parent, test, label, callback, css = '') {
        const button = add(parent, 'button', label, css, test);
        button.type = 'button';
        button.onclick = () => {
            if (button.disabled || !visible() || !root.contains(button)) return;
            working++;
            button.disabled = true;
            Promise.resolve().then(() => { if (visible()) return callback(); }).catch(error => {
                if (visible() && root.contains(button)) notice(error.message, true);
            }).finally(() => { working--; button.disabled = false; });
        };
        return button;
    }
    function flag(parent, test, title, checked = false) {
        const label = add(parent, 'label', '', 'row');
        const field = add(label, 'input', undefined, '', test);
        field.type = 'checkbox';
        field.checked = checked;
        add(label, 'span', title, 'stretch');
        return field;
    }
    const message = add(root, 'div', '', 'notice', 'notice');
    message.hidden = true;
    message.setAttribute('role', 'status');
    function notice(text, bad = false) {
        message.textContent = text;
        message.hidden = !text;
        message.classList.toggle('error', bad);
    }
    return { add, run, flag, notice, busy: () => working > 0 };
}

const title = mode => ({ read: '只作参考', review: '每次核对', auto: '符合条件时自动保存', skip: '不提供' }[mode]);
function fieldSelector(root, fields, ui, options) {
    const { add, run } = ui;
    const { automatic, initial } = options;
    const filter = add(root, 'input', undefined, '', 'filter');
    filter.type = 'search';
    filter.placeholder = '按应用、字段或内容筛选';
    filter.setAttribute('aria-label', filter.placeholder);
    const tools = add(root, 'div', '', 'row');
    const summary = add(root, 'small', '', 'muted', 'budget');
    const fieldsBox = add(root, 'div', '', 'stack');
    options.groups = fieldsBox;
    const selected = new Map(), panels = new Map(), cards = new Map();
    const statusTitles = new Map();
    if (automatic) for (const field of fields) if (field.owner === 'amin.status')
        statusTitles.set(field.title,(statusTitles.get(field.title) ?? 0)+1);
    const canAuto = field => automatic && field.owner === 'amin.status' && statusTitles.get(field.title) === 1 &&
        options.analysis?.canAutoStatus?.(field,options.delivery.value) === true;
    function stats() {
        const needle = filter.value.toLocaleLowerCase().trim();
        let visible = 0, count = 0, chars = 0, hidden = 0;
        const open = new Set(), counts = new Map();
        for (const [field, select] of selected) {
            const card = cards.get(field);
            card.hidden = ![field.name, field.title, field.value].some(s => s.toLocaleLowerCase().includes(needle));
            if (!card.hidden) { open.add(field.owner); visible++; }
            if (select.disabled || select.value === 'skip') continue;
            if (card.hidden) hidden++;
            counts.set(field.owner, (counts.get(field.owner) ?? 0) + 1);
            count++;
            chars += field.value.length + field.title.length;
        }
        for (const [owner, panel] of panels) {
            panel.hidden = !open.has(owner);
            panel.firstChild.textContent = panel.dataset.name + ' · 已选 ' + (counts.get(owner) ?? 0);
            if (needle && !panel.hidden) panel.open = true;
        }
        summary.textContent = '显示 ' + visible + ' 项，选中 ' + count + '/120 · 字段内容 ' + chars + ' 字符' +
            (hidden ? '，其中有 ' + hidden + ' 个已选字段被筛选隐藏' : '') +
            (count > 120 ? '。范围过大，请减少选材。' : '。实际提示还包括正文及格式说明。');
        options.changed?.();
    }
    filter.oninput = stats;
    for (const [i, field] of fields.entries()) {
        if (!panels.has(field.owner)) {
            const section = add(fieldsBox, 'details', '', 'panel stack');
            section.dataset.name = field.name;
            section.open = panels.size === 0;
            add(section, 'summary', field.name);
            panels.set(field.owner, section);
        }
        const panel = panels.get(field.owner);
        const card = add(panel, 'label', '', 'stack');
        cards.set(field, card);
        add(card, 'strong', field.title);
        add(card, 'div', field.value || '（空）', 'muted');
        if (field.hint) add(card, 'small', field.hint, 'muted');
        const select = add(card, 'select', undefined, '', 'field-' + i);
        const modes = ['skip', 'read', 'review'];
        if (canAuto(field)) modes.push('auto');
        for (const mode of modes) add(select, 'option', title(mode)).value = mode;
        const last = initial?.fields?.find(f => f.key === field.key && (f.title == null || f.title === field.title));
        const mode = !automatic && last?.mode === 'auto' ? 'review' : last?.mode;
        select.value = mode && modes.includes(mode) ? mode : mode === 'auto' ? 'review' : 'skip';
        if (field.applied && !automatic) {
            select.value = 'skip';
            select.disabled = true;
            add(card, 'small', '本楼已处理，可在历史中查看或撤销。', 'muted');
        }
        selected.set(field, select);
        select.onchange = stats;
    }
    function change(mode) {
        for (const [field, select] of selected) {
            if (!select.disabled && (mode === 'skip' || !cards.get(field).hidden)) select.value = mode;
        }
        stats();
    }
    run(tools, 'all', '显示项设为核对', () => change('review'));
    run(tools, 'readonly', '显示项只读', () => change('read'), 'quiet');
    run(tools, 'none', '全部不提供', () => change('skip'), 'quiet');
    if (automatic) {
        const quick = run(tools,'auto-status','可自动的状态栏全选',()=>{
            for (const [field,select] of selected) if (canAuto(field) && !cards.get(field).hidden)
                select.value = 'auto';
            stats();
        },'primary');
        quick.title = '将当前显示且符合条件的状态栏字段设为自动保存，其余选择保持不变。仍需核对授权。';
        tools.prepend(quick);
        options.updateModes = () => {
            let count = 0;
            for (const [field,select] of selected) {
                const auto = select.querySelector('option[value="auto"]');
                if (canAuto(field)) {
                    if (!auto) add(select,'option',title('auto')).value='auto';
                    count++;
                } else if (auto) {
                    if (select.value === 'auto') select.value='review';
                    auto.remove();
                }
            }
            quick.hidden = !count;
            stats();
        };
        options.updateModes();
    }
    if (!automatic) options.loadModes = modes => {
        filter.value = '';
        for (const [field,select] of selected) {
            select.value = !select.disabled && Object.hasOwn(modes,field.owner) ? modes[field.owner] : 'skip';
        }
        stats();
    };
    stats();
    return () => [...selected].filter(([, s]) => !s.disabled && s.value !== 'skip')
        .map(([field, select]) => ({ ...field, mode: select.value }));
}

// This control is constructed only for manual review. Never put the selection
// into the remembered field template, authorization, or automatic jobs.
function statusRulePicker(root, tx, choices, ui, check, changed) {
    if (typeof tx.statusRules !== 'function') return;
    const { add, run, flag } = ui;
    const section = add(root,'details','','panel stack','status-rules');
    add(section,'summary','状态更新规则 · 仅本次核对');
    add(section,'small','先将状态字段设为“每次核对”。预览会列出启用的通用更新规则及同名角色规则。勾选后才会附加。','muted');
    function input(id,label) {
        const node = add(add(section,'label',label,'field'),'input',undefined,'','status-'+id);
        node.maxLength = 100;
        node.oninput = () => { clear(); changed(); };
        return node;
    }
    const role = input('role','角色名称（留空只看通用规则）');
    const user = input('user','用户称呼（用于替换 {{user}}）');
    const preview = add(section,'pre','','','status-preview');
    preview.style.cssText = 'overflow-wrap:anywhere;white-space:pre-wrap;max-height:16rem;overflow:auto';
    let ticket;
    const allowed = () => choices().some(f => f.owner === 'amin.status' && f.mode === 'review' && !f.applied);
    const load = run(section,'status-load','预览匹配的规则',async () => {
        clear();
        changed();
        if (!allowed()) throw Error('请先选择允许核对的状态字段。');
        check();
        await tx.verify();
        check();
        if (!allowed()) throw Error('状态字段选择已变化。');
        const args = { role:role.value.trim(), user:user.value.trim() };
        const snapshot = structuredClone(tx.statusRules(args));
        if (!snapshot.rows.length) {
            preview.textContent = '没有匹配的更新规则，可在状态面板中编辑。';
            return;
        }
        const identity = JSON.stringify([args,snapshot]);
        ticket = { identity, rows:snapshot.rows, verify() {
            check();
            if (JSON.stringify([args,tx.statusRules(args)]) !== identity) throw Error('状态规则或权限已变化，请重新核对。');
        } };
        preview.textContent = snapshot.rows.map(row => '【' + row.范围 + '】' + row.标题 + '\n' + row.要求).join('\n\n');
        include.disabled = false;
    },'quiet');
    const include = flag(section,'status-include','本次附加上方全部状态更新规则');
    include.onchange = changed;
    function clear() {
        ticket = null;
        include.checked = false;
        include.disabled = true;
        preview.textContent = '';
    }
    clear();
    return { clear, read() {
        load.disabled = !allowed();
        if (load.disabled) clear();
        if (!include.checked) return;
        if (!ticket) throw Error('请重新预览状态更新规则。');
        ticket.verify();
        return ticket;
    } };
}

function automaticBudget(pane, ui, host, saved, include, choices, picker, analysis) {
    const { add } = ui;
    const previous = !saved ? null : saved.limit === undefined ? defaultAutoLimit : saved.limit;
    const enabled = ui.flag(pane,'auto-limit-enabled','另设自动分析字符上限',previous !== null);
    const label = add(pane,'label','每次自动分析的提示字符上限（1000 至 1000000）','field');
    const input = add(label,'input',undefined,'','auto-limit');
    input.type = 'number';
    input.min = '1000';
    input.max = '1000000';
    input.step = '1';
    input.value = String(previous ?? defaultAutoLimit);
    input.disabled = !enabled.checked;
    const estimate = add(pane,'small','','muted','auto-estimate');
    estimate.setAttribute('role','status');
    const explanation = add(pane,'small','','muted');
    function options(preview = false) {
        const fields = choices(), limit = enabled.checked ? Number(input.value) : null;
        const delivery = picker.delivery.value;
        if (delivery === 'inline') {
            if (limit !== null && !validLimit(limit)) throw Error('自动分析上限须为 1000 到 1000000 之间的整数。');
            if (!fields.length || fields.length > 120 || fields.every(f=>f.mode==='read'))
                throw Error('请选择至少一个可核对字段，最多 120 项。');
            const size = inlinePrompt(fields,'0'.repeat(32)).length;
            if (limit !== null && size > limit) throw Error('附加提示超出上限 ' + (size-limit) + ' 字符，请减少字段或调高上限。');
            if (preview) return { delivery, size, limit };
            return { fields, includeUser:false, limit, delivery };
        }
        const fixed = analysis?.fixedChars?.() ?? 0;
        const base = automaticPlan({ floor:1, reply:'' },fields,limit).total + fixed;
        if (limit !== null && base > limit) throw Error('仅按当前字段、预设和格式就需要约 ' + base +
            ' 字符，超出上限 ' + (base-limit) + ' 字符。请减少字段或调高上限。');
        return { fields, includeUser:include.checked, limit, delivery, ...(preview ? {fixed} : {}) };
    }
    function display() {
        try {
            const { fields, includeUser, limit, delivery, size, fixed } = options(true);
            if (delivery === 'inline') {
                estimate.className = 'muted';
                estimate.textContent = '同次生成附加提示约 ' + size +
                    (limit === null ? ' 字符，按连接上下文。' : ' / ' + limit + ' 字符。');
                return;
            }
            const source = sourceOf(host.timeline(),includeUser);
            const total = automaticPlan(source,fields,limit).total + fixed;
            estimate.className = limit !== null && total > limit ? 'notice error' : 'muted';
            estimate.textContent = '以当前回复试算 ' + total + (limit === null ? '' : ' / ' + limit) + ' 字符，含固定预设 ' + fixed + ' 字符。' +
                (limit === null ? '按连接上下文，不另设字符上限。' : total > limit ? '超出 ' + (total-limit) + ' 字符，同等长度将跳过。' : '还可容纳 ' + (limit-total) + ' 字符。') +
                '新回复会重新计算。';
        } catch (error) {
            estimate.className = 'muted';
            estimate.textContent = '暂不能试算。' + error.message;
        }
    }
    picker.changed = include.onchange = input.oninput = display;
    enabled.onchange = () => { input.disabled = !enabled.checked; display(); };
    picker.delivery.onchange = () => {
        const inline = picker.delivery.value === 'inline';
        include.parentElement.hidden = include.disabled = inline;
        if (inline) include.checked = false;
        explanation.textContent = (inline ?
            '只计随正文附加的字段和规则。不重发本楼，不附加分析预设。不符合自动条件的变化留待核对。' :
            '另发一次请求，计入固定分析预设、规则、字段、回复及勾选的用户输入。仅完整回复恰为“组名 · 字段名=数值”时可自动保存单项。') +
            '确认超限时跳过，不截断。更改需重新授权。';
        picker.updateModes();
    };
    picker.delivery.onchange();
    return options;
}

function review(root, job, ui, commit, discard) {
    const { add, flag, run } = ui;
    const { tx, events, source, recovery } = job;
    const selectedBatch = () => recovery ? recovery.selected() : selectedActions(events);
    const box = add(root, 'section', '', 'panel stack', 'review');
    add(box, 'h3', tx.label + ' · 依据版本 ' + tx.version);
    if (!events.length) {
        add(box, 'p', '本次没有可确认的变化。正文和资料保持不变。');
        run(box, 'done', '返回', discard);
        return box;
    }
    add(box, 'p', '同一事件的动作一起选择。取消勾选可以略过独立事件。', 'muted');
    if (recovery) {
        const summary = add(box, 'div', '', 'panel stack', 'recovery');
        add(summary, 'strong', '取回 ' + events.length + ' 个完整事件，尚未保存。');
        add(summary, 'p', '请逐项核对原文和前后关系，再勾选可以独立成立的事件。缺少前置条件的事件请留空。', 'muted');
        for (const reason of recovery.notes) add(summary,'div', reason, 'muted');
    }
    for (const [i, event] of events.entries()) {
        const part = add(box, 'section', '', 'panel stack');
        const heading = event.originalIndex ? '原第 ' + event.originalIndex + ' 项 · ' + event.reason : event.reason;
        const selected = flag(part, 'event-' + i, heading, event.selected);
        selected.onchange = () => { event.selected = selected.checked; refresh(); };
        add(part, 'div', '第 ' + source.floor + ' 楼 · ' + event.quote, 'muted');
        for (const row of event.descriptions) add(part, 'div', row).style.whiteSpace = 'pre-wrap';
    }
    const total = add(box, 'p', '', 'muted', 'totals');
    const actions = add(box, 'div', '', 'row');
    const apply = run(actions, 'save', '核对并保存', async () => {
        if (job.verify) await job.verify();
        if (!root.contains(box)) return;
        tx.assertActive();
        const { commands } = selectedBatch();
        tx.validate(commands);
        if (await tx.commit(commands, '采纳第 ' + source.floor + ' 楼的剧情变化', { verify:job.verify })) {
            commit('所选事件已一起保存。可在任一进度应用中撤销。');
        }
    }, 'primary');
    run(actions, 'ignore', '忽略本批', discard, 'quiet');
    if (recovery && job.back) run(actions, 'recovery-back', '返回修正原文', () => { box.remove(); job.back(); }, 'quiet');
    function refresh() {
        try {
            const { commands, balances } = selectedBatch();
            tx.validate(commands);
            total.textContent = '已选 ' + commands.length + ' 项变化' +
                (balances.length ? ' · 购入后余额 ' + balances.join('、') : '') +
                (commands.some(c=>c.owner === 'amin.scene' && c.arg.id === 'scene:enter') ?
                    '。先处理原场景字段，再切换场景，最后推进时间。' : '');
            apply.disabled = false;
        } catch (error) { total.textContent = error.message; apply.disabled = true; }
    }
    refresh();
    return box;
}

// Only the lifetime of this chat and this candidate can retain a suggestion.
// A dismounted editor never writes an analysis result to another chat.
export function activate(ctx) {
    let pending, status = '', refresh, running = false, closeView, disposed = false;
    function announce(){
        if (!disposed && !ctx.signal.aborted) ctx.analysis?.refresh?.();
    }
    function requireCandidate({source,tx,includeUser,authorization,limit}) {
        tx.assertActive();
        const latest = sourceOf(ctx.host.timeline(),includeUser);
        const grant = ctx.analysis?.current?.();
        if (disposed || ctx.signal.aborted || !Number.isSafeInteger(source.floor) || source.floor < 1 ||
            !source.candidate || !source.revision || latest.floor !== source.floor || latest.candidate !== source.candidate ||
            latest.revision !== source.revision || latest.reply !== source.reply || latest.user !== source.user ||
            (ctx.analysis?.current && (!grant || grant.paused || grant.id !== authorization ||
                (grant.limit === undefined ? defaultAutoLimit : grant.limit) !== limit)))
            throw Error('授权、资料或候选已变化，请重新核对。');
    }
    function currentJob(){
        if (!pending) return null;
        try { requireCandidate(pending); return pending; }
        catch { pending=null; status='资料已变化，之前的建议已失效。'; return null; }
    }
    function suggestions(){
        if (!pending) return null;
        const job = currentJob();
        if (!job) {
            try { refresh?.(); } catch { closeView?.(); }
            return null;
        }
        // Floor controls can only navigate here. Keep the commands, selection
        // state and transaction inside the single editor.
        return {floor:job.source.floor,events:job.events.map(({reason,quote,descriptions})=>
            ({reason,quote,descriptions:[...descriptions]}))};
    }
    async function afterReply({ tx, fields, includeUser, request, limit = defaultAutoLimit, inlineOutput }) {
        if (running || disposed || ctx.signal.aborted) return;
        running = true;
        try {
            if (pending) { pending=null; announce(); }
            const inline = typeof inlineOutput === 'string';
            status = inline ? '正在核对随正文生成的变化…' : '正在单独分析已完成的回复…';
            refresh?.();
            if (inline) includeUser = false;
            const source = sourceOf(ctx.host.timeline(), includeUser);
            const grant = ctx.analysis?.current?.();
            if (grant && (grant.delivery ?? 'separate') !== (inline ? 'inline' : 'separate'))
                throw Error('本楼结果与当前授权方式不匹配，未另发请求。');
            const job = {source,tx,includeUser,limit,authorization:grant?.id};
            requireCandidate(job);
            let output = inlineOutput;
            if (!inline) {
                const { prompt, total, overflow } = automaticPlan(source,fields,limit);
                if (overflow) throw Error('自动分析提示 ' + total + ' / ' + limit + ' 字符，超出 ' + overflow +
                    ' 字符。已跳过，未向模型发送。可减少字段或调整上限后重新授权。');
                output = await request(prompt);
            }
            await tx.verify();
            requireCandidate(job);
            let events, recovery;
            try { events = evaluate(output, source, fields, tx); }
            catch (error) {
                // A salvaged proposal always needs explicit review, even
                // when it would otherwise match a literal auto-save rule.
                tx.assertActive();
                try { recovery = recoverEvents(output, source, fields, tx); }
                catch { throw error; }
                events = recovery.events;
            }
            const commands = !recovery && tx.applyAutomatic ? events.flatMap(event=>event.commands) : [];
            const permitted = commands.length && commands.every(c=>c.method === 'applyTarget' &&
                c.owner === 'amin.status' && fields.some(f=>f.owner === c.owner && f.id === c.arg.id && f.mode === 'auto'));
            if (permitted && (inline ? tx.canApplyAutomatic?.(commands) === true :
                literalStatus(source,fields,events) && (!tx.canApplyAutomatic || tx.canApplyAutomatic(commands) === true))) {
                await tx.applyAutomatic(commands);
                status = '已按授权更新本楼 ' + commands.length + ' 项状态，可在进度历史撤销。';
            } else {
                pending = events.length ? { ...job, events, recovery } : null;
                status = recovery ? '分析结果有缺漏，取回 ' + events.length + ' 个完整事件待手动核对，未自动保存。'
                    : pending ? '本楼有 ' + events.length + ' 个变化待核对，打开剧情联动查看。' : '本楼没有待核对的变化。';
                if (pending) announce();
            }
            ctx.notify(status);
        } catch (error) {
            status = '本楼分析未完成，正文已保留。' + error.message;
            if (!disposed && !ctx.signal.aborted) ctx.notify(status);
        } finally { running = false; refresh?.(); }
    }
    function mount(root, { viewSignal, action } = {}) {
        if (disposed || ctx.signal.aborted || viewSignal?.aborted) return ()=>{};
        closeView?.();
        closeView=close;
        const page = root.ownerDocument.createElement('div');
        root.append(page);
        page.className = 'stack';
        const labels = { view: '核对本楼', initial: '联合建档', automatic: '自动分析' };
        const slots = new Map(), sessions = new Map();
        const tabs = Object.entries(labels).map(([key, label]) => {
            const panel = root.ownerDocument.createElement('div');
            panel.className = 'stack';
            slots.set(key, panel);
            page.append(panel);
            return { key, label, panel };
        });
        let tab, buttons, nav;
        function drop(key) {
            const job = sessions.get(key);
            if (!job) return;
            sessions.delete(key);
            job.control.abort();
            job.release?.();
            job.body.remove();
        }
        function switchTo(key) {
            if (viewSignal?.aborted || ctx.signal.aborted || closeView !== close) return;
            const previous = sessions.get(tab);
            // Keep edits private to this window. A request already in flight
            // must never complete against a different panel or confirmation.
            if (previous) {
                if (!previous.verify || previous.busy() || previous.body.querySelector('fieldset:disabled')) drop(tab);
                else previous.body.remove();
            }
            tab = key;
            if (!nav) {
                tabs.forEach(({ key, panel }, index) => {
                    panel.hidden = key !== tab;
                    buttons[index].className = key === tab ? 'primary' : '';
                    buttons[index].setAttribute('aria-pressed', String(key === tab));
                });
            }
            const draft = sessions.get(tab);
            if (draft) {
                try {
                    ctx.assertActive();
                    draft.verify?.();
                    slots.get(tab).append(draft.body);
                    return;
                } catch { drop(tab); }
            }
            draw();
            if (draft) sessions.get(tab)?.notice('候选或资料已变化，请重新选择。', true);
        }
        function draw() {
            if (viewSignal?.aborted || ctx.signal.aborted || closeView !== close) return;
            drop(tab);
            const body = root.ownerDocument.createElement('div');
            body.className = 'stack';
            slots.get(tab).append(body);
            const ui = elements(body, () => page.contains(body) && closeView === close);
            const { add, run, flag, notice } = ui;
            const area = add(body, 'div', '', 'stack');
            const work = { body, busy: ui.busy, notice, control: new AbortController() };
            sessions.set(tab, work);
            const { signal } = work.control;
            const check = () => {
                ctx.assertActive();
                if (signal.aborted) throw Error('此页面已关闭。');
            };
            if (tab === 'initial') {
                work.release = mountGeneration(area, { ctx, signal, notice, bind: verify => { work.verify = verify; } });
                return;
            }
            const automatic = tab === 'automatic';
            const saved = ctx.analysis?.current();
            const method = saved?.delivery === 'inline' ? '同次生成' : '独立分析';
            function enableStatus(parent) {
                if (saved || !ctx.analysis?.enableStatus) return;
                const group = add(parent,'div','','stack');
                work.shortcut = group;
                run(group,automatic ? 'enable-status' : 'quick-status','随正文更新状态栏',async ()=>{
                    check();
                    if (ctx.analysis.current()) throw Error('已有自动分析授权，请先核对现有范围。');
                    const enabled = await ctx.analysis.enableStatus(signal);
                    check();
                    if (enabled !== true) return notice('已取消，未开启自动分析。');
                    if (!automatic) drop('automatic');
                    draw();
                    sessions.get(tab)?.notice('已授权随正文更新状态栏。可在自动分析页查看或撤销。');
                },'primary');
                add(group,'small','只选可自动保存且能明确区分的状态字段。确认明细后随正文生成，不另发请求。','muted');
            }
            function retry(parent, previous, start) {
                add(parent,'small',previous ?
                    '仅用本楼正文和未处理的授权字段。确认发送后，有效的新建议会替换本批，保存仍需确认。' :
                    '仅用本楼正文和未处理的授权字段。另发一次请求，发送和保存均需确认。','muted');
                run(parent,'reanalyze','手动再分析本楼',async () => {
                    if (start?.disabled || start?.hidden || running || pending && pending !== previous) return;
                    if (start) start.disabled = true;
                    const old = work.review;
                    if (old) old.inert = true;
                    try {
                        const current = () => {
                            check();
                            if ((pending ?? null) !== previous || previous && currentJob() !== previous)
                                throw Error('待核对的建议已改变，请重新打开。');
                        };
                        current();
                        const source = sourceOf(ctx.host.timeline());
                        // Only a validated replacement survives closing the editor.
                        // The model request itself always belongs to this view.
                        const tx = await ctx.analysis.reopen(saved.id,ctx.signal);
                        current();
                        const job = { source, tx, includeUser:false, authorization:saved.id,
                            limit:saved.limit === undefined ? defaultAutoLimit : saved.limit };
                        const assertActive = () => { current(); requireCandidate(job); };
                        assertActive();
                        const fields = fieldsOf(tx).flatMap(f=>{
                            const row = saved.fields.find(r=>r.key === f.key && r.owner === f.owner &&
                                r.id === f.id && r.title === f.title);
                            if (!row || f.manualOnly || f.applied || !['read','review','auto'].includes(row.mode)) return [];
                            if (ctx.analysis.permitted(f.owner,f) !== true)
                                throw Error('授权字段已变化，请先重新核对授权。');
                            return [{...f,mode:row.mode === 'auto' ? 'review' : row.mode}];
                        });
                        if (!fields.some(f=>f.mode === 'review'))
                            throw Error('没有本楼可核对的授权字段。已处理的字段请在历史中查看或撤销。');
                        const verify = async () => { assertActive(); await tx.verify(); assertActive(); };
                        const prompt = requestFor(source,fields);
                        await verify();
                        const text = await ctx.host.generate(prompt,{signal,assertActive,verify,inputOnly:true});
                        await verify();
                        const events = evaluate(text,source,fields,tx);
                        if (!events.length) {
                            if (previous) return notice('没有新变化，原建议和勾选已保留。');
                            work.overview.hidden = start.hidden = true;
                            review(area,{source,tx,events},ui,draw,draw);
                            return;
                        }
                        tx.validate(selectedActions(events).commands);
                        assertActive();
                        pending = { ...job,events };
                        status = '再分析得到 ' + events.length + ' 个变化，尚未保存。';
                        announce();
                        draw();
                    } finally {
                        if (start) start.disabled = false;
                        if (old) old.inert = false;
                    }
                },'primary');
            }
            if (automatic) {
                add(area, 'h3', saved?.paused ? '本聊天的自动分析已暂停' : saved ? '本聊天已授权自动分析' : '本聊天尚未授权');
                enableStatus(area);
                if (saved?.paused) add(area, 'p', saved.paused, 'notice error');
                add(area, 'p', '同次生成随正文返回变化，不另发请求。独立分析在新回复完成后另发一次请求，可能产生费用。');
                if (saved) {
                    add(area,'strong','当前方式 · '+method,'','current-delivery');
                    add(area,'p',saved.limit === undefined ? '旧授权没有设置上限，当前按每次 ' + defaultAutoLimit +
                        ' 字符执行。调整请重新授权。' : saved.limit === null ? '已授权按连接上下文发送，不另设字符上限。' :
                        '已授权上限 · 每次 ' + saved.limit + ' 字符。','muted','auto-current');
                    add(area, 'p', saved.route + ' · ' + saved.fields.length + ' 个字段' +
                        (saved.delivery === 'inline' ? '' : saved.includeUser ? ' · 带入相邻用户输入' : ' · 仅正文'));
                    const scope = add(area, 'details', '', 'stack', 'auto-fields');
                    add(scope, 'summary', '已授权字段 · ' + saved.fields.length);
                    for (const field of saved.fields) add(scope, 'small', field.title + ' · ' + title(field.mode), 'muted');
                    run(area, 'off', '撤销本聊天授权', async () => {
                        await ctx.analysis.disable();
                        check();
                        pending = null;
                        status = '';
                        announce();
                        drop('view');
                        draw();
                        sessions.get(tab)?.notice('已撤销，不会再发起自动分析。');
                    });
                }
                add(area, 'p', '只自动保存明确授权且符合条件的状态栏字段。一批中有任何一项需要核对，整批交给你确认。', 'muted');
            } else {
                const existed = !!pending;
                const job = currentJob();
                if (status) notice(status,existed && !job);
                if (job) {
                    work.verify = () => {
                        if (currentJob() !== job) throw Error('本批建议已失效。');
                    };
                    const clear = text => {
                        if (pending !== job) return;
                        pending = null;
                        status = '';
                        announce();
                        refresh?.();
                        if (text) sessions.get('view')?.notice(text);
                    };
                    const verify = () => {
                        check();
                        if (currentJob() !== job) {
                            refresh?.();
                            announce();
                            throw Error('本批建议已失效。');
                        }
                    };
                    add(area,'small','当前方式 · '+method,'muted','view-delivery');
                    if (saved && !saved.paused) retry(area,job);
                    work.review = review(area, { ...job, verify }, ui, clear, clear);
                    return;
                }
                const overview = add(area, 'section', '', 'panel stack', 'summary');
                try {
                    const source = sourceOf(ctx.host.timeline());
                    add(overview, 'strong', '第 ' + source.floor + ' 楼 · 当前回复');
                    const text = source.reply.trim();
                    add(overview, 'p', text.length > 130 ? text.slice(0, 130) + '…' : text, '', 'excerpt');
                } catch (error) {
                    add(overview, 'strong', '核对当前回复');
                    add(overview, 'p', error.message, 'muted');
                }
                if (saved) add(overview,'small','当前方式 · '+method+
                    (saved.paused ? '（已暂停）' : ' · '+saved.fields.length+' 个字段'),'muted','view-delivery');
                else enableStatus(overview);
                work.overview = overview;
                if (running) return;
            }
            const start = run(area, 'start', automatic ? '选择自动分析范围' : '选择本楼资料', async () => {
                const tx = await ctx.batch.open({ signal });
                check();
                if (!tx) return;
                work.verify = () => tx.assertActive();
                // Grant future replies independently of this floor's receipts.
                const fields = automatic ? fieldsOf(tx).filter(f=>!f.manualOnly).map(f=>({...f,applied:false})) : fieldsOf(tx);
                if (!fields.length) throw Error('没有可建议修改的字段。请先保存资料，或在人物与世界面板中开启建议权限。');
                start.hidden = true;
                if (work.overview) work.overview.hidden = true;
                if (work.shortcut) work.shortcut.hidden = true;
                const pane = add(area, 'div', '', 'panel stack');
                add(pane, 'strong', tx.label + ' · 版本 ' + tx.version);
                if (!automatic) {
                    const source = sourceOf(ctx.host.timeline());
                    const detail = add(pane, 'details');
                    add(detail, 'summary', '查看这条回复');
                    add(detail, 'p', source.reply);
                }
                const template = automatic ? null : ctx.preferences?.read();
                const initial = !automatic && template?.value?.manual ? template.value.manual : saved;
                let delivery;
                if (automatic) {
                    delivery = add(add(pane,'label','分析方式','field'),'select',undefined,'','delivery');
                    add(delivery,'option','同次生成 · 随正文返回').value='inline';
                    add(delivery,'option','独立分析 · 另发一次请求').value='separate';
                    delivery.value = saved && saved.delivery !== 'inline' ? 'separate' : 'inline';
                }
                const include = flag(pane, 'input', '包含紧邻本楼的用户输入', !!initial?.includeUser);
                const picker = { automatic, initial, delivery, analysis:ctx.analysis };
                const choices = fieldSelector(pane, fields, ui, picker);
                const readBudget = automatic && automaticBudget(pane,ui,ctx.host,saved,include,choices,picker,ctx.analysis);
                const actions = add(pane, 'div', '', 'row');
                pane.insertBefore(actions, picker.groups);
                run(actions, 'reset', '重新选择', () => draw(), 'quiet');
                if (automatic) {
                    run(actions, 'authorize', '核对授权范围', async () => {
                        const enabled = await ctx.analysis.enable(readBudget(), tx, signal);
                        check();
                        if (enabled === false) return notice('已取消，原授权范围和上限未改变。');
                        draw();
                    }, 'primary');
                    return;
                }
                const ensureActive = () => { check(); tx.assertActive(); };
                const controls = manualOptions(pane,ui,{
                    fields, host:ctx.host, initial, check:ensureActive, changed:()=>refreshManual(),
                });
                const statusRules = fields.some(f => f.owner === 'amin.status' && !f.applied) ?
                    statusRulePicker(pane,tx,choices,ui,ensureActive,()=>refreshManual()) : undefined;
                const rangeArea = ctx.rangePresets && add(pane,'div','','stack');
                if (rangeArea) pane.insertBefore(rangeArea, picker.groups);
                if (template) {
                    run(actions, 'template', '记住本聊天选项', async () => {
                        tx.assertActive();
                        const items = choices().map(({ key, mode }) => ({ key, mode }));
                        if (items.length > 120) throw Error('请减少选中的字段。');
                        const options = controls.options();
                        if (!validLimit(options.limit))
                            throw Error('资料上限须为 1000 到 1000000 之间的整数。');
                        await ctx.preferences.write({ ...template.value,
                            manual: { includeUser: include.checked, fields: items, options } }, template.version);
                        check();
                        draw();
                        sessions.get(tab)?.notice('已记住手动核对选项和字段标识，不保存参考正文或授权自动分析。');
                    }, 'quiet');
                }
                let reference = null, refMessage, referenceEpoch = 0;
                if (ctx.references?.available()) {
                    const row = add(pane, 'div', '', 'row');
                    refMessage = add(pane, 'small', '可另选本楼参考，包括已登记的骰点。参考项只读。', 'muted');
                    run(row, 'reference', '带入本次参考', async () => {
                        const epoch = ++referenceEpoch;
                        const chosen = await ctx.references.pick({ signal });
                        check();
                        tx.assertActive();
                        if (!chosen || epoch !== referenceEpoch) return;
                        reference = chosen;
                        refreshManual();
                        refMessage.textContent = '仅下次核对使用 · ' + chosen.items.map(r => r.title).join('、');
                    });
                    run(row, 'forget', '移除参考', () => {
                        referenceEpoch++;
                        reference = null;
                        refreshManual();
                        refMessage.textContent = '已移除本次参考。';
                    }, 'quiet');
                }
                const more = add(pane, 'details', '', 'stack');
                add(more, 'summary', '本次补充说明或粘贴分析结果');
                add(more, 'small', '补充说明只用于这次请求。也可以先查看提示，再粘贴完整 JSON 进行离线核对。', 'muted');
                const extra = add(more, 'textarea', '', '', 'extra');
                extra.maxLength = 2000;
                extra.placeholder = '例如只核实这次出行的变化';
                const promptView = add(more, 'pre', '', '', 'prompt');
                promptView.style.whiteSpace = 'pre-wrap';
                promptView.style.overflowWrap = 'anywhere';
                const raw = add(more, 'details', '', 'stack', 'raw');
                raw.hidden = true;
                add(raw, 'summary', '上一次未通过的原始结果');
                const rawView = add(raw, 'pre');
                rawView.style.whiteSpace = 'pre-wrap';
                rawView.style.overflowWrap = 'anywhere';
                add(more, 'small', '粘贴或修改下方 JSON，仅在本页核对。更换字段后需重新检查编号。', 'muted');
                const pasted = add(more, 'textarea', '', '', 'json');
                pasted.placeholder = '{"events":[]}';
                function calculate() {
                    ensureActive();
                    reference?.assertActive();
                    const source = sourceOf(ctx.host.timeline(),include.checked);
                    const options = controls.read();
                    const rules = statusRules?.read();
                    const plan = planRequest(source,fields,choices(),{ ...options, extra:extra.value, references:reference?.items,
                        statusRules:rules?.rows });
                    return { ...plan, source, world:options.world, rulesTicket:rules };
                }
                function prepare() {
                    const plan = calculate();
                    if (plan.issues.length) throw Error(plan.issues.join(' '));
                    return plan;
                }
                const binding = (plan=calculate()) => JSON.stringify([plan.fields.map(field => [field.key, field.mode]),plan.rulesTicket?.identity]);
                const stamp = plan => JSON.stringify([binding(plan),plan.source,plan.prompt,plan.materials,plan.world,plan.preset]);
                const mismatch = add(more, 'small', '', 'notice error', 'mismatch');
                mismatch.hidden = true;
                const fallback = add(more,'textarea','','','copy-text');
                fallback.readOnly = fallback.hidden = true;
                let inputBinding, previous, originalCheck;
                function refreshManual() {
                    let current, identity;
                    try {
                        const plan = calculate();
                        controls.display(plan);
                        current = binding(plan);
                        identity = stamp(plan);
                    } catch (error) { controls.display(error); }
                    if (identity !== previous || !identity) {
                        promptView.textContent = fallback.value = '';
                        fallback.hidden = true;
                    }
                    previous = identity;
                    mismatch.hidden = !pasted.value.trim() || inputBinding === current;
                    mismatch.textContent = mismatch.hidden ? '' : '选择已更改。请还原原选项，或清空后按新的字段编号重新粘贴。';
                }
                picker.changed = include.onchange = extra.oninput = refreshManual;
                refreshManual();
                pasted.oninput = () => {
                    if (!pasted.value.trim()) inputBinding = originalCheck = undefined;
                    else { try { inputBinding ??= binding(); } catch { inputBinding = 'invalid'; } }
                    refreshManual();
                };
                async function verifySources(current,world,guard) {
                    guard();
                    await tx.verify();
                    await current?.verify();
                    await verifyWorld(ctx.host,world,guard);
                    guard();
                }
                async function checkedPlan() {
                    const plan = prepare(), current = reference, identity = stamp(plan);
                    if (!current && !plan.world.length && !plan.rulesTicket) return plan;
                    await verifySources(current,plan.world,()=>{
                        if (reference !== current || stamp(prepare()) !== identity) throw Error('资料范围已变化，请重新核对。');
                    });
                    return plan;
                }
                const copyBar = add(more,'div','','row');
                const booksText = plan => plan.materials?.books ? '预设世界书块\n' + plan.materials.books + '\n本次要求\n' : '';
                run(copyBar, 'preview', '查看本次提示', async () => {
                    const plan = await checkedPlan();
                    promptView.textContent = plan.total + ' 字符（不含模型预设自带文字）\n' + booksText(plan) + plan.prompt;
                });
                for (const [key,label] of [['prompt','本次提示'],['rules','规则'],['data','资料']]) {
                    run(copyBar,'copy-'+key,'复制'+label,async()=>{
                        const plan = await checkedPlan();
                        await copyPreview(fallback,(key === 'rules' ? '' : booksText(plan)) + plan[key],notice);
                    },'quiet');
                }
                let analyzing = false;
                if (rangeArea) mountRangePresets(rangeArea,ui,ctx.rangePresets,{
                    signal, fields, verify:()=>tx.verify(),
                    check() {
                        ensureActive();
                        if (analyzing || pane.hidden) throw Error('请先结束当前分析再使用模板。');
                    },
                    capture:()=>({includeUser:include.checked,choices:choices(),options:controls.options()}),
                    apply(item) {
                        if (pasted.value.trim()) throw Error('请先核对或清空粘贴的结果，再替换范围。');
                        referenceEpoch++;
                        reference = null;
                        if (refMessage) refMessage.textContent = '套用模板后请重新选择本次参考。';
                        statusRules?.clear();
                        controls.loadRange(item.options);
                        include.checked = item.includeUser;
                        extra.value = item.extra ?? '';
                        more.open = !!item.extra;
                        inputBinding = originalCheck = undefined;
                        rawView.textContent = '';
                        raw.hidden = true;
                        picker.loadModes(item.modes);
                    },
                });
                async function analyze(manual, partial = false) {
                    if (analyzing) return;
                    if (manual && inputBinding && inputBinding !== binding()) {
                        throw Error('选中的字段和粘贴时不同，无法沿用原编号。请重新核对。');
                    }
                    const plan = prepare(), identity = stamp(plan);
                    const { source, fields, prompt, world, materials } = plan;
                    const job = new AbortController(), stop = () => job.abort();
                    signal.addEventListener('abort', stop, { once: true });
                    const current = reference;
                    const checkJob = () => {
                        check();
                        if (job.signal.aborted || reference !== current || stamp(prepare()) !== identity)
                            throw Error('资料范围已变化或操作已取消，请重新核对。');
                    };
                    const prior = manual ? originalCheck : null;
                    const verify = async () => {
                        await prior?.();
                        await verifySources(current,world,checkJob);
                    };
                    analyzing = true;
                    abort.hidden = manual;
                    abort.onclick = stop;
                    try {
                        await verify();
                        notice(manual ? '正在核对粘贴的结果…' : '正在单独核对本楼，正文保持不变。');
                        const text = manual ? pasted.value : await ctx.host.generate(prompt,
                            { signal: job.signal, assertActive: checkJob, verify, materials });
                        check();
                        await verify();
                        let events, recovery;
                        try {
                            if (partial) {
                                recovery = recoverEvents(text, source, fields, tx);
                                events = recovery.events;
                            } else events = evaluate(text, source, fields, tx);
                        }
                        catch (error) {
                            if (!manual && typeof text === 'string' && text.length <= 120000) {
                                pasted.value = text;
                                inputBinding = binding();
                                originalCheck = () => verifySources(current,world,()=>{
                                    ensureActive();
                                    plan.rulesTicket?.verify();
                                });
                                refreshManual();
                                raw.hidden = false;
                                rawView.textContent = text;
                                more.open = true;
                            }
                            throw error;
                        }
                        pane.hidden = true;
                        const finish = text => {
                            if (signal.aborted) return;
                            status = '';
                            draw();
                            if (text) sessions.get(tab)?.notice(text);
                        };
                        review(area, { source, tx, events, recovery,
                            back() { pane.hidden=false; more.open=true; notice('已返回，未保存。'); },
                            async verify() {
                                await prior?.();
                                await verifySources(current,world,()=>{
                                    ensureActive();
                                    plan.rulesTicket?.verify();
                                });
                            },
                        }, ui, finish, finish);
                        notice('');
                    } catch (error) {
                        go.textContent = '重试分析';
                        throw error;
                    } finally {
                        signal.removeEventListener('abort', stop);
                        if (plan.rulesTicket) statusRules.clear();
                        if (current && reference === current) {
                            reference = null;
                            refMessage.textContent = '本次参考已结束，再次分析需要重新选择。';
                        }
                        if (world.length && JSON.stringify(controls.books.read()) === JSON.stringify(world))
                            controls.books.clear();
                        refreshManual();
                        analyzing = false;
                        abort.hidden = true;
                    }
                }
                run(more, 'paste', '核对粘贴结果', () => analyze(true));
                run(more, 'recover', '只核对完整事件', () => analyze(true,true), 'quiet');
                add(more,'small','结果被截断或部分事件有误时可单独取回完整事件。不会补写残缺内容或自动勾选。','muted');
                const go = run(actions, 'analyze', '分析本楼', () => analyze(false), 'primary');
                actions.prepend(go);
                const abort = add(actions, 'button', '停止等待', '', 'cancel');
                abort.type = 'button';
                abort.hidden = true;
            }, 'primary');
            if (!automatic && saved && !saved.paused) retry(work.overview,null,start);
        }
        refresh = () => { if (tab === 'view') draw(); else drop('view'); };
        function close() {
            if (closeView !== close) return;
            closeView=null;
            for (const key of sessions.keys()) drop(key);
            refresh = null;
            viewSignal?.removeEventListener('abort', close);
            ctx.signal.removeEventListener('abort',close);
            page.remove();
        }
        viewSignal?.addEventListener('abort', close, { once: true });
        ctx.signal.addEventListener('abort',close,{once:true});
        nav = ctx.pages?.(page, { prefix: 'linkage', label: '联动', initial: 'view', tabs, onChange: switchTo });
        if (!nav) {
            const bar = root.ownerDocument.createElement('div');
            bar.className = 'row';
            page.prepend(bar);
            buttons = tabs.map(({ key, label }) => {
                const button = root.ownerDocument.createElement('button');
                button.type = 'button';
                button.textContent = label;
                button.dataset.testid = 'link-' + (key === 'view' ? 'manual' : key);
                button.onclick = () => switchTo(key);
                bar.append(button);
                return button;
            });
        }
        if (nav && (pending || action === 'review')) nav.select('view');
        if (!tab) switchTo(nav?.current ?? 'view');
        return close;
    }
    return { mount, afterReply, inlinePrompt, suggestions, dispose() { disposed=true; pending = null; closeView?.(); } };
}
