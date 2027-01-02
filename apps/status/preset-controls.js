import { audiences, roster, splitNames, themes } from './presets.js';
import { pathKey } from './model.js';

// Scope and typed names stay in this editor. A different candidate may
// have a different cast. Only the content preset is a chat preference.
export function mountPresets({ root, add, button, check, bind, control, data, save, saved,
    active, mode, invalidate, user, refresh }) {
    const panel = add(root, 'section', 'stack status-presets', 'presets');
    const row = add(panel, 'div', 'status-preset-row');
    const audience = control(row, '跟踪对象', 'audience', 'select');
    const theme = control(row, '内容预设', 'theme', 'select', themes);
    const preference = () => themes.find(([id]) => id === data.generationTheme)?.[0] ?? 'adaptive';
    theme.value = preference();
    theme.title = '仅记住本聊天的内容预设';
    const note = add(panel, 'span', 'muted', 'preset-hint');
    const custom = add(panel, 'div', 'stack status-roster');
    const names = control(custom, '人物名单', 'roster', 'textarea');
    names.rows = 2;
    names.placeholder = '用顿号、逗号或换行分隔，同名请加身份';
    const shortcuts = add(custom, 'div', 'row');
    const filters = add(panel, 'div', 'row status-targets', 'targets');
    const groups = new Set();
    let createScope = 'main', updateScope = 'selected', filter;
    function insert(name) {
        name = name.trim();
        const members = splitNames(names.value);
        if (!name || members.some(item => pathKey(item) === pathKey(name))) return;
        names.value = [...members, name].join('、');
        changed();
    }
    const includeUser = button(shortcuts, '加入用户角色', 'include-user', () => insert(user.value), 'quiet');
    function syncUser() {
        const name = user.value.trim();
        includeUser.hidden = !name;
        includeUser.textContent = '加入 ' + name;
        shortcuts.hidden = !name && !saved.groups.length;
    }
    const counts = new Map();
    for (const group of saved.groups) counts.set(pathKey(group.title), (counts.get(pathKey(group.title)) || 0) + 1);
    for (const [index, group] of saved.groups.entries()) {
        const repeated = counts.get(pathKey(group.title)) > 1;
        const label = (repeated ? '第 ' + (index + 1) + ' 组 · ' : '') + group.title;
        const target = check(filters, label, 'target-' + index);
        bind(target, 'onchange', () => {
            if (target.checked) groups.add(group.id);
            else groups.delete(group.id);
            changed();
        });
        if (!repeated) button(shortcuts, group.title, 'roster-group-' + index, () => insert(group.title), 'quiet');
    }
    function render() {
        const update = mode.value === 'update';
        const options = update ? [['selected', '已选字段'], ['named', '指定分组']] : audiences;
        audience.replaceChildren();
        for (const [key, label] of options) add(audience, 'option', '', '', label).value = key;
        audience.value = update ? updateScope : createScope;
        syncUser();
        describe();
    }
    function describe() {
        const update = mode.value === 'update', named = audience.value === 'named';
        custom.hidden = !named || update;
        filters.hidden = !named || !update;
        const picked = named && !update ? new Set(splitNames(names.value)) : null;
        filter = !named ? null : update ? groups : new Set(saved.groups.filter(g => picked.has(g.title.trim())).map(g => g.id));
        const focus = themes.find(([id]) => id === theme.value);
        note.textContent = update && named ? '只更新下方所选分组中已勾选的字段。' :
            named ? '只为名单内的人物建组。下方勾选的资料仍会用作参考。' :
            focus && theme.value !== 'adaptive' ? focus[2] :
            update ? '' : '一人一组，用户角色与其他人物并列。';
        note.hidden = !note.textContent;
    }
    function changed() { invalidate(); describe(); refresh(); }
    bind(audience, 'onchange', () => {
        if (mode.value === 'update') updateScope = audience.value;
        else createScope = audience.value;
        changed();
    });
    bind(names, 'oninput', changed);
    bind(theme, 'onchange', async () => {
        changed();
        try { await save({ generationTheme:theme.value }); }
        catch (error) {
            if (active()) { theme.value = preference(); changed(); }
            throw error;
        }
    });
    render();
    return {
        panel, syncUser,
        switchMode() { render(); refresh(); },
        allows(group) { return !filter || filter.has(group.id); },
        plan() {
            const named = audience.value === 'named', update = mode.value === 'update';
            if (named && update && !groups.size) throw Error('请先选择要更新的分组。');
            return { audience:audience.value, theme:theme.value, names:named && !update ? roster(names.value) : [] };
        },
    };
}
