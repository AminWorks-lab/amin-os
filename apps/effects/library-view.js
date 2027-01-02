import { definition, draftPrompt, draftText, exportSkills, importSkills, removeGroup, text } from './library.js';
import { showBookPicker } from './book-view.js';

export const modes = [['targeted','指定对象'], ['direct','直接发动，无指定目标']];
const groupChoices = prefs => [['','未分组'], ...prefs.groups.map(g => [g.id, g.name])];

export function originalRuleButton(ui, parent, rule, original) {
    ui.button(parent, '用原文填提醒规则', 'rule-from-original', async () => {
        const text = original(), before = rule.value;
        if (!text?.trim()) throw Error('请先填写能力原文。');
        if (text.length > 8000) throw Error('原文超过提醒规则的 8000 字符上限，请手动精简。未截断原文。');
        if (text === before) return ui.notice('提醒规则已经与原文相同。');
        const verify = ui.guard();
        if (before.trim() && !await ui.ask('用能力原文替换提醒规则？',
            '仅替换表单里的规则，保留现有提醒开关。取消会保留原规则。', text, '替换规则')) return;
        verify();
        ui.assertActive?.();
        if (rule.value !== before || original() !== text) throw Error('原文或规则已变化，请重新核对。');
        rule.value = text;
        rule.oninput();
        ui.notice('原文已填入提醒规则，可继续编辑。提醒开关未改变。');
    }, 'quiet');
}

function editor(ui, item, verifySource) {
    const { page, panel, add, field, button, note, prefs, host, savePrefs, signal, guard, mark } = ui;
    const box = panel(page);
    add(box, 'strong', '编辑能力');
    note(box, '仅影响今后发动的记录。能力库随当前聊天保存，读取剧情存档不会回退。');
    const fields = {};
    const input = (key, label, type) => fields[key] = field(box, label, key, item[key], type);
    input('name', '能力名称');
    input('icon', '图标 · 文字符号');
    input('group', '所属分组', groupChoices(prefs));
    if (item.source) note(box, '副本来自 ' + item.source);
    input('original', '能力原文', 'textarea');
    input('mode', '默认方式', modes);
    input('command', '默认指令');
    input('scope', '默认范围 · 每行一项', 'textarea');
    input('condition', '解除条件');
    input('duration', '限时 · 剧情分钟，留空不限时');
    input('policy', '同一使用者、目标与范围再次发动时', [['independent','独立记录'],['refresh','刷新时限'],['stack','叠层并刷新时限']]);
    input('cap', '叠层上限 · 1 到 99');
    input('rule', '提醒规则', 'textarea');
    originalRuleButton(ui, box, fields.rule, () => fields.original.value);
    const current = () => ({ ...item, ...Object.fromEntries(Object.entries(fields).map(([k, el]) => [k, el.value])) });
    if (host.generate && host.canGenerate?.()) {
        const draft = ui.details(box, '用 AI 起草提醒');
        note(draft, '起草材料为名称、能力原文、现有规则和补充要求。需要创作新设定时，请在补充要求里写明范围。');
        const request = field(draft, '补充要求', 'request', '', 'textarea');
        const output = add(draft, 'div', '', 'stack');
        button(draft, '预览并起草', 'draft', async () => {
            const verify = guard();
            const prompt = draftPrompt(current(), request.value);
            const result = await host.generate(prompt, { signal, assertActive: verify,
                verify: verifySource ? () => verifySource(verify) : undefined });
            verify();
            const reminder = draftText(result);
            output.replaceChildren();
            const candidate = field(output, '可修改的草稿', 'candidate', reminder, 'textarea');
            button(output, '采用到提醒规则', 'adopt', async () => {
                if (prompt !== draftPrompt(current(), request.value)) throw Error('起草依据已变化，请重新起草。');
                text(candidate.value, '提醒草稿', 8000, true);
                const active = guard();
                if (verifySource) await verifySource(active);
                active();
                fields.rule.value = candidate.value;
                fields.rule.oninput();
                output.replaceChildren();
                ui.notice('已填入提醒规则，保存能力后生效。');
            });
            mark();
        });
    } else note(box, 'AI 未授权或不可用，可以直接手写提醒。');
    button(box, '保存能力', 'save-skill', async () => {
        if (verifySource) {
            const verify = guard();
            await verifySource(verify);
            verify();
        }
        const data = current();
        const skills = !verifySource && prefs.skills.some(s => s.id === data.id) ?
            prefs.skills.map(s => s.id === data.id ? data : s) : [...prefs.skills, data];
        return savePrefs({ ...prefs, skills });
    }, 'primary');
}

function books(ui, rows) {
    const { page, add, note, field, button, details, newId } = ui;
    add(page, 'strong', '从世界书复制能力');
    if (!rows.length) return note(page, '当前没有可读取的世界书条目。');
    const search = field(page, '按书名、条目或原文筛选', 'filter', '', 'input', draw);
    const list = add(page, 'div', '', 'stack');
    function draw(query) {
        list.replaceChildren();
        const matches = rows.filter(row => [row.title,row.source,row.text].some(s => s.includes(query)));
        note(list, matches.length + ' 条可选 · 只复制所选原文，不会改动原书。');
        for (const [i, source] of matches.entries()) {
            const card = details(list, source.title + ' · ' + source.source, source.text);
            button(card, '复制到编辑表单', 'copy-' + i, () => ui.show(next => editor(next, definition(newId(), source))));
        }
    }
    draw('');
}

function transfer(ui) {
    const { prefs, page, panel, button, field, note, ask, newId, savePrefs } = ui;
    const out = panel(page);
    note(out, '勾选能力并复制导出文本，在另一个聊天的能力库粘贴。分组与原文一同复制，正文权限和生效记录不复制。');
    const checks = prefs.skills.filter(s => !s.deleted).map(s => ({
        id: s.id, el: field(out, s.name + (s.hidden ? '（隐藏）' : ''), 'select-' + s.id, false, 'check', () => { output.value = ''; }),
    }));
    const output = field(out, '导出文本', 'output', '', 'textarea', () => {});
    output.readOnly = true;
    button(out, '生成导出文本', 'export', () => {
        output.value = exportSkills(prefs, checks.filter(c => c.el.checked).map(c => c.id));
        output.select?.();
    });
    const box = panel(page);
    const input = field(box, '粘贴能力库 JSON', 'json', '', 'textarea');
    button(box, '预览导入', 'import', async () => {
        const next = importSkills(prefs, input.value, newId);
        const selected = next.skills.slice(prefs.skills.length);
        if (await ask('追加 ' + selected.length + ' 项能力？', '同名能力和分组将作为独立副本保留。',
            selected.map(s => [s.name, s.original, s.rule].join('\n')).join('\n\n'), '保存到能力库')) await savePrefs(next);
    });
}

function groups(ui) {
    const { page, prefs, line, field, button, savePrefs, newId, ask } = ui;
    const put = groups => savePrefs({ ...prefs, groups }, renderLibrary);
    const name = field(page, '新分组', 'group-name');
    button(page, '新增分组', 'add-group', () => put([...prefs.groups, { id: newId(), name: name.value }]));
    for (const [i,g] of prefs.groups.entries()) {
        const card = ui.panel(page);
        const title = field(card, '分组名称', 'group-' + i, g.name);
        const controls = line(card);
        button(controls, '改名', 'rename-' + i, () => put(prefs.groups.map(x => x === g ? { ...g, name: title.value } : x)));
        if (i) button(controls, '上移', 'up-' + i, () => put(swap(prefs.groups, i, i - 1)));
        button(controls, '删除分组', 'drop-' + i, async () => {
            if (await ask('删除分组？', '组内能力将移至未分组。', g.name, '删除分组', true)) await savePrefs(removeGroup(prefs, g.id));
        });
    }
}

function swap(rows, i, j) {
    const next = rows.slice();
    [next[i], next[j]] = [next[j], next[i]];
    return next;
}

export function creationTools(ui, tools, currentGroup = () => '') {
    const { button, host, guard, newId, go } = ui;
    button(tools, '手写能力', 'new', () => go(next => editor(next, definition(newId()))), 'primary');
    if (host.bookLibrary) {
        button(tools, '从世界书导入', 'books', async () => {
            const verify = guard();
            const catalog = await host.bookLibrary.list();
            verify();
            const initial = currentGroup();
            return go(next => showBookPicker(next, catalog, initial, editor));
        });
    } else if (host.listSources) {
        for (const [label,key,kind] of [['读取绑定世界书','books','world'],['读取全局启用书','global-books','world-global']]) {
            button(tools, label, key, async () => {
                const verify = guard();
                const rows = await host.listSources(kind);
                verify();
                return go(next => books(next, rows));
            });
        }
    }
}

export function renderLibrary(ui) {
    const { page, prefs, panel, line, button, field, details, note, go, ask, savePrefs } = ui;
    const tools = line(page);
    creationTools(ui, tools, () => group.value === '*' ? '' : group.value);
    button(tools, '管理分组', 'groups', () => go(groups));
    button(tools, '跨聊天导入导出', 'transfer-library', () => go(transfer));
    const filters = ui.libraryFilters;
    const choices = [['*','全部分组'], ...groupChoices(prefs)];
    const selectors = ui.add(page, 'div', '', 'pair');
    const group = field(selectors, '分组', 'group-filter', choices.some(([id]) => id === filters.group) ? filters.group : '*', choices, draw);
    const filter = field(selectors, '显示', 'view', filters.view ?? 'visible', [['visible','可发动'],['hidden','隐藏'],['deleted','回收站']], draw);
    const query = field(page, '搜索能力名称、原文或规则', 'skill-search', filters.query ?? '', 'input', draw);
    const list = ui.add(page, 'div', '', 'stack');
    function draw() {
        Object.assign(filters, { group: group.value, view: filter.value, query: query.value });
        const term = query.value.trim().toLowerCase();
        list.replaceChildren();
        const items = prefs.skills.filter(s => (group.value === '*' || s.group === group.value) &&
            [s.name, s.original, s.rule].some(text => text.toLowerCase().includes(term)) &&
            (s.deleted ? 'deleted' : s.hidden ? 'hidden' : 'visible') === filter.value);
        if (!items.length) note(list, '这里还没有能力。');
        for (const [i,s] of items.entries()) {
            const box = panel(list), index = prefs.skills.indexOf(s);
            ui.locate(box, 'skill:' + s.id);
            ui.add(box, 'strong', s.icon + ' ' + s.name);
            note(box, (prefs.groups.find(g => g.id === s.group)?.name ?? '未分组') + ' · ' +
                (s.mode === 'direct' ? '直接发动' : '指定对象'));
            details(box, '原文与提醒', s.original + '\n\n' + (s.rule || '无提醒规则'));
            const controls = line(box);
            const update = patch => savePrefs({ ...prefs, skills: prefs.skills.map(row => row === s ? { ...s, ...patch } : row) });
            if (s.deleted) {
                button(controls, '找回', 'restore-' + i, () => update({ deleted: false }));
                continue;
            }
            if (!s.hidden) button(controls, '发动', 'launch-' + i, () => ui.launch(s), 'primary');
            button(controls, '编辑', 'edit-' + i, () => go(next => editor(next, s)));
            const manage = s.hidden ? controls : line(details(box, '整理能力'));
            if (i) button(manage, '上移', 'move-' + i, () => savePrefs({ ...prefs,
                skills: swap(prefs.skills, index, prefs.skills.indexOf(items[i-1])) }));
            button(manage, s.hidden ? '显示' : '隐藏', 'hide-' + i, () => {
                if (s.hidden) filters.view = 'visible';
                return update({ hidden: !s.hidden });
            });
            button(manage, '移至回收站', 'delete-' + i, async () => {
                if (await ask('回收能力？', '已发动的效果保持原状。', s.name, '回收', true)) await update({ deleted: true });
            }, 'danger-text');
        }
    }
    draw();
}
