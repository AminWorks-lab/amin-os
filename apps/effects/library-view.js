import { definition, draftPrompt, draftText, exportSkills, importSkills, removeGroup, text, validateScope } from './library.js';
import { showBookPicker } from './book-view.js';
import { copyDefinitions } from './shared.js';

export const modes = [['targeted','指定对象'], ['direct','直接发动，无指定目标']];
const groupChoices = prefs => [['','未分组'], ...prefs.groups.map(g => [g.id, g.name])];

export function originalRuleButton(ui, parent, rule, original) {
    ui.button(parent, '复制原文到规则框编辑', 'rule-from-original', async () => {
        const text = original(), before = rule.value;
        if (!text?.trim()) throw Error('请先填写能力原文。');
        if (text.length > 8000) throw Error('原文超过 8000 字符。把规则留空就会使用完整原文，无需复制。');
        if (text === before) return ui.notice('提醒规则已经与原文相同。');
        const verify = ui.guard();
        if (before.trim() && !await ui.ask('用能力原文替换提醒规则？',
            '只替换表单里的规则，取消会保留原规则。', text, '替换规则')) return;
        verify();
        ui.assertActive?.();
        if (rule.value !== before || original() !== text) throw Error('原文或规则已变化，请重新核对。');
        rule.value = text;
        rule.oninput();
        ui.notice('原文已填入规则，可以继续编辑。');
    }, 'quiet');
}

function editor(ui, item, verifySource, area = ui.library.target, existing = false) {
    const { page, panel, add, field, button, note, host, savePrefs, signal, guard, mark } = ui;
    const prefs = ui.library.prefs(area);
    const box = panel(page);
    add(box, 'strong', area === 'shared' ? '编辑共用能力' : '编辑本聊天能力');
    note(box, area === 'shared' ? '保存后，同账号的其他聊天也会看到修改。已发动的记录不变。' :
        '仅影响本聊天今后发动的记录。读取剧情存档不会回退能力库。');
    const fields = {};
    const input = (key, label, type) => fields[key] = field(box, label, key, item[key], type);
    input('name', '能力名称');
    input('icon', '图标 · 文字符号');
    input('group', '所属分组', groupChoices(prefs));
    if (item.source) note(box, '副本来自 ' + item.source);
    input('original', '能力原文', 'textarea');
    input('mode', '默认方式', modes);
    input('command', '默认指令');
    input('scope', '默认范围（选填，每行一项）', 'textarea');
    input('condition', '解除条件');
    input('duration', '限时 · 剧情分钟，留空不限时');
    input('policy', '同一使用者、目标与范围再次发动时', [['independent','独立记录'],['refresh','刷新时限'],['stack','叠层并刷新时限']]);
    input('cap', '叠层上限 · 1 到 99');
    input('rule', '正文规则（选填）', 'textarea').placeholder = '留空时，正文使用发动时的能力原文';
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
        validateScope(data.scope);
        const skills = existing ?
            prefs.skills.map(s => s.id === data.id ? data : s) : [...prefs.skills, data];
        return savePrefs({ ...prefs, skills },renderLibrary,undefined,area);
    }, 'primary');
}

function books(ui, rows) {
    const { page, add, note, field, button, details, newLibraryId:newId } = ui;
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
    const { prefs, page, panel, button, field, note, ask, newLibraryId:newId, savePrefs } = ui;
    const out = panel(page);
    note(out,ui.library.target==='shared'?'导入和导出同账号共用库。':'导入和导出本聊天库。');
    note(out, '同账号各聊天可直接使用共用库。需要备份或换设备时，可勾选能力并导出分组、原文和规则。正文权限和生效记录不会导出。');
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
    const { page, prefs, line, field, button, savePrefs, newLibraryId:newId, ask } = ui;
    ui.note(page,ui.library.target==='shared'?'分组修改对同账号所有聊天生效。':'分组修改只影响本聊天。');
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
    const { button, host, guard, newLibraryId:newId, go } = ui;
    button(tools, '手写能力', 'new', () => go(next => editor(next, { ...definition(newId()), group:currentGroup() })), 'primary');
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

async function copyLibrary(ui, skill) {
    const {library,ask,guard,notice,savePrefs} = ui;
    const localCopy = skill && library.source(skill) === 'shared';
    const to = localCopy ? 'local' : 'shared';
    const from = library.prefs(localCopy ? 'shared' : 'local');
    const selected = skill ? [library.raw(skill)] : from.skills.filter(s=>!s.deleted && !s.hidden);
    const verify = guard();
    await library.verify(localCopy ? skill : null,verify);
    verify();
    const {next,added,skipped} = copyDefinitions(from,library.prefs(to),selected,()=>library.id(to));
    if (!added.length) return notice(skipped.length ?
        '目标库已有同源或重复能力（含隐藏和回收站），未覆盖。' : '本聊天没有可复制的可见能力。');
    const count = skipped.length ? '跳过 ' + skipped.length + ' 项同源或重复能力，不覆盖已有内容。' : '';
    if (!await ask(localCopy?'另存为本聊天专用？':'复制到同账号共用库？',
        (localCopy?'将保留共用原件，之后可单独编辑。':'只复制清单中的能力和对应分组，不含生效记录和提醒设置。其他聊天将能查看并编辑。')+count,
        ['复制 '+added.length+' 项',...added,...(skipped.length?['跳过',...skipped]:[])].join('\n'),
        localCopy?'另存到本聊天':'复制到共用库')) return;
    verify();
    await library.verify(localCopy ? skill : null,verify);
    verify();
    await savePrefs(next,renderLibrary,'已复制 '+added.length+' 项。'+count,to,to);
}

function scopeTools(ui) {
    const {library,page,button,line,note} = ui;
    if (!library.available) return;
    const bar = line(page);
    for (const [key,label] of [['all','全部'],['shared','共用'],['local','本聊天']]) {
        const selected = key===library.scope;
        const el = button(bar,label,'scope-'+key,()=>ui.scope(key),selected?'primary':'quiet');
        el.setAttribute?.('aria-pressed', String(selected));
    }
    button(bar,'重读共用库','shared-reload',()=>ui.reload(),'quiet');
    note(page,library.target==='shared'?'新增默认共用，修改共用项会影响其他聊天。':
        '新增、编辑和导入只影响本聊天。');
    if (library.ready && library.scope!=='shared' && library.local.skills.some(s=>!s.deleted&&!s.hidden))
        button(bar,'本聊天库复制到共用','publish-library',()=>copyLibrary(ui),'quiet');
}

export function renderLibrary(ui) {
    const { page, library, panel, line, button, field, details, note, go, ask, savePrefs } = ui;
    const prefs = library.visible;
    scopeTools(ui);
    const tools = line(page);
    creationTools(ui, tools, () => library.groupId(group.value));
    const filters = ui.libraryFilters;
    const manage = ui.add(page, 'div', '', 'stack', 'manager');
    const toggle = button(tools, '筛选与管理', 'filter-tools', () => {
        manage.hidden = !manage.hidden;
        toggle.setAttribute?.('aria-expanded',String(!manage.hidden));
    },'quiet');
    manage.hidden = !(filters.view && filters.view !== 'visible' || filters.group && filters.group !== '*');
    toggle.setAttribute?.('aria-expanded',String(!manage.hidden));
    const actions = line(manage);
    button(actions, '管理分组', 'groups', () => go(groups));
    button(actions, '导入导出', 'transfer-library', () => go(transfer));
    const choices = [['*','全部分组'], ...groupChoices(prefs)];
    if (library.scope==='all') for (let i=2;i<choices.length;i++)
        choices[i][1] += i-2 < library.local.groups.length?' · 本聊天':' · 共用';
    const selectors = ui.add(manage, 'div', '', 'pair');
    const group = field(selectors, '分组', 'group-filter', choices.some(([id]) => id === filters.group) ? filters.group : '*', choices, draw);
    const filter = field(selectors, '显示', 'view', filters.view ?? 'visible', [['visible','可发动'],['hidden','隐藏'],['deleted','回收站']], draw);
    const query = field(page, '搜索能力名称、原文或规则', 'skill-search', filters.query ?? '', 'search', draw);
    const list = ui.add(page, 'div', '', 'stack');
    function draw() {
        Object.assign(filters, { group: group.value, view: filter.value, query: query.value });
        toggle.textContent = group.value === '*' && filter.value === 'visible' ? '筛选与管理' : '已筛选 · 管理';
        const term = query.value.trim().toLowerCase();
        list.replaceChildren();
        const items = prefs.skills.filter(s => (group.value === '*' || s.group === group.value) &&
            [s.name, s.original, s.rule].some(text => text.toLowerCase().includes(term)) &&
            (s.deleted ? 'deleted' : s.hidden ? 'hidden' : 'visible') === filter.value);
        if (!items.length) note(list, '这里还没有能力。');
        for (const [i,s] of items.entries()) {
            const box = panel(list), area = library.source(s), shared = area==='shared';
            const raw = library.raw(s), source = library.prefs(area), index = source.skills.indexOf(raw);
            ui.locate(box, 'skill:' + s.id);
            ui.add(box, 'strong', s.icon + ' ' + s.name);
            note(box, (library.available ? shared ? '共用 · ' : '本聊天 · ' : '') +
                (prefs.groups.find(g => g.id === s.group)?.name ?? '未分组') + ' · ' +
                (s.mode === 'direct' ? '直接发动' : '指定对象'));
            details(box, '原文与提醒', s.original + '\n\n' + (s.rule || '正文默认使用能力原文'));
            const controls = line(box);
            const put = skills => savePrefs({ ...source, skills },renderLibrary,undefined,area);
            const update = patch => put(source.skills.map(row => row === raw ? { ...raw, ...patch } : row));
            if (s.deleted) {
                button(controls, '找回', 'restore-' + i, () => update({ deleted: false }));
                button(controls, '彻底删除', 'purge-' + i, async () => {
                    if (await ask(shared?'彻底删除共用能力？':'彻底删除本聊天能力？',
                        (shared?'同账号所有聊天都会移除这项共用能力。':'只移除本聊天的能力定义。') +
                        '无法找回，已发动的记录和世界书原文保持原状。',s.name,'彻底删除',true))
                        await put(source.skills.filter(row => row !== raw));
                },'danger-text');
                continue;
            }
            if (!s.hidden) button(controls, '发动', 'launch-' + i, () => ui.launch(s), 'primary');
            button(controls, shared?'编辑共用':'编辑', 'edit-' + i, async () => {
                if (shared) await ui.verifySkill(s);
                return go(next => editor(next,raw,shared ? verify=>library.verify(s,verify) : undefined,area,true));
            });
            if (shared && !s.hidden) button(controls,'另存到本聊天','copy-local-'+i,()=>copyLibrary(ui,s),'quiet');
            if (!shared && library.ready && !s.hidden)
                button(controls,'复制到共用','copy-shared-'+i,()=>copyLibrary(ui,s),'quiet');
            const manage = s.hidden ? controls : line(details(box, '整理能力'));
            const previous=items[i-1];
            if (previous && library.source(previous)===area) button(manage, '上移', 'move-' + i, () =>
                put(swap(source.skills,index,source.skills.indexOf(library.raw(previous)))));
            button(manage, s.hidden ? '显示' : '隐藏', 'hide-' + i, () => {
                if (s.hidden) filters.view = 'visible';
                return update({ hidden: !s.hidden });
            });
            button(manage, '移至回收站', 'delete-' + i, async () => {
                if (await ask(shared?'回收共用能力？':'回收能力？', (shared?'同账号所有聊天都将无法再发动这项共用能力。':'') +
                    '已发动的效果保持原状。', s.name, '回收', true)) await update({ deleted: true });
            }, 'danger-text');
        }
    }
    draw();
}
