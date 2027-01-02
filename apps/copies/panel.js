import { createSheet, makeNode, changes, nameValid, printTree, restoreNode, sync, fieldValid } from './tree.js';
import { narrative, roles, ruleFor, unlocked } from './rules.js';
import { settings } from './settings.js';
import { assistant } from './assistant.js';
import { pendingView } from './pending.js';

export function panel(parent, context) {
    const { item, index, readOnly, preferences, newId, approve, active, host, redraw, update, edition } = context;
    const id = key => key + '-' + index;
    const add = (parent, tag, text, css, key) => context.add(parent, tag, text, css, key && id(key));
    const button = (parent, text, key, action, css) => context.button(parent, text, id(key), action, css);
    function input(parent, label, key, value = '') {
        const node = add(add(parent, 'label', label, 'field'), 'input', undefined, undefined, key);
        node.type = 'text';
        node.value = value;
        return node;
    }
    function check(parent, label, key, checked) {
        const wrap = add(parent, 'label', undefined, 'check');
        const node = add(wrap, 'input', undefined, undefined, key);
        node.type = 'checkbox';
        node.checked = checked;
        add(wrap, 'span', label);
        return node;
    }
    function select(parent, label, key, options, value) {
        const node = add(add(parent, 'label', label, 'field'), 'select', undefined, undefined, key);
        for (const [code, text] of options) add(node, 'option', text).value = code;
        node.value = value;
        return node;
    }
    function guard() {
        const stamp = edition(), version = preferences?.read().version;
        return () => {
            if (!active() || edition() !== stamp || preferences?.read().version !== version)
                throw Error('资料或设置已变化，请重新核对。');
        };
    }
    const saved = preferences?.read().value;
    const rule = ruleFor(item, saved);
    const typed = context.inputs.get(item.id) ?? {};
    if (!readOnly) context.inputs.set(item.id, typed);
    function suggestNames(parent, target, key) {
        const names = new Set();
        const include = value => {
            const name = typeof value === 'string' && value.trim();
            if (name && name.length <= 100 && !/[\r\n\0]/.test(name)) names.add(name);
        };
        for (const copy of context.value.items) {
            const prefs = ruleFor(copy, saved);
            if (prefs.role === 'character') include(copy.title);
            for (const editor of prefs.editors) include(editor.name);
        }
        include(saved?.ask?.by);
        if (!names.size) return;
        const list = select(parent, '填入已有姓名', key,
            [['', '选择姓名（仍可手写）'], ...Array.from(names, name => [name, name])], '');
        list.onchange = () => {
            if (!active() || !names.has(list.value)) return;
            target.value = list.value;
            list.value = '';
            target.oninput?.();
        };
    }
    const ui = { ...context, typed, add, button, input, check, select, guard, rule, suggestNames };
    const tools = context.settingsParent ?? parent;
    const sheet = item.sheet;
    if (!sheet) {
        pendingView(parent, ui);
        if (readOnly) return;
        button(parent, '分区编辑 · 创建面板', 'structure', async () => {
            const parsed = createSheet(item.text, newId);
            const ok = await approve({ title: '改用分区编辑？',
                description: '按“分区：[”和“名称：值”识别，保留其他原文。以当前正文作为初始对照。新面板的联动默认关闭。',
                preview: item.text, accept: '创建分区' });
            if (!ok || !active()) return;
            item.sheet = parsed;
            update();
            redraw();
        });
        settings(tools, ui);
        assistant(parent, ui);
        return;
    }
    if (tools === parent || rule.enabled) add(parent, 'h3', roles[rule.role] + (rule.enabled ? ' · 允许指定人物改写' : ''));
    const toolbar = add(parent, 'div', undefined, 'row');
    const search = input(toolbar, '搜索键值', 'query');
    const only = check(toolbar, '只看变化', 'changes', false);
    const edit = !readOnly && check(toolbar, '编辑结构', 'edit', false);
    const defaultBy = typeof saved?.ask?.by === 'string' ? saved.ask.by : '';
    const signature = tools !== parent ? add(parent, 'details') : parent;
    const signer = signature !== parent && add(signature, 'summary');
    const actor = !readOnly && input(signature, '本次改写署名（留空为用户手动，不授予权限）', 'by', typed.by ?? defaultBy);
    if (actor) {
        actor.maxLength = 100;
        const show = () => { if (signer) signer.textContent = '改写署名 · ' + (actor.value.trim() || '用户手动'); };
        show();
        actor.oninput = () => { if (active()) { typed.by = actor.value; show(); } };
        suggestNames(signature, actor, 'by-name');
        ui.actor = actor;
        ui.preferAppend = saved?.ask?.story === true;
    }
    const tree = add(parent, 'section', undefined, 'stack', 'tree');
    const log = add(parent, 'details');
    const canWrite = typeof host?.input === 'function' && typeof host?.setInput === 'function';

    function refresh(line, structural = false) {
        sync(item, line);
        update();
        if (!active()) return;
        if (structural) redraw();
        else { context.refreshText(); draw(); }
    }
    async function changeFields(edits, sign, append, verify, verifyUse, consume) {
        verify();
        const records = edits.map(({row, before, after}) => {
            if (!fieldValid(after) || before === after || before !== row.node.value) throw Error('请核对字段新旧值。');
            return narrative(item, row, before, after, sign, rule);
        }).join('\n');
        const draft = append && host.input();
        const text = draft ? draft.value + (draft.value && !draft.value.endsWith('\n') ? '\n' : '') + records : '';
        const ok = await approve({ title: '确认本次改写？',
            description: append ? '写入副本草稿，并追加到聊天输入框。不会自动发送。' : '只更新副本草稿，确认后仍需保存。',
            preview: append ? text : records, accept: append ? '修改并填回' : '修改草稿' });
        if (!ok || !active()) return;
        if (verifyUse) await verifyUse();
        verify();
        if (append) host.setInput(text, draft.token);
        verify();
        for (const {row, after} of edits) row.node.value = after;
        consume?.();
        refresh(records);
    }

    function creation(parent, list, key) {
        const box = add(parent, 'details');
        add(box, 'summary', '添加字段或分区');
        const name = input(box, '名称', 'new-name-' + key);
        const value = input(box, '字段值', 'new-value-' + key);
        const row = add(box, 'div', undefined, 'row');
        for (const [type, label] of [['field','字段'],['group','分区']]) {
            button(row, '添加' + label, 'new-' + type + '-' + key, () => {
                list.push(makeNode(type, name.value, value.value, newId));
                refresh('新增' + label + ' · ' + name.value, true);
            });
        }
    }
    function draw() {
        if (!active()) return;
        tree.replaceChildren();
        log.replaceChildren();
        add(log, 'summary', '最近改动（最多 50 条） · ' + sheet.log.length);
        for (const line of sheet.log.slice().reverse()) context.block(log, line);
        const {old, now, notes, removed} = changes(sheet);
        const query = search.value.trim().toLowerCase();
        const visible = new Set();
        const rows = [...now.values()];
        for (const r of rows) {
            if (only.checked && !notes.has(r.node.id)) continue;
            if (query && !(r.title + ' ' + r.node.value + ' ' + (notes.get(r.node.id) ?? '')).toLowerCase().includes(query)) continue;
            for (const n of r.path) visible.add(n.id);
        }
        const number = new Map(rows.map((r, i) => [r.node, i]));
        function children(parent, list) {
            for (const node of list) {
                if (!visible.has(node.id)) continue;
                const row = now.get(node.id), i = number.get(node);
                const group = !!node.children;
                const box = add(parent, group ? 'details' : 'section', undefined, 'panel', 'node-' + i);
                if (row.path.length > 2) box.style.paddingInline = '2px';
                if (group) box.open = true;
                const title = node.type === 'raw' ? '保留原文 · 未识别为字段' :
                    (node.mark.trim() ? '★ ' : '') + node.name + (node.type === 'field' && !unlocked(row, rule) ? ' · AI 已锁' : '');
                add(box, group ? 'summary' : 'strong', title);
                if (!group) context.block(box, node.value || '（空）');
                if (notes.has(node.id)) add(box, 'p', notes.get(node.id), 'notice');
                if (!readOnly && node.type === 'field') {
                    const editor = add(box, 'details');
                    add(editor, 'summary', '修改值');
                    const next = input(editor, '新值', 'field-' + i, node.value);
                    function apply(append) {
                        const after = next.value, sign = actor.value, verify = guard();
                        return changeFields([{row, before: node.value, after}], sign, append, () => {
                            verify();
                            if (!tree.contains(next) || next.value !== after || actor.value !== sign) throw Error('输入已变化，请重新核对。');
                        });
                    }
                    const actions = add(editor, 'div', undefined, 'row');
                    button(actions, '修改草稿', 'apply-' + i, () => apply(false), !ui.preferAppend ? 'primary' : '');
                    if (canWrite) button(actions, '修改并填回', 'append-' + i, () => apply(true), ui.preferAppend ? 'primary' : '');
                }
                if (!readOnly && notes.has(node.id) && old.has(node.id)) {
                    button(box, '还原此项', 'revert-' + i, () => {
                        restoreNode(sheet, node.id);
                        refresh('还原 · ' + row.title, true);
                    });
                }
                if (edit.checked && node.type !== 'raw') {
                    const name = input(box, '名称', 'rename-' + i, node.name);
                    const actions = add(box, 'div', undefined, 'row');
                    button(actions, '改名', 'name-' + i, () => {
                        if (!nameValid(name.value)) throw Error('名称不能为空或含分隔符、星号或括号。');
                        node.name = name.value.trim();
                        refresh(row.title + ' → ' + node.name, true);
                    });
                    button(actions, node.mark.trim() ? '取消星号' : '加星号', 'star-' + i, () => {
                        node.mark = node.mark.trim() ? node.mark.slice(1) : '*' + node.mark;
                        refresh('更新星号 · ' + row.title);
                    });
                    for (const [offset, label] of [[-1,'上移'],[1,'下移']]) {
                        const target = row.index + offset;
                        button(actions, label, (offset < 0 ? 'up-' : 'down-') + i, () => {
                            list.splice(row.index, 1);
                            list.splice(target, 0, node);
                            refresh(label + ' · ' + row.title, true);
                        }).disabled = target < 0 || target >= list.length;
                    }
                    button(actions, '删除', 'drop-' + i, async () => {
                        const ok = await approve({ title: '删除“' + row.title + '”？', description: '包含下方全部子项。',
                            preview: printTree([node]), dangerous: true, accept: '从草稿删除' });
                        if (!ok || !active()) return;
                        list.splice(row.index, 1);
                        refresh('删除 · ' + row.title, true);
                    }, 'danger-text');
                }
                if (group) {
                    children(box, node.children);
                    if (edit.checked) creation(box, node.children, i);
                }
            }
        }
        children(tree, sheet.tree);
        if (removed.length) for (const [i, row] of removed.entries()) {
            const box = add(tree, 'details');
            add(box, 'summary', '已删除 · ' + row.title);
            context.block(box, printTree([row.node]));
            if (!readOnly) button(box, '恢复此项和子项', 'recover-' + i, () => {
                restoreNode(sheet, row.node.id);
                refresh('找回 · ' + row.title, true);
            });
        }
        if (!tree.childElementCount) add(tree, 'p', rows.length ? '没有匹配项。' : '添加一个分区或字段开始。', 'muted');
        if (!readOnly && (edit.checked || rows.every(row => row.node.type === 'raw')))
            creation(tree, sheet.tree, 'root');
    }
    search.oninput = only.onchange = draw;
    if (edit) edit.onchange = draw;
    draw();
    pendingView(parent, { ...ui, changeFields, canWrite });
    if (readOnly) return;
    settings(tools, ui);
    assistant(parent, { ...ui, actor, changeFields, canWrite });
    button(tools, '转回纯文本', 'unstructure', async () => {
        const ok = await approve({ title: '转回纯文本？', description: '保留当前正文，移除分区、改动记录和初始对照。再次分区需重新授权。',
            preview: item.text, dangerous: true, accept: '转回纯文本' });
        if (!ok || !active()) return;
        delete item.sheet;
        update();
        redraw();
    }, 'quiet');
}
