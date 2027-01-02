import { exportRule, importRule } from './templates.js';
import { mountLibrary } from './library.js';
import { mountAssistant } from './assistant.js';

export function mountTools(ctx) {
    const { root, add, notice } = ctx;
    function section(title, id, parent = root) {
        const node = add(parent, 'details', 'panel', id);
        add(node, 'summary', '', '', title);
        return add(node, 'div', 'stack');
    }
    function control(parent, title, id, tag = 'input', choices) {
        const label = add(parent, 'label', 'field', '', title);
        const input = add(label, tag, '', id);
        if (tag === 'input') input.type = 'text';
        if (tag === 'textarea') input.rows = 4;
        if (choices) for (const [v, text] of choices) add(input, 'option', '', '', text).value = v;
        input.value = choices?.[0][0] ?? '';
        return input;
    }
    function check(parent, title, id, checked = false) {
        const label = add(parent, 'label', 'check');
        const box = add(label, 'input', '', id);
        box.type = 'checkbox';
        box.checked = checked;
        add(label, 'span', '', '', title);
        return box;
    }
    function show(parent, text, id) {
        return add(parent, 'div', 'status-copy', id, text);
    }
    function selectText(node) {
        node.focus();
        node.select();
        notice('已选中内容，可使用系统复制。');
    }
    const ui = { ...ctx, section, control, check, show, selectText };
    const openTemplates = mountLibrary(ui);
    const rulesRoot = section('生成和更新规则', 'rules');
    const assistant = mountAssistant(ui);
    mountRules({ ...ui, root: rulesRoot, invalidate: assistant.invalidate, renderRoles: assistant.renderRoles });
    return { ...assistant, openTemplates };
}

function mountRules({ root, add, button, control, check, show, confirm, data, save, active, invalidate, renderRoles, selectText, bind, notice }) {
    const phases = { both: '初建和更新', create: '初建（含补缺和重建）', update: '更新已存字段' };
    add(root, 'p', 'muted', '', '仅本聊天使用。角色名留空为通用规则，专属规则按名称精确匹配、优先适用。支持 {{user}} 和 {{char}}。');
    const choices = add(root, 'div', 'stack');
    const list = add(root, 'div', 'stack');
    const title = control(root, '标题', 'rule-title');
    const role = control(root, '限定角色名（通用规则留空）', 'rule-role');
    const scope = add(root, 'span', 'muted', 'rule-scope');
    function displayScope() { scope.textContent = role.value.trim() ? '仅角色 · ' + role.value.trim() : '通用 · 本聊天所有角色'; }
    bind(role, 'oninput', displayScope);
    displayScope();
    const mode = control(root, '应用阶段', 'rule-mode', 'select', Object.entries(phases));
    const body = control(root, '规则内容', 'rule-body', 'textarea');
    const enabled = check(root, '生效', 'rule-enabled', true);
    let editing, filter = null;
    function reset() {
        title.value = role.value = body.value = '';
        mode.value = 'both';
        displayScope();
        enabled.checked = true;
        editing = undefined;
        submit.textContent = '新增规则';
    }
    async function write(rules) {
        if (rules.reduce((sum, row) => sum + row.body.length + row.title.length + row.role.length, 0) > 30000) {
            throw Error('规则合计不得超过 3 万字符。');
        }
        invalidate();
        await save({ rules });
        if (active()) { reset(); render(); renderRoles(); }
    }
    const submit = button(root, '新增规则', 'rule-save', () => {
        const item = { title: title.value.trim(), body: body.value.trim(), role: role.value.trim(),
            mode: mode.value, enabled: enabled.checked };
        if (!item.title || !item.body) throw Error('请填写规则标题和内容。');
        return write(editing ? data.rules.map(row => row === editing ? item : row) : [...data.rules, item]);
    });
    button(root, '清空表单', 'rule-reset', reset, 'quiet');
    const transfer = control(root, '共享规则模板 JSON · 含标题、角色名、阶段及正文', 'rule-json', 'textarea');
    button(root, '预览并导入规则', 'rule-import', async () => {
        const source = transfer.value;
        const item = importRule(source);
        const before = data.rules;
        if (before.some(row => row.title === item.title && row.mode === item.mode && row.role === item.role)) {
            throw Error('同一范围和阶段已有同名规则，请更改标题。');
        }
        const ok = await confirm({ title: '导入规则“' + item.title + '”？',
            description: '仅添加到本聊天，默认停用。请审阅后编辑并勾选生效。',
            preview: [item.role ? '仅角色 · ' + item.role : '通用', phases[item.mode], item.body].join('\n'),
            accept: '导入为停用规则' });
        if (!ok || !active()) return;
        if (data.rules !== before || transfer.value !== source) throw Error('规则已变化，请重新预览。');
        await write([...before, item]);
        if (active()) notice('规则已导入，当前停用。');
    });
    function render() {
        choices.replaceChildren();
        const roles = ['', ...new Set(data.rules.map(row => row.role).filter(Boolean))];
        if (!roles.includes(filter)) filter = null;
        if (roles.length > 1) {
            const picker = control(choices, '按角色查看规则', 'rule-filter', 'select',
                [['', '全部规则'], ...roles.map((name, i) => [String(i), name || '仅通用规则'])]);
            picker.value = filter === null ? '' : String(roles.indexOf(filter));
            bind(picker, 'onchange', () => {
                filter = picker.value === '' ? null : roles[Number(picker.value)];
                render();
            });
        }
        list.replaceChildren();
        data.rules.forEach((row, i) => {
            if (filter !== null && row.role !== filter) return;
            const card = add(list, 'details');
            add(card, 'summary', '', '', [row.enabled ? '生效' : '停用', row.role ? '仅角色 ' + row.role : '通用', phases[row.mode], row.title].join(' · '));
            show(card, row.body);
            const actions = add(card, 'div', 'row');
            function load(copy) {
                editing = copy ? undefined : row;
                for (const [node, value] of [[title, row.title], [body, row.body], [role, row.role], [mode, row.mode]]) {
                    node.value = value;
                }
                if (copy) title.value += ' 副本';
                enabled.checked = copy ? false : row.enabled;
                displayScope();
                submit.textContent = copy ? '新增规则' : '保存修改';
                title.focus();
            }
            button(actions, '编辑', 'rule-edit-' + i, () => load(false));
            button(actions, '复制为新规则', 'rule-copy-' + i, () => load(true));
            button(actions, '导出规则模板', 'rule-export-' + i, () => {
                transfer.value = exportRule(row);
                selectText(transfer);
            });
            button(actions, '删除', 'rule-remove-' + i, async () => {
                const ok = await confirm({ title: '删除规则“' + row.title + '”？', description: '仅删除本条规则。',
                    dangerous: true, accept: '删除规则' });
                if (ok && active() && list.contains(card)) await write(data.rules.filter(item => item !== row));
            }, 'danger-text');
        });
    }
    render();
}
