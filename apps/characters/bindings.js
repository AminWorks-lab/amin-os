const OWNER = 'amin.status';

// Keep only an identifier and the user's local label. Snapshotting the numeric
// value here would create two independent counters on a branch switch.
export function numbers(tx) {
    const choices = tx.owners.find(owner => owner.id === OWNER)?.targets ?? [];
    const result = new Map();
    for (const entry of choices) {
        if (entry.kind !== 'number') continue;
        if (typeof entry.id !== 'string' || !entry.id.trim() || entry.id.length > 1024 ||
            typeof entry.title !== 'string' || typeof entry.value !== 'string' || result.has(entry.id)) {
            throw Error('世界状态数字标识不明，请重新选择。');
        }
        result.set(entry.id, entry);
    }
    return result;
}

export function command(target, after) {
    const value = after.trim();
    if (target.kind !== 'number' || !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/u.test(value) || value.length > 80) {
        throw Error('请填写新的整数或小数。');
    }
    if (target.value === value) throw Error('数值没有变化。');
    return { owner: OWNER, method: 'applyTarget', arg: {
        id: target.id, before: target.value, after: value, by: '人物卡', reason: '编辑字段',
    } };
}

export function bindings(area, person, ui, options) {
    const { add, button, field, select, changed, draw, remove, ticket, signal } = ui;
    const { saved, value, batch, readOnly, notice } = options;
    const links = person.links ?? [];
    add(area, 'p', '这里只保存本地别名与绑定。数值从当前进度的世界状态读取，改动前可先预览。', '', 'muted');
    const cells = links.map((link, i) => {
        const box = add(area, 'section', '', '', 'panel stack');
        field(box, '别名', 'alias-' + i, link.name, text => { link.name = text; changed(); });
        const cell = add(box, 'div', '', 'bound-' + i, 'stack');
        add(cell, 'span', readOnly ? '历史记录不读取实时数值。' : '尚未读取来源。', '', 'muted');
        remove(box, '解除绑定', 'unlink-' + i, links, i, '只移除本地绑定。世界状态中的数值仍保留。');
        return cell;
    });
    if (readOnly || !batch?.open) return;
    const tools = add(area, 'div', '', '', 'stack');
    button(area, '读取世界状态数字', 'load-numbers', async () => {
        const ok = ticket();
        tools.replaceChildren();
        cells.forEach(cell => {
            cell.replaceChildren();
            add(cell, 'span', '尚未读取来源。', '', 'muted');
        });
        const tx = await batch.open({ signal });
        if (!ok() || !tx) return;
        tx.assertActive();
        const targets = numbers(tx);
        function verify() {
            if (!ok()) throw Error('草稿已变化，请重新读取世界状态。');
            tx.assertActive();
        }
        links.forEach((link, i) => {
            const target = targets.get(link.target), cell = cells[i];
            cell.replaceChildren();
            if (!target) {
                add(cell, 'p', '来源缺失、已锁定或不再提供此数字。请检查原字段。', '', 'muted');
                return;
            }
            add(cell, 'strong', target.title + ' · ' + target.value);
            if (target.hint) add(cell, 'span', target.hint, '', 'muted');
            const input = field(cell, '新数值', 'number-' + i, target.value, () => {});
            ui.checks?.(cell, 'bound', link.target, target.value, i, () => {
                verify();
                if (input.value !== target.value) throw Error('新数值尚未写回，请先写回或还原数值。');
            });
            button(cell, '预览写回世界状态', 'write-' + i, async () => {
                verify();
                if (!saved || JSON.stringify(value) !== JSON.stringify(saved)) {
                    throw Error('请先保存人物草稿，再读取数字并写回。');
                }
                const edit = command(target, input.value);
                await tx.commit([edit], '人物卡 · 编辑世界状态数字');
            });
        });
        const choices = [...targets.values()].filter(t => !links.some(l => l.target === t.id));
        if (!choices.length) {
            add(tools, 'span', '没有其他可绑定的数字。', '', 'muted');
            return;
        }
        const choose = select(tools, '可绑定字段', 'choose-number',
            choices.map((t, i) => [t.id, (i + 1) + ' · ' + t.title + ' · ' + t.value]), choices[0].id, () => {});
        const alias = field(tools, '本地别名（如精力上限）', 'alias', '', () => {});
        button(tools, '加入绑定', 'link', () => {
            verify();
            if (!alias.value.trim() || !choices.some(t => t.id === choose.value)) throw Error('请选择字段并填写别名。');
            person.links = [...links, { target: choose.value, name: alias.value.trim() }];
            changed();
            draw();
            notice('已添加绑定。保存后可写回数值。');
        });
    });
    area.append(tools);
}
