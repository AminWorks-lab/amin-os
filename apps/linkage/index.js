import { fieldsOf, requestFor, sourceOf, evaluate, selectedActions, literalStatus } from './analysis.js';
import { mountGeneration } from './generation.js';

function elements(root) {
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
            if (button.disabled || !root.contains(button)) return;
            button.disabled = true;
            Promise.resolve().then(callback).catch(error => {
                if (root.contains(button)) notice(error.message, true);
            }).finally(() => { button.disabled = false; });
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
    message.setAttribute('role', 'status');
    function notice(text, bad = false) {
        message.textContent = text;
        message.classList.toggle('error', bad);
    }
    return { add, run, flag, notice };
}

const title = mode => ({ read: '只作参考', review: '每次核对', auto: '明确赋值时自动', skip: '不提供' }[mode]);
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
    const selected = new Map(), panels = new Map(), cards = new Map();
    function stats() {
        const needle = filter.value.toLocaleLowerCase().trim();
        let visible = 0, count = 0, chars = 0, hidden = 0;
        const open = new Set();
        for (const [field, select] of selected) {
            const card = cards.get(field);
            card.hidden = ![field.name, field.title, field.value].some(s => s.toLocaleLowerCase().includes(needle));
            if (!card.hidden) { open.add(field.owner); visible++; }
            if (select.disabled || select.value === 'skip') continue;
            if (card.hidden) hidden++;
            count++;
            chars += field.value.length + field.title.length;
        }
        for (const [owner, panel] of panels) {
            panel.hidden = !open.has(owner);
            if (needle && !panel.hidden) panel.open = true;
        }
        summary.textContent = '显示 ' + visible + ' 项，选中 ' + count + '/120 · 字段内容 ' + chars + ' 字符' +
            (hidden ? '，其中有 ' + hidden + ' 个已选字段被筛选隐藏' : '') +
            (count > 120 || chars > 78000 ? '。范围过大，请减少选材。' : '。实际提示还包括正文及格式说明。');
        options.changed?.();
    }
    filter.oninput = stats;
    for (const [i, field] of fields.entries()) {
        if (!panels.has(field.owner)) {
            const section = add(fieldsBox, 'details', '', 'panel stack');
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
        if (automatic && field.owner === 'amin.status' && field.kind === 'number') modes.push('auto');
        for (const mode of modes) add(select, 'option', title(mode)).value = mode;
        const last = initial?.fields?.find(f => f.key === field.key && (f.title == null || f.title === field.title));
        const mode = !automatic && last?.mode === 'auto' ? 'review' : last?.mode;
        select.value = mode && modes.includes(mode) ? mode : 'skip';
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
    run(tools, 'all', '全部设为核对', () => change('review'));
    run(tools, 'none', '全部不提供', () => change('skip'), 'quiet');
    stats();
    return () => [...selected].filter(([, s]) => !s.disabled && s.value !== 'skip')
        .map(([field, select]) => ({ ...field, mode: select.value }));
}

function review(root, job, ui, commit, discard) {
    const { add, flag, run, notice } = ui;
    const { tx, events, source } = job;
    const box = add(root, 'section', '', 'panel stack', 'review');
    add(box, 'h3', tx.label + ' · 依据版本 ' + tx.version);
    if (!events.length) {
        add(box, 'p', '本次没有可确认的变化。正文和资料保持不变。');
        run(box, 'done', '返回', discard);
        return;
    }
    add(box, 'p', '同一事件的动作一起选择。取消勾选可以略过独立事件。', 'muted');
    for (const [i, event] of events.entries()) {
        const part = add(box, 'section', '', 'panel stack');
        const selected = flag(part, 'event-' + i, event.reason, event.selected);
        selected.onchange = () => { event.selected = selected.checked; refresh(); };
        add(part, 'div', '第 ' + source.floor + ' 楼 · ' + event.quote, 'muted');
        for (const row of event.descriptions) add(part, 'div', row);
    }
    const total = add(box, 'p', '', 'muted', 'totals');
    const actions = add(box, 'div', '', 'row');
    const apply = run(actions, 'save', '核对并保存', async () => {
        tx.assertActive();
        const { commands } = selectedActions(events);
        tx.validate(commands);
        if (await tx.commit(commands, '采纳第 ' + source.floor + ' 楼的剧情变化')) {
            commit();
            notice('所选事件已一起保存。可在任一进度应用中撤销。');
        }
    }, 'primary');
    run(actions, 'ignore', '忽略本批', discard, 'quiet');
    function refresh() {
        try {
            const { commands, balances } = selectedActions(events);
            total.textContent = '已选 ' + commands.length + ' 项变化' +
                (balances.length ? ' · 购入后余额 ' + balances.join('、') : '');
            apply.disabled = false;
        } catch (error) { total.textContent = error.message; apply.disabled = true; }
    }
    refresh();
}

// Only the lifetime of this chat and this candidate can retain a suggestion.
// A dismounted editor never writes an analysis result to another chat.
export function activate(ctx) {
    let pending, status = '', refresh, running = false;
    async function afterReply({ tx, fields, includeUser, request }) {
        if (running) return;
        running = true;
        try {
            status = '正在单独分析已完成的回复…';
            refresh?.();
            const source = sourceOf(ctx.host.timeline(), includeUser);
            const prompt = requestFor(source, fields);
            const output = await request(prompt);
            await tx.verify();
            const events = evaluate(output, source, fields, tx);
            if (literalStatus(source, fields, events) && tx.applyAutomatic) {
                await tx.applyAutomatic(selectedActions(events).commands);
                status = '已按授权更新本楼明确指定的数值，可在进度历史撤销。';
            } else {
                pending = events.length ? { source, tx, events } : null;
                status = pending ? '本楼有 ' + events.length + ' 个变化待核对，打开剧情联动查看。' : '本楼没有待核对的变化。';
            }
            ctx.notify(status);
        } catch (error) {
            status = '本楼分析未完成，正文已保留。' + error.message;
            if (!ctx.signal.aborted) ctx.notify(status);
        } finally { running = false; refresh?.(); }
    }
    function mount(root, { viewSignal } = {}) {
        const page = root.ownerDocument.createElement('div');
        root.append(page);
        page.className = 'stack';
        const tabs = root.ownerDocument.createElement('div');
        tabs.className = 'row';
        page.append(tabs);
        const ui = elements(page);
        const { add, run, flag, notice } = ui;
        const area = add(page, 'div', '', 'stack');
        let control, release, tab = 'manual';
        const labels = { manual: '核对本楼', initial: '联合建档', automatic: '自动分析' };
        const buttons = Object.entries(labels).map(([key, label]) => run(tabs, key, label, () => draw(key)));
        function draw(next = tab) {
            if (viewSignal?.aborted || ctx.signal.aborted) return;
            tab = next;
            control?.abort();
            release?.();
            release = null;
            control = new AbortController();
            const { signal } = control;
            const check = () => {
                ctx.assertActive();
                if (signal.aborted) throw Error('此页面已关闭。');
            };
            area.replaceChildren();
            buttons.forEach((b, i) => {
                const active = Object.keys(labels)[i] === tab;
                b.className = active ? 'primary' : '';
                b.setAttribute('aria-pressed', String(active));
            });
            notice('');
            if (tab === 'initial') {
                release = mountGeneration(area, { ctx, signal, notice });
                return;
            }
            const automatic = tab === 'automatic';
            const saved = ctx.analysis?.current();
            if (automatic) {
                add(area, 'h3', saved?.paused ? '本聊天的自动分析已暂停' : saved ? '本聊天已授权自动分析' : '本聊天尚未授权');
                if (saved?.paused) add(area, 'p', saved.paused, 'notice error');
                add(area, 'p', '只在酒馆完成新回复后发起一次独立请求，可能产生费用。切换候选、读档和普通编辑不会发起请求。');
                if (saved) {
                    add(area, 'p', saved.route + ' · ' + saved.fields.length + ' 个字段' +
                        (saved.includeUser ? ' · 带入相邻用户输入' : ' · 仅正文'));
                    for (const field of saved.fields) add(area, 'small', field.title + ' · ' + title(field.mode), 'muted');
                    run(area, 'off', '撤销本聊天授权', async () => {
                        await ctx.analysis.disable();
                        pending = null;
                        status = '';
                        draw();
                        notice('已撤销，不会再发起自动分析。');
                    });
                }
                add(area, 'p', '默认由你确认所有变化。只有单条完整回复恰好为“组名 · 字段名=数值”，且这个状态数值已逐项授权，才允许自动保存。', 'muted');
            } else {
                if (status) notice(status);
                if (pending) {
                    try { pending.tx.assertActive(); }
                    catch { pending = null; status = ''; notice('资料已变化，之前的建议已失效。', true); }
                }
                if (pending) {
                    const clear = () => { pending = null; status = ''; draw(); };
                    review(area, pending, ui, clear, clear);
                    return;
                }
                add(area, 'h3', '从完成的回复中核对事实');
                add(area, 'p', '挑选本次需要的字段，查看依据和改动，再决定是否一起保存。不会重写聊天。');
                if (running) return;
            }
            const start = run(area, 'start', automatic ? '选择自动分析范围' : '选择本楼资料', async () => {
                const tx = await ctx.batch.open({ signal });
                check();
                if (!tx) return;
                const fields = fieldsOf(tx);
                if (!fields.length) throw Error('没有可建议修改的字段。请先保存资料，或在人物与世界面板中开启建议权限。');
                start.hidden = true;
                const pane = add(area, 'div', '', 'panel stack');
                add(pane, 'strong', tx.label + ' · 版本 ' + tx.version);
                if (!automatic) {
                    const source = sourceOf(ctx.host.timeline());
                    const detail = add(pane, 'details');
                    add(detail, 'summary', '查看这条回复');
                    add(detail, 'p', source.reply);
                }
                const template = ctx.preferences?.read();
                const initial = !automatic && template?.value?.manual ? template.value.manual : saved;
                const include = flag(pane, 'input', '包含紧邻本楼的用户输入', !!initial?.includeUser);
                const picker = { automatic, initial };
                const choices = fieldSelector(pane, fields, ui, picker);
                const actions = add(pane, 'div', '', 'row');
                run(actions, 'reset', '重新选择', () => draw(), 'quiet');
                if (automatic) {
                    run(actions, 'authorize', '核对授权范围', async () => {
                        await ctx.analysis.enable({ fields: choices(), includeUser: include.checked }, tx, signal);
                        check();
                        draw();
                    }, 'primary');
                    return;
                }
                if (template) {
                    run(actions, 'template', '记住本聊天选项', async () => {
                        tx.assertActive();
                        const items = choices().map(({ key, mode }) => ({ key, mode }));
                        if (items.length > 120) throw Error('请减少选中的字段。');
                        await ctx.preferences.write({ ...template.value,
                            manual: { includeUser: include.checked, fields: items } }, template.version);
                        check();
                        draw();
                        notice('已记住手动核对选项。只记字段标识，不会发送内容或授权自动分析。');
                    }, 'quiet');
                }
                let reference = null, refMessage;
                if (ctx.references?.available()) {
                    const row = add(pane, 'div', '', 'row');
                    refMessage = add(pane, 'small', '可另选本楼参考，包括已登记的骰点。参考项只读。', 'muted');
                    run(row, 'reference', '带入本次参考', async () => {
                        const chosen = await ctx.references.pick({ signal });
                        check();
                        tx.assertActive();
                        if (!chosen) return;
                        reference = chosen;
                        promptView.textContent = '';
                        refMessage.textContent = '仅下次核对使用 · ' + chosen.items.map(r => r.title).join('、');
                    });
                    run(row, 'forget', '移除参考', () => {
                        reference = null;
                        promptView.textContent = '';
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
                const binding = () => JSON.stringify(choices().map(field => [field.key, field.mode]));
                const mismatch = add(more, 'small', '', 'notice error', 'mismatch');
                mismatch.hidden = true;
                let inputBinding, previous = binding();
                const checkBinding = () => {
                    const current = binding();
                    if (current !== previous) promptView.textContent = '';
                    previous = current;
                    mismatch.hidden = !pasted.value.trim() || inputBinding === current;
                    mismatch.textContent = mismatch.hidden ? '' : '选择已更改。请还原原选项，或清空后按新的字段编号重新粘贴。';
                };
                picker.changed = checkBinding;
                pasted.oninput = () => {
                    if (!pasted.value.trim()) inputBinding = undefined;
                    else inputBinding ??= binding();
                    checkBinding();
                };
                include.onchange = extra.oninput = () => { promptView.textContent = ''; };
                function prepare() {
                    tx.assertActive();
                    const source = sourceOf(ctx.host.timeline(), include.checked);
                    reference?.assertActive();
                    const fields = choices(), prompt = requestFor(source, fields,
                        { extra: extra.value, references: reference?.items });
                    return { fields, source, prompt };
                }
                run(more, 'preview', '查看本次提示', () => {
                    const { prompt } = prepare();
                    promptView.textContent = prompt.length + ' 字符（不含模型预设）\n' + prompt;
                });
                let analyzing = false;
                async function analyze(manual) {
                    if (analyzing) return;
                    if (manual && inputBinding && inputBinding !== binding()) {
                        throw Error('选中的字段和粘贴时不同，无法沿用原编号。请重新核对。');
                    }
                    const { source, fields, prompt } = prepare();
                    const job = new AbortController(), stop = () => job.abort();
                    signal.addEventListener('abort', stop, { once: true });
                    const current = reference;
                    const checkJob = () => {
                        check();
                        if (job.signal.aborted || reference !== current || prepare().prompt !== prompt)
                            throw Error('资料范围已变化或操作已取消，请重新核对。');
                    };
                    const verify = async () => {
                        checkJob();
                        await tx.verify();
                        await current?.verify();
                        checkJob();
                    };
                    analyzing = true;
                    abort.hidden = manual;
                    abort.onclick = stop;
                    try {
                        await verify();
                        notice(manual ? '正在核对粘贴的结果…' : '正在单独核对本楼，正文保持不变。');
                        const text = manual ? pasted.value : await ctx.host.generate(prompt,
                            { signal: job.signal, assertActive: tx.assertActive, verify });
                        check();
                        await verify();
                        let events;
                        try { events = evaluate(text, source, fields, tx); }
                        catch (error) {
                            if (!manual && typeof text === 'string' && text.length <= 120000) {
                                pasted.value = text;
                                inputBinding = binding();
                                checkBinding();
                                raw.hidden = false;
                                rawView.textContent = text;
                                more.open = true;
                            }
                            throw error;
                        }
                        pane.hidden = true;
                        const finish = () => { status = ''; draw(); };
                        review(area, { source, tx, events }, ui, finish, finish);
                        notice('');
                    } catch (error) {
                        go.textContent = '重试分析';
                        throw error;
                    } finally {
                        signal.removeEventListener('abort', stop);
                        if (current && reference === current) {
                            reference = null;
                            refMessage.textContent = '本次参考已结束，再次分析需要重新选择。';
                            promptView.textContent = '';
                        }
                        analyzing = false;
                        abort.hidden = true;
                    }
                }
                run(more, 'paste', '核对粘贴结果', () => analyze(true));
                const go = run(actions, 'analyze', '分析本楼', () => analyze(false), 'primary');
                const abort = add(actions, 'button', '停止等待', '', 'cancel');
                abort.type = 'button';
                abort.hidden = true;
            }, 'primary');
        }
        refresh = () => { if (tab === 'manual') draw(); };
        function close() {
            control?.abort();
            release?.();
            refresh = null;
            viewSignal?.removeEventListener('abort', close);
            page.remove();
        }
        viewSignal?.addEventListener('abort', close, { once: true });
        draw();
        return close;
    }
    return { mount, afterReply, dispose() { pending = null; refresh = null; } };
}
