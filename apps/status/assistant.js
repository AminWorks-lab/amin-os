import { describe, types, asText, valueError } from './model.js';
import { applyTemplate } from './templates.js';
import { mountBooks } from './books.js';
import { mountMaterials } from './materials.js';
import { applySuggestions, buildPrompt, explain, parseSuggestion, selectedFields } from './suggestions.js';

export function mountAssistant({ section, add, button, control, check, bind, show, selectText,
    host = {}, references, floor, data, value, saved, active, confirm, newId, apply, signal, notice, generator }) {
    let selected, recent, characters, personas, task, round = 0;
    const choices = new Map();
    const root = generator ? add(generator, 'div', 'stack status-generator', 'assistant') : section('手动生成与更新', 'assistant');
    const context = section('场景、关系与其他资料', 'context', generator ? root : undefined);
    add(context, 'p', 'muted', '', '按需查看位置、行政归属、时间、天气或关系。只显示本次选取的资料，不写入状态。');
    const summary = add(context, 'div', 'stack');
    if (references?.pick) {
        button(context, generator ? '为本次生成选取资料' : '选取已存资料', 'pick', async () => {
            invalidate();
            const token = round;
            const pick = await references.pick({ floor, signal });
            if (!active() || token !== round || !pick) return;
            pick.assertActive();
            selected = pick;
            summary.replaceChildren();
            const opened = new Set();
            for (const [i, item] of pick.items.entries()) {
                show(summary, item.title + '\n' + item.text);
                if (!pick.open || !item.owner || opened.has(item.owner)) continue;
                opened.add(item.owner);
                button(summary, '打开来源 · ' + item.title, 'open-' + i, async () => {
                    await pick.verify();
                    if (!active() || pick !== selected) return;
                    pick.assertActive();
                    await pick.open(item.owner);
                }, 'quiet');
            }
            include.checked = !!generator && !!pick.items.length;
        });
        button(context, '清除参考', 'clear', clearReferences, 'quiet');
    } else add(context, 'span', 'muted', '', '未启用资料选择。');

    if (!generator) add(root, 'p', 'muted', '', '仅使用本次填写和勾选的内容，请先核对发送预览。结果进入草稿后仍需保存。');
    const mode = control(root, '任务', 'mode', 'select', [
        ['update', '按剧情更新已存字段'], ['fill', '补充缺少的分组和字段'], ['replace', '重新建档'],
    ]);
    if (!saved.groups.length) {
        mode.value = 'fill';
        if (generator) mode.parentElement.hidden = true;
    }
    const custom = generator ? section('称呼、人设补充和类型设置', 'custom', root) : root;
    const role = control(custom, '角色名称 · 匹配专属规则', 'role');
    const roleChoices = add(custom, 'div', 'stack');
    let roleTyped = false, userTyped = false;
    function renderRoles() {
        roleChoices.replaceChildren();
        const roles = [...new Set(data.rules.map(row => row.role).filter(Boolean))];
        if (!roles.length) return;
        const pick = control(roleChoices, '套用已有角色规则 · 仅填角色名', 'role-pick', 'select',
            [['', '选择角色'], ['common', '清空角色名，只用通用规则'], ...roles.map((name, i) => [String(i), name])]);
        bind(pick, 'onchange', () => {
            if (!pick.value) return;
            invalidate();
            roleTyped = true;
            role.value = pick.value === 'common' ? '' : roles[Number(pick.value)];
            pick.value = '';
        });
    }
    renderRoles();
    const user = control(custom, '用户称呼', 'user');
    const persona = control(custom, '手填人设补充（选填）', 'persona', 'textarea');
    const instructions = control(root, '本次要求（选填）', 'instructions', 'textarea');
    if (generator) instructions.rows = 2;
    const include = check(generator ? context : root, '附上选取的应用资料', 'include');
    include.disabled = !references?.pick;
    const allow = check(custom, '允许本次更新提出类型变更，应用前逐项核对', 'allow-type');
    bind(role, 'oninput', () => { roleTyped = true; invalidate(); });
    bind(user, 'oninput', () => { userTyped = true; invalidate(); });
    for (const node of [persona, instructions]) bind(node, 'oninput', invalidate);
    const choiceArea = generator && add(root, 'div', 'stack status-options');
    const defaults = generator && host.statusContext && mountMaterials({
        root: choiceArea, host, add, button, check, control, bind, show, active, floor, invalidate,
        names(character, persona) {
            if (!roleTyped) role.value = character;
            if (!userTyped) user.value = persona;
        },
    });
    const latest = generator && saved.groups.length && host.recent && check(choiceArea,
        '附上最新一条发言', 'include-latest');
    if (latest) bind(latest, 'onchange', () => {
        invalidate();
        const row = recent?.boxes.at(-1);
        if (row) row.node.checked = latest.checked;
    });
    for (const node of [include, allow, mode]) bind(node, 'onchange', invalidate);

    function pickRows(kind, id, title, load, render) {
        const area = section(title, id, root);
        const shortcuts = add(area, 'div', 'row');
        const rows = add(area, 'div', 'stack');
        async function loadRows(last = 0, firstLook = false) {
            if (!firstLook) invalidate();
            const token = round;
            const items = await load();
            if (!active() || token !== round) return;
            rows.replaceChildren();
            if (!items.length) add(rows, 'span', 'muted', '', '暂无资料。');
            const boxes = items.map((item, i) => {
                const label = render(item, i, items.length);
                const node = check(rows, label, id + '-' + i);
                if (last) node.checked = i >= items.length - last;
                if (kind === 'character') button(rows, '用此名称匹配角色规则', id + '-name-' + i, () => {
                    invalidate();
                    role.value = item.title;
                }, 'quiet');
                const detail = add(rows, 'details');
                add(detail, 'summary', '', '', '查看原文');
                show(detail, item.text);
                bind(node, 'onchange', () => {
                    invalidate();
                    if (kind === 'recent' && latest && i === items.length - 1) latest.checked = node.checked;
                });
                return { node, label, text: item.text };
            });
            const source = { items, boxes, load, kind };
            if (kind === 'recent') {
                if (latest && boxes.length) {
                    if (!last && latest.checked) boxes.at(-1).node.checked = true;
                    latest.checked = boxes.at(-1).node.checked;
                }
                recent = source;
            }
            else if (kind === 'persona') personas = source;
            else characters = source;
        }
        button(shortcuts, generator ? '重读' : '载入并挑选', id + '-load', () => loadRows());
        if (generator) {
            const panel = area.parentElement;
            bind(panel, 'ontoggle', () => {
                if (panel.open && !rows.childElementCount) return loadRows(0, true);
            });
        }
        if (kind === 'recent') {
            for (const n of [1, 3, 20]) button(shortcuts, '选最近 ' + n + ' 条', 'recent-last-' + n, () => loadRows(n), 'quiet');
            button(shortcuts, '清空发言选择', 'recent-none', () => {
                invalidate();
                if (latest) latest.checked = false;
                for (const { node } of recent?.boxes ?? []) node.checked = false;
            }, 'quiet');
        }
    }
    if (host.recent) pickRows('recent', 'recent', '选择近 20 条发言', () => host.recent(20, floor?.index),
        (item, i, n) => '倒数第 ' + (n - i) + ' 条 · ' + (item.name || (item.isUser ? '本人' : '角色')));
    if (!defaults && host.listSources) pickRows('character', 'character', '选择角色卡原文', () => host.listSources('character'),
        item => item.title + ' · ' + item.source);
    if (!defaults && host.listSources) pickRows('persona', 'identity', '选取酒馆用户人设 · 仅本次请求', () => host.listSources('persona'),
        item => item.title + ' · ' + item.source);
    const books = host.listSourceBooks && host.listSources ? mountBooks({
        root, host, section, add, button, control, check, bind, show, active, invalidate, floor, extraOnly: !!defaults,
    }) : null;

    const fields = section('已存字段 · 选取作为参考或更新目标', 'source', choiceArea || root);
    let firstFields = true;
    function fieldCount() {
        if (!generator) return;
        const heading = fields.parentElement.querySelector('summary');
        const total = [...choices.values()].filter(box => box.checked).length;
        heading.textContent = '已存字段 · 已选 ' + total + ' / ' + choices.size;
        fields.parentElement.hidden = !choices.size;
    }
    const all = add(fields, 'div', 'row');
    const boxes = add(fields, 'div', 'stack');
    function renderFields() {
        const previous = new Set([...choices].filter(([, node]) => node.checked).map(([id]) => id));
        boxes.replaceChildren();
        choices.clear();
        let i = 0;
        for (const [index, group] of saved.groups.entries()) {
            if (saved.groups.length > 1 && group.fields.length) {
                button(boxes, '全选或取消本组 · ' + group.title, 'source-group-' + index, () => {
                    const available = group.fields.map(field => choices.get(field.id)).filter(node => !node.disabled);
                    const checked = available.some(node => !node.checked);
                    invalidate();
                    for (const node of available) node.checked = checked;
                    fieldCount();
                }, 'quiet');
            }
            for (const field of group.fields) {
                const locked = data.locked.includes(field.id);
                const label = group.title + ' · ' + field.name + '（' + types[field.type] + '） ' + (asText(field) || '空白');
                const node = check(boxes, label + (locked ? ' · 已锁定' : ''), 'source-' + i++);
                node.disabled = locked;
                node.checked = !locked && ((firstFields && !!generator) || previous.has(field.id));
                bind(node, 'onchange', () => { invalidate(); fieldCount(); });
                choices.set(field.id, node);
            }
        }
        firstFields = false;
        fieldCount();
        if (!choices.size) add(boxes, 'p', 'muted', '', '请先保存字段或选择建档。');
    }
    renderFields();
    for (const checked of [true, false]) button(all, checked ? '全选可用' : '全不选', checked ? 'all' : 'none', () => {
        invalidate();
        for (const node of choices.values()) node.checked = checked && !node.disabled;
        fieldCount();
    });

    const actions = add(root, 'div', 'row');
    button(actions, '预览提示词', 'prompt', () => begin(false));
    const generate = button(actions, '请求生成', 'generate', () => begin(true), 'primary');
    const cancel = button(actions, '取消本次请求', 'cancel', invalidate);
    const budget = add(root, 'span', 'muted', 'budget');
    budget.hidden = true;
    cancel.hidden = true;
    if (!host.generate) {
        generate.disabled = true;
        add(root, 'p', 'muted', '', '未启用模型服务，仍可预览提示词。');
    }
    const output = add(root, 'div', 'stack', 'result');
    if (generator) {
        actions.prepend(generate);
        root.prepend(mode.parentElement, actions, budget, output, choiceArea, instructions.parentElement);
        root.append(context.parentElement, custom.parentElement);
    }
    function invalidate() {
        round++;
        task?.abort();
        task = null;
        cancel.hidden = true;
        generate.disabled = !host.generate;
        budget.hidden = true;
        output.replaceChildren();
    }
    function clearReferences() {
        invalidate();
        selected = null;
        include.checked = false;
        summary.replaceChildren();
    }
    async function prepare(token) {
        function assertActive() {
            if (!active() || token !== round) throw Error('当前生成任务已失效。');
            floor?.assertActive?.();
        }
        assertActive();
        if (JSON.stringify(value) !== JSON.stringify(saved)) throw Error('请先保存或放弃本次编辑，再按已存进度生成。');
        const primary = defaults ? await defaults.snapshot(assertActive) : null;
        assertActive();
        const reference = include.checked ? selected : null;
        if (include.checked && !reference) throw Error('请先在上方选取资料。');
        const sources = reference?.items.map(({ title, text }) => ({ title, text })) ?? [];
        if (persona.value.trim()) sources.push({ title: '本次人设', text: persona.value.trim() });
        const used = [];
        if (latest?.checked && !recent?.boxes.length) {
            const load = () => host.recent(1, floor?.index);
            const items = await load();
            assertActive();
            if (!items.length) throw Error('没有可附上的发言，请取消勾选。');
            used.push({ load, items });
            sources.push({ title: '最新一条发言', text: items[0].text });
        }
        for (const source of [personas, characters, recent]) {
            const checked = source?.boxes.filter(row => row.node.checked);
            if (!checked?.length) continue;
            used.push(source);
            for (const row of checked) sources.push({ title: row.label, text: row.text });
        }
        if (primary) sources.push(...primary.sources);
        const materials = books?.snapshot(primary?.ids);
        if (materials) sources.push(...materials.sources);
        const ids = new Set([...choices].filter(([, node]) => node.checked).map(([id]) => id));
        const rows = selectedFields(saved, ids, data.locked);
        const config = { mode: mode.value, allowType: allow.checked, role: role.value.trim(), user: user.value.trim(),
            rows, rules: data.rules, sources, instructions: instructions.value.trim() };
        const prompt = buildPrompt(config);
        function checkRequest() {
            assertActive();
            primary?.check();
            reference?.assertActive();
        }
        async function verify() {
            checkRequest();
            if (reference) await reference.verify();
            if (materials) await materials.verify(assertActive);
            for (const source of used) {
                assertActive();
                if (JSON.stringify(await source.load()) !== JSON.stringify(source.items)) {
                    throw Error('参考发言、用户人设或角色原文已变更，请重新载入。');
                }
            }
            if (primary) await primary.verify();
            checkRequest();
        }
        return { prompt, config, assertActive: checkRequest, verify, token };
    }
    async function begin(send) {
        invalidate();
        const token = round;
        const controller = new AbortController();
        task = controller;
        cancel.hidden = false;
        generate.disabled = true;
        add(output, 'span', 'muted', '', send ? '正在核对资料并请求生成…' : '正在核对资料…');
        try {
            const request = await prepare(token);
            const { prompt, config, assertActive, verify } = request;
            assertActive();
            const over = prompt.length > 80000;
            budget.hidden = false;
            budget.className = over ? 'notice error' : 'muted';
            budget.textContent = config.rows.length + ' 个字段 · ' + config.sources.length + ' 份材料 · ' +
                prompt.length + ' / 80000 字符（不含额外预设，不代表模型用量）。' +
                (over ? '请减少参考或缩短内容，未自动删减。' : '');
            if (over && send) throw Error('状态请求超过 8 万字符，未发送。请先预览并缩小范围。');
            await verify();
            assertActive();
            if (!send) {
                output.replaceChildren();
                const field = control(output, '本次发送内容', 'prompt-text', 'textarea');
                field.readOnly = true;
                field.value = prompt;
                button(output, '选中以复制', 'copy', async () => { await verify(); assertActive(); selectText(field); });
                return;
            }
            if (!host.generate || host.canGenerate?.() === false) throw Error('当前连接不支持生成。');
            if (personas) for (const { node } of personas.boxes) node.checked = false;
            books?.clear();
            // The request retains its verification ticket. A second request must
            // ask again before sending any other application's material.
            if (include.checked) {
                selected = null;
                include.checked = false;
                summary.replaceChildren();
            }
            const raw = await host.generate(prompt, { signal: controller.signal, assertActive, verify });
            await verify();
            assertActive();
            output.replaceChildren();
            const proposal = parseSuggestion(raw, config);
            if (config.mode === 'update') reviewEdits(proposal, request);
            else reviewNew(proposal, request);
        } catch (error) {
            if (active() && token === round) {
                output.replaceChildren();
                const cancelled = error?.code === 'DECLINED';
                const message = cancelled ? '已取消，未发送。' : error?.message || '生成失败，请重试。';
                // The next request replaces its own feedback, leaving the
                // workspace's save and conflict messages untouched.
                if (generator) {
                    const note = add(output, 'p', cancelled ? 'muted' : 'notice error', 'request-notice', message);
                    note.setAttribute('role', cancelled ? 'status' : 'alert');
                } else notice(message, !cancelled);
            }
        } finally {
            if (active() && token === round) {
                task = null;
                cancel.hidden = true;
                generate.disabled = !host.generate;
            }
        }
    }

    function reviewEdits(proposal, request) {
        if (!proposal.length) return add(output, 'p', 'muted', '', '没有需要修改的项目。');
        let revision = 0;
        const bar = add(output, 'div', 'row');
        for (const checked of [true, false]) button(bar, checked ? '全选同类型建议' : '全部取消',
            checked ? 'suggestions-all' : 'suggestions-none', () => {
                revision++;
                items.forEach((node, i) => { node.checked = checked && proposal[i].type === proposal[i].before.type; });
            }, 'quiet');
        const items = proposal.map((edit, i) => {
            const node = check(output, '采纳 · ' + edit.before.group + ' / ' + edit.before.name, 'suggestion-' + i);
            const preview = show(output, explain(edit), 'suggestion-preview-' + i);
            bind(node, 'onchange', () => { revision++; });
            const detail = add(output, 'details');
            add(detail, 'summary', '', '', '修改建议值');
            const key = 'suggested-value-' + i;
            const modified = () => {
                revision++;
                preview.textContent = explain(edit) + '\n' + (valueError(edit.type, edit.value) || '已手动调整');
            };
            if (edit.type === 'progress') {
                for (const [part, label] of [['current', '当前值'], ['max', '上限']]) {
                    const input = control(detail, label, key + '-' + part);
                    input.value = edit.value[part];
                    bind(input, 'oninput', () => { edit.value[part] = input.value; modified(); });
                }
            } else if (edit.type === 'boolean') {
                const input = check(detail, '勾选值', key, edit.value);
                bind(input, 'onchange', () => { edit.value = input.checked; modified(); });
            } else {
                const list = edit.type === 'list';
                const input = control(detail, list ? '列表 · 每行一项' : types[edit.type], key, edit.type === 'number' ? 'input' : 'textarea');
                input.value = asText(edit);
                bind(input, 'oninput', () => {
                    edit.value = list ? (input.value ? input.value.split(/\r\n?|\n/u) : []) : input.value;
                    modified();
                });
            }
            return node;
        });
        button(output, '核对选中变化', 'apply', async () => {
            const expected = revision;
            const edits = structuredClone(proposal.filter((_, i) => items[i].checked));
            if (!edits.length) throw Error('请先勾选一项变化。');
            for (const edit of edits) {
                const error = valueError(edit.type, edit.value);
                if (error) throw Error(edit.before.name + ' ' + error);
            }
            await request.verify();
            for (const edit of edits) {
                if (edit.type === edit.before.type) continue;
                request.assertActive();
                if (!await confirm({ title: '允许这项改型？', description: '只改变下列字段的类型和值。',
                    preview: explain(edit), dangerous: true, accept: '允许改型' })) return;
            }
            request.assertActive();
            const ok = await confirm({ title: '应用 ' + edits.length + ' 项到草稿？', description: '核对原值、建议值和依据。',
                preview: edits.map(explain).join('\n\n'), accept: '应用到草稿' });
            if (!ok) return;
            await request.verify();
            request.assertActive();
            if (revision !== expected) throw Error('勾选项目发生变化，请重新核对。');
            apply(applySuggestions(value, edits, data.locked));
        });
    }
    function reviewNew(proposal, request) {
        const replace = request.config.mode === 'replace';
        const result = applyTemplate(value, proposal, request.config.mode, newId);
        add(output, 'strong', '', '', replace ? '重建后的面板' : '补缺后的面板');
        show(output, describe(result), 'new-preview');
        if (JSON.stringify(result) === JSON.stringify(value)) return notice('没有缺少的项目。');
        button(output, '核对应用', 'apply', async () => {
            await request.verify();
            request.assertActive();
            const ok = await confirm({ title: replace ? '重新建档？' : '补充缺项？',
                description: replace ? '原有引用和锁定不会转移到新字段。' : '保留已有值，仅添加缺少的项。',
                preview: '当前\n' + describe(value) + '\n\n应用后\n' + describe(result),
                dangerous: replace, accept: '应用到草稿' });
            if (!ok) return;
            await request.verify();
            request.assertActive();
            apply(result);
        });
    }
    return { invalidate, renderFields, renderRoles, dispose: invalidate, open: defaults?.open };
}
