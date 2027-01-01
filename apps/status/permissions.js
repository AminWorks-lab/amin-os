import { asText, reminders, types } from './model.js';

// Keep the permission list anchored to the saved snapshot even while the
// editable copy is being renamed, moved, or rebuilt in a separate form.
export function mountPermissions({ root, add, button, bind, active, confirm, data, save, saved, onLock }) {
    const ids = saved.groups.flatMap(group => group.fields.map(field => field.id));
    if (!ids.length && !data.remind.length) return { sync() {} };
    const panel = add(root, 'details', 'panel', 'permissions');
    const heading = add(panel, 'summary');
    const body = add(panel, 'div', 'stack');
    add(body, 'p', 'muted', '', '按本聊天已保存的字段设置，立即单独保存，读档不回退。正文还需开启顶部的正文提示。锁定只禁止联动修改，不阻止分享。');
    if (!ids.length) add(body, 'p', 'muted', '', '本候选暂无已存字段，可撤销其他候选中的正文选择。');
    const actions = add(body, 'div', 'row');
    const state = add(body, 'p', 'muted', 'permission-state');
    const choices = [];
    let revision = 0;
    function measure(rows) {
        const size = rows.reduce((sum, row) => sum + row.title.length + row.text.length, 0);
        return { size, over: rows.length > 500 || size > 100000 };
    }
    function preview(selected) {
        const rows = reminders(saved, { remind: selected });
        if (measure(rows).over) throw Error('已超出正文提示的总量限制，请减少所选字段。');
        return rows.map(row => row.text).join('\n');
    }
    const all = button(actions, '全选当前已存字段', 'share-all', async () => {
        const expected = revision;
        const selected = [...new Set([...data.remind, ...ids])];
        const ok = await confirm({ title: '允许这些字段提供给正文？',
            description: '仅选择下面这些字段。以后新增的字段默认不选，其他候选中已有的选择保持不变。',
            preview: preview(selected), accept: '全选这些字段' });
        if (!active() || !ok) return;
        if (expected !== revision) throw Error('字段授权已变化，请重新核对。');
        await save({ remind: selected });
    });
    const none = button(actions, '本聊天全部排除', 'share-none', () => save({ remind: [] }), 'quiet');
    const groupList = add(body, 'div', 'stack');
    groupList.style.maxHeight = '45dvh';
    groupList.style.overflow = 'auto';
    for (const [i, group] of saved.groups.entries()) {
        if (!group.fields.length) continue;
        add(groupList, 'strong', '', '', group.title);
        for (const [j, item] of group.fields.entries()) {
            const row = add(groupList, 'div', 'field');
            add(row, 'div', 'status-copy', '', item.name + '（' + types[item.type] + '） ' + (asText(item) || '（空白）'));
            const buttons = add(row, 'div', 'row');
            for (const [key, id, text] of [['remind', 'share', '正文提供'], ['locked', 'policy-lock', '禁止联动修改']]) {
                const label = add(buttons, 'label', 'check');
                const box = add(label, 'input', '', id + '-' + i + '-' + j);
                box.type = 'checkbox';
                box.setAttribute('aria-label', group.title + ' · ' + item.name + ' · ' + text);
                add(label, 'span', '', '', text);
                choices.push({ box, key, id: item.id });
                bind(box, 'onchange', () => {
                    if (key === 'locked') return onLock(item.id, box.checked);
                    const selected = new Set(data.remind);
                    if (box.checked) {
                        selected.add(item.id);
                        try { preview([...selected]); } catch (error) { box.checked = false; throw error; }
                    }
                    else selected.delete(item.id);
                    return save({ remind: [...selected] });
                });
            }
        }
    }
    function sync() {
        revision++;
        const sets = { remind: new Set(data.remind), locked: new Set(data.locked) };
        for (const { box, key, id } of choices) box.checked = sets[key].has(id);
        const count = ids.filter(id => sets.remind.has(id)).length;
        const other = sets.remind.size - count;
        const { size, over } = measure(reminders(saved, data));
        all.disabled = count === ids.length;
        none.disabled = !sets.remind.size;
        heading.textContent = '正文提供与联动锁定 · 已选 ' + count + ' / ' + ids.length;
        state.className = over ? 'notice error' : 'muted';
        state.textContent = '仅提供勾选字段的分组名、名称、类型与已存值。' +
            (count ? '本候选已选约 ' + size + ' 字符，所有应用合计上限 500 项、10 万字符。' : '') +
            (over ? '已超限，请排除部分字段。' : '') +
            (other ? '另有 ' + other + ' 项不在本候选中，全部排除时一并取消。' : '');
    }
    sync();
    return { sync };
}
