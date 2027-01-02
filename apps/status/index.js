import { asText, describe, difference, types, valueError } from './model.js';
import { preferencesOf } from './templates.js';
import { mountTools } from './tools.js';
import { mountPermissions } from './permissions.js';
import { mountFloorRecords } from './floor-records.js';

function lines(text) {
    return text === '' ? [] : text.split(/\r\n?|\n/u);
}

function converted(field, type) {
    const text = asText(field);
    if (type === 'text') return { value: text };
    if (type === 'list') return { value: lines(text) };
    if (type === 'number' && field.type === 'progress') {
        return { value: field.value.current, warning: '将保留当前值，移除原有上限。' };
    }
    if (type === 'boolean') {
        if (/^(?:1|true|是|已勾选)$/iu.test(text)) return { value: true };
        if (/^(?:0|false|否|未勾选)$/iu.test(text)) return { value: false };
    }
    const raw = field.type === 'boolean' ? (field.value ? '1' : '0') : text;
    if (type === 'number' && !valueError('number', raw)) return { value: raw };
    if (type === 'progress') {
        const pair = raw.split('/').map(item => item.trim());
        if (pair.length === 2 && pair.every(item => !valueError('number', item))) {
            return { value: { current: pair[0], max: pair[1] } };
        }
        if (!valueError('number', raw)) {
            const aboveDefault = !raw.startsWith('-') && valueError('progress', { current: raw, max: '100' });
            const max = field.type === 'boolean' ? '1' : aboveDefault ? raw : '100';
            return { value: { current: raw, max } };
        }
    }
    const replacement = { number: '', boolean: false, progress: { current: '0', max: '100' } };
    return { value: replacement[type], warning: text ? '原值无法直接转换，将重置这一项的值。' : '' };
}

export function mountEditor(root, options) {
    const { value, readOnly, change, signal, confirm, notice, preferences,
        newId = () => crypto.randomUUID() } = options;
    if (signal?.aborted) return () => {};
    const doc = root.ownerDocument;
    const saved = structuredClone(options.saved ?? value);
    const fieldsById = state => new Map(state.groups.flatMap(g => g.fields.map(field => [field.id, field])));
    const baseline = fieldsById(saved);
    const jump = options.focusId;
    if (jump) options.assertActive?.();
    const focused = jump && baseline.has(jump) && value.groups.find(group => group.fields.some(field => field.id === jump));
    let focusBox, opened = focused?.id;
    const previous = options.previousSaved && fieldsById(options.previousSaved);
    let closed = false, pending = false, revision = 0, overview = !!readOnly, organizing = false;
    let tools, permissions, nav, updateWorkspace, layout;
    const locks = new Map();

    function add(parent, tag, classes = '', id = '', text = '') {
        const node = doc.createElement(tag);
        if (id) node.dataset.testid = 'status-' + id;
        if (classes) node.className = classes;
        if (text) node.textContent = text;
        parent.append(node);
        return node;
    }
    const container = add(root, 'div', 'stack status-workspace', 'editor');
    add(container, 'style', '', '', `
        .status-workspace { overflow-wrap:anywhere; min-width:0; }
        .status-workspace :is(input,select,button,textarea,progress) { max-width:100%; }
        .status-workspace .status-copy { white-space:pre-wrap; overflow:auto; max-height:18rem; }
        .status-workspace .status-compact { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,2fr); gap:6px; }
        .status-workspace .status-compact > progress { grid-column:2; }
        .status-workspace .status-profile { border-inline-start:3px solid var(--brand); }
        .status-workspace .status-profile h3 { text-align:center; }
        .status-workspace .status-profile summary { text-align:center; }
        .status-workspace .status-group > summary { cursor:pointer; font-weight:650; }
        .status-workspace .status-group[open] > summary { margin-bottom:8px; }
        .status-workspace .status-compact > .badge { grid-column:2; justify-self:start; white-space:normal; }
        .status-workspace .status-profile .field { border-top:1px solid var(--line); padding-top:8px; }
    `);
    const active = () => !closed && !signal?.aborted && root.contains(container) && root.isConnected !== false;
    const paged = !!(options.pages && container.prepend);
    const home = paged && add(container, 'div', 'stack status-home', 'home');
    const editing = !readOnly && paged && add(container, 'div', 'stack', 'editing');
    const generator = !readOnly && paged && add(container, 'div', 'stack', 'generation');
    const archive = paged ? add(container, 'div', 'stack', 'archive') : container;
    const settings = paged ? add(container, 'div', 'stack', 'settings') : container;
    const refreshArea = options.refreshSaved && add(archive, 'div', 'row');
    const releaseRecords = options.floorRecords && mountFloorRecords({ root: archive, add, floorRecords: options.floorRecords,
        floor: options.floor, active, assertActive: options.assertActive });
    const policyArea = !readOnly && add(settings, 'div', 'stack');
    let page = home || add(container, 'div', 'stack');
    if (paged) overview = true;
    const report = error => { if (active()) notice(error.message || '未完成操作，请重试。', true); };
    const { data, save: persist } = preferencesOf(preferences, notice, active);
    const folded = new Set(data.folded);
    // Opening a search result must not change the saved folding preference.
    const isFolded = id => folded.has(id) && id !== opened;
    function mark(box, field) {
        if (!focused || field.id !== jump) return;
        focusBox = box;
        add(box, 'span', 'badge', 'focus', '已定位');
    }
    async function save(patch) {
        try {
            const writing = persist(patch);
            if (patch.remind || patch.locked) permissions?.sync();
            await writing;
        }
        catch (error) {
            if (!active()) return;
            folded.clear();
            for (const id of data.folded) folded.add(id);
            if (layout) layout.value = data.layout;
            tools?.invalidate();
            tools?.renderFields();
            permissions?.sync();
            draw();
            throw Error('偏好未保存，请重新打开后核对。' + error.message);
        }
    }
    function onLock(id, checked) {
        const locked = new Set(data.locked);
        if (checked) locked.add(id);
        else locked.delete(id);
        if (locks.has(id)) locks.get(id).checked = checked;
        tools?.invalidate();
        const writing = save({ locked: [...locked] });
        tools?.renderFields();
        return writing;
    }
    const remember = patch => save(patch).catch(report);

    function bind(node, event, action) {
        node[event] = () => {
            if (readOnly || container.inert || !active() || !container.contains(node)) return;
            try { action()?.catch?.(report); } catch (error) { report(error); }
        };
    }
    function button(parent, title, id, action, classes = '', label = title) {
        const node = add(parent, 'button', classes, id, title);
        node.type = 'button';
        node.setAttribute('aria-label', label);
        bind(node, 'onclick', action);
        return node;
    }
    function input(parent, id, label, initial, update, classes = '') {
        const node = add(parent, 'input', classes, id);
        node.type = 'text';
        node.value = initial;
        node.setAttribute('aria-label', label);
        bind(node, 'oninput', () => {
            update(node.value);
            changed();
        });
        return node;
    }
    function changed() {
        revision++;
        tools?.invalidate();
        change(value);
    }
    function revise(focus) {
        changed();
        if (active()) draw(focus);
    }
    async function ask(options, apply) {
        if (pending) return;
        pending = true;
        const expected = revision;
        try {
            const accepted = await confirm({ ...options, dangerous: true });
            if (accepted === true && active() && expected === revision) apply();
        } catch (error) {
            if (active()) notice(error.message || '未完成操作，请重试。', true);
        } finally {
            pending = false;
        }
    }

    function progress(parent, value) {
        if (valueError('progress', value)) return;
        const bar = add(parent, 'progress');
        bar.max = Number(value.max);
        bar.value = Number(value.current);
        bar.setAttribute('aria-label', '进度 ' + value.current + ' / ' + value.max);
        bar.style.width = '100%';
        bar.style.accentColor = 'var(--brand)';
    }
    function savedDelta(field) {
        const current = baseline.get(field.id);
        return previous && current ? difference(previous.get(field.id), current) : '';
    }
    function preview(group, i) {
        const details = add(page, 'details', 'panel status-group' + (data.layout === 'profile' ? ' status-profile' : ''), 'group-' + i);
        const heading = add(details, 'summary', '', 'fold-' + i);
        add(heading, 'span', '', 'title-' + i, group.title || '未命名分组');
        add(heading, 'span', 'muted', '', ' · ' + group.fields.length + ' 项');
        details.open = !isFolded(group.id);
        details.ontoggle = () => {
            if (!active() || container.inert || !page.contains(details) || details.open === !isFolded(group.id)) return;
            if (opened === group.id) opened = undefined;
            if (details.open) folded.delete(group.id);
            else folded.add(group.id);
            if (!readOnly) void remember({ folded: [...folded] });
        };
        const card = add(details, 'div', 'stack');
        if (!group.fields.length) add(card, 'p', 'muted', '', '暂无字段');
        group.fields.forEach((field, j) => {
            const key = i + '-' + j;
            const box = add(card, 'div', data.layout === 'compact' ? 'status-compact' : 'field');
            mark(box, field);
            add(box, 'span', 'muted', 'name-' + key, field.name || '未命名');
            const body = add(box, 'div', '', 'value-' + key);
            body.style.whiteSpace = 'pre-wrap';
            if (field.type === 'list' && field.value.length > 6) {
                body.textContent = field.value.slice(0, 6).join('\n');
                const extra = add(body, 'details');
                if (focused && field.id === jump) extra.open = true;
                add(extra, 'summary', '', '', '还有 ' + (field.value.length - 6) + ' 项');
                add(extra, 'div', '', '', field.value.slice(6).join('\n'));
            } else body.textContent = asText(field) || '（空白）';
            const diff = readOnly ? '' : difference(baseline.get(field.id), field);
            const recorded = savedDelta(field);
            if (diff || recorded) add(box, 'span', 'badge', 'delta-' + key, diff || '上次保存 · ' + recorded);
            if (field.type === 'progress') progress(box, field.value);
        });
    }
    function editValue(box, field, key, prefix) {
        const id = 'value-' + key;
        const controls = add(box, 'div', field.type === 'progress' ? 'row' : 'field');
        const metric = add(box, 'div', 'notice', 'feedback-' + key);
        const diff = add(box, 'span', 'muted', 'delta-' + key);
        let editor, upperBound;
        function feedback() {
            const message = valueError(field.type, field.value);
            const recorded = savedDelta(field);
            diff.textContent = message ? '' : difference(baseline.get(field.id), field) || (recorded && '上次保存 · ' + recorded);
            diff.hidden = !diff.textContent;
            metric.replaceChildren();
            metric.className = 'notice' + (message ? ' error' : '');
            if (message) metric.textContent = message;
            else if (field.type === 'progress') progress(metric, field.value);
            editor.setAttribute('aria-invalid', String(!!message));
            upperBound?.setAttribute('aria-invalid', String(!!message));
        }
        if (field.type === 'boolean') {
            const check = add(controls, 'label', 'check');
            editor = add(check, 'input', '', id);
            editor.type = 'checkbox';
            editor.checked = field.value;
            editor.setAttribute('aria-label', prefix + '勾选');
            const text = add(check, 'span', '', '', asText(field));
            bind(editor, 'onchange', () => {
                field.value = editor.checked;
                text.textContent = asText(field);
                feedback();
                changed();
            });
        } else if (field.type === 'progress') {
            for (const [part, title] of [['current', '当前值'], ['max', '上限']]) {
                const label = add(controls, 'label', 'field stretch', '', title);
                const node = input(label, part === 'current' ? id : 'max-' + key, prefix + title,
                    field.value[part], text => { field.value[part] = text; feedback(); });
                node.inputMode = 'decimal';
                if (part === 'current') editor = node;
                else upperBound = node;
            }
        } else if (field.type === 'number') {
            editor = input(controls, id, prefix + '数值', field.value, text => { field.value = text; feedback(); });
            editor.inputMode = 'decimal';
            editor.placeholder = '输入数字';
        } else {
            const list = field.type === 'list';
            editor = add(controls, 'textarea', '', id);
            editor.value = asText(field);
            editor.rows = list ? 3 : Math.min(5, editor.value.split('\n').length);
            editor.style.minHeight = '44px';
            editor.setAttribute('aria-label', prefix + types[field.type] + '内容');
            editor.placeholder = list ? '每行填写一项' : '填写内容';
            bind(editor, 'oninput', () => {
                field.value = list ? lines(editor.value) : editor.value;
                feedback();
                changed();
            });
        }
        feedback();
    }
    function editField(parent, group, i, field, j) {
        const key = i + '-' + j, prefix = '第 ' + (i + 1) + ' 组第 ' + (j + 1) + ' 项的';
        const box = add(parent, 'div', 'field');
        mark(box, field);
        box.style.borderTop = '1px solid var(--line)';
        box.style.paddingTop = '12px';
        const row = add(box, 'div', 'row');
        const name = input(row, 'name-' + key, prefix + '名称', field.name, text => { field.name = text; }, 'stretch');
        name.placeholder = '名称，如余额';
        const select = add(row, 'select', '', 'type-' + key);
        select.style.width = '84px';
        select.setAttribute('aria-label', prefix + '类型');
        for (const [type, label] of Object.entries(types)) add(select, 'option', '', '', label).value = type;
        select.value = field.type;
        bind(select, 'onchange', () => {
            const next = select.value;
            if (next === field.type || !Object.hasOwn(types, next)) return;
            select.value = field.type;
            const convertedValue = converted(field, next);
            const apply = () => {
                field.type = next;
                field.value = convertedValue.value;
                revise('value-' + key);
            };
            if (convertedValue.warning) {
                void ask({ title: '改为' + types[next] + '？', description: convertedValue.warning,
                    preview: asText(field), accept: '转换类型' }, apply);
            } else apply();
        });
        button(row, '移除', 'remove-' + key, () => ask({
            title: '移除“' + (field.name || '未命名项') + '”？',
            description: '将从当前草稿移除这一项，保存后生效。',
            preview: asText(field), accept: '移除这一项',
        }, () => {
            group.fields.splice(j, 1);
            revise('add-' + i);
        }), 'danger-text', '移除' + (field.name || '未命名项'));
        editValue(box, field, key, prefix);
        if (organizing) {
            const actions = add(box, 'div', 'row');
            order(actions, group.fields, j, 'field-' + key, 'name-' + i + '-');
            const move = add(actions, 'select', 'stretch', 'move-' + key);
            move.setAttribute('aria-label', prefix + '移至分组');
            add(move, 'option', '', '', '移至其他组…').value = '';
            value.groups.forEach((g, n) => {
                if (g !== group) add(move, 'option', '', '', (n + 1) + ' · ' + g.title).value = String(n);
            });
            move.disabled = value.groups.length < 2;
            bind(move, 'onchange', () => {
                if (!move.value) return;
                const n = Number(move.value), target = value.groups[n];
                move.value = '';
                if (!target || group === target) return;
                const apply = () => {
                    group.fields.splice(j, 1);
                    target.fields.push(field);
                    if (folded.delete(target.id)) void remember({ folded: [...folded] });
                    revise('name-' + n + '-' + (target.fields.length - 1));
                };
                if (target.fields.some(item => item.name.trim() === field.name.trim())) {
                    return ask({ title: '目标组已有同名项', description: '两项都会保留，移入后可另行改名。',
                        preview: target.title + ' · ' + field.name + '\n' + asText(field), accept: '保留两项' }, apply);
                }
                apply();
            });
            const lock = add(actions, 'label', 'check');
            const checkbox = add(lock, 'input', '', 'lock-' + key);
            checkbox.type = 'checkbox';
            checkbox.checked = data.locked.includes(field.id);
            locks.set(field.id, checkbox);
            add(lock, 'span', '', '', '禁止联动修改');
            bind(checkbox, 'onchange', () => onLock(field.id, checkbox.checked));
        }
    }

    function order(row, items, position, key, focus) {
        for (const step of [-1, 1]) {
            const at = position + step;
            const control = button(row, step < 0 ? '上移' : '下移', (step < 0 ? 'up-' : 'down-') + key, () => {
                if (at < 0 || at >= items.length) return;
                [items[position], items[at]] = [items[at], items[position]];
                revise(focus + at);
            });
            control.disabled = at < 0 || at >= items.length;
        }
    }

    function groupEditor(group, i) {
        const card = add(page, 'section', 'panel stack', 'group-' + i);
        const row = add(card, 'div', 'row');
        const title = input(row, 'title-' + i, '第 ' + (i + 1) + ' 组的名称', group.title,
            text => { group.title = text; }, 'stretch');
        title.placeholder = '分组名称';
        title.style.fontWeight = '650';
        if (organizing) order(row, value.groups, i, 'group-' + i, 'title-');
        const body = add(card, 'div', 'stack');
        const fold = add(row, 'button', 'quiet', 'fold-' + i);
        fold.type = 'button';
        function toggle() {
            body.hidden = isFolded(group.id);
            fold.textContent = body.hidden ? '展开 ' + group.fields.length + ' 项' : '收起';
            fold.setAttribute('aria-expanded', String(!body.hidden));
        }
        bind(fold, 'onclick', () => {
            if (isFolded(group.id)) folded.delete(group.id);
            else folded.add(group.id);
            if (opened === group.id) opened = undefined;
            toggle();
            void remember({ folded: [...folded] });
        });
        toggle();
        group.fields.forEach((field, j) => editField(body, group, i, field, j));
        const actions = add(body, 'div', 'row');
        button(actions, '添加一项', 'add-' + i, () => addField(group, i));
        button(actions, '复制分组', 'duplicate-group-' + i, () => {
            const copy = structuredClone(group);
            copy.id = newId();
            for (const field of copy.fields) field.id = newId();
            const base = group.title.trim() || '分组';
            let count = 1;
            do { copy.title = base + ' 副本 ' + count++; }
            while (value.groups.some(row => row.title.trim() === copy.title));
            value.groups.splice(i + 1, 0, copy);
            revise('title-' + (i + 1));
            notice('已复制分组、字段和当前值，请修改组名。原字段的引用、锁定和正文权限不会复制。');
        }, 'quiet');
        add(actions, 'span', 'spacer');
        button(actions, '删除分组', 'remove-group-' + i, () => ask({
            title: '删除“' + (group.title || '未命名分组') + '”？',
            description: '这个分组和其中的 ' + group.fields.length + ' 项将从草稿移除，保存后生效。',
            preview: describe({ groups: [group] }), accept: '删除分组',
        }, () => {
            value.groups.splice(i, 1);
            folded.delete(group.id);
            revise(value.groups.length ? 'add-group' : 'add');
        }), 'danger-text');
    }
    function addField(group, i) {
        const j = group.fields.length;
        group.fields.push({ id: newId(), name: '', type: 'text', value: '' });
        revise('name-' + i + '-' + j);
    }
    function addGroup(firstItem) {
        const i = value.groups.length;
        const group = { id: newId(), title: firstItem ? '日常' : '分组 ' + (i + 1), fields: [] };
        value.groups.push(group);
        if (firstItem) addField(group, i);
        else revise('title-' + i);
    }
    function templateShortcut(actions) {
        button(actions, '状态模板', 'open-templates', () => {
            nav?.select('settings');
            return tools?.openTemplates();
        }, 'quiet');
    }
    function assistantShortcut(actions) {
        templateShortcut(actions);
        const update = saved.groups.length > 0;
        button(actions, update ? '按现有剧情更新状态' : '按设定建档', 'open-assistant', () => {
            const panel = container.querySelector('[data-testid="status-assistant"]');
            const mode = panel.querySelector('[data-testid="status-mode"]');
            const target = update ? 'update' : 'fill';
            if (mode.value !== target) {
                mode.value = target;
                mode.onchange();
            }
            panel.open = true;
            mode.focus();
            panel.scrollIntoView?.({ block: 'start' });
        });
    }
    function draw(focus) {
        locks.clear();
        page.replaceChildren();
        if (jump && !focused) add(page, 'p', 'notice', 'missing-focus', '当前进度找不到这个状态字段，请重新选择。');
        if (paged && overview) {
            if (value.groups.length) value.groups.forEach(preview);
            else if (readOnly) add(page, 'p', 'muted', '', '这里还没有记录。');
            else {
                const row = add(page, 'div', 'row status-start');
                button(row, '按设定生成', 'open-assistant', () => nav.select('generate'), 'primary');
                button(row, '手动添加', 'add', () => { nav.select('edit'); addGroup(true); });
                if (options.sharedLibrary) templateShortcut(row);
            }
            return;
        }
        if (!value.groups.length) {
            if (readOnly) { add(page, 'p', 'muted', '', '这里还没有记录。'); return; }
            const empty = add(page, 'section', 'panel stack');
            add(empty, 'h3', '', '', '想记下什么？');
            add(empty, 'p', 'sub', '', '可以从余额、地点或一份清单开始，之后随时调整。');
            const actions = add(empty, 'div', 'row');
            button(actions, '添加第一项', 'add', () => addGroup(true), 'primary');
            button(actions, '自定义分组', 'add-group', () => addGroup(false));
            if (!paged) assistantShortcut(actions);
            else if (options.sharedLibrary) templateShortcut(actions);
        } else {
            if (!readOnly || options.floor || options.refreshSaved || preferences) {
                const actions = add(page, 'div', 'row');
                if (!overview) {
                    button(actions, '添加分组', 'add-group', () => addGroup(false));
                    if (paged && options.sharedLibrary) templateShortcut(actions);
                    button(actions, organizing ? '完成整理' : '整理与锁定', 'organize', () => {
                        organizing = !organizing;
                        draw('organize');
                    }, 'quiet');
                } else {
                    const select = add(actions, 'select', 'stretch', 'layout');
                    select.setAttribute('aria-label', '简览样式');
                    for (const [mode, title] of [['cards', '卡片'], ['compact', '紧凑'], ['profile', '人物档案']]) {
                        add(select, 'option', '', '', title).value = mode;
                    }
                    select.value = data.layout;
                    select.onchange = () => {
                        if (!active() || container.inert || !page.contains(select)) return;
                        if (readOnly) data.layout = select.value;
                        else void remember({ layout: select.value });
                        draw('layout');
                    };
                }
                if (readOnly) add(actions, 'span', 'muted', '', '样式和折叠仅本次查看生效。');
                else if (!paged) {
                    assistantShortcut(actions);
                    add(actions, 'span', 'spacer');
                    button(actions, overview ? '返回编辑' : '简览', 'overview', () => {
                        overview = !overview;
                        draw('overview');
                    }, 'quiet');
                }
            }
            if (!paged && previous) add(page, 'p', 'muted', 'comparison', '上次保存与当前分支前一个不同的已存状态相比。' +
                (readOnly ? '' : '编辑后，变化标记优先显示草稿相对已存值的差异。'));
            value.groups.forEach(overview ? preview : groupEditor);
        }
        if (focus) {
            const target = page.querySelector('[data-testid="status-' + focus + '"]');
            target?.focus();
            if (focus.startsWith('title-')) target?.select();
        }
    }
    function dispose() {
        if (closed) return;
        closed = true;
        signal?.removeEventListener('abort', dispose);
        releaseRecords?.();
        tools?.dispose();
        container.remove();
    }
    if (refreshArea) {
        const refresh = add(refreshArea, 'button', 'quiet', 'refresh', readOnly ? '刷新本楼状态' : '刷新已存状态');
        refresh.type = 'button';
        add(refreshArea, 'span', 'muted', '', '重读当前候选，重新加载会清空临时选材和表单。');
        refresh.onclick = async () => {
            if (!active() || refresh.disabled) return;
            if (pending || JSON.stringify(saved) !== JSON.stringify(value)) {
                return notice('请先完成操作并保存或放弃草稿，再刷新状态。', true);
            }
            refresh.disabled = true;
            container.inert = true;
            try {
                options.assertActive?.();
                tools?.invalidate();
                await options.refreshSaved();
            } catch (error) { report(error); }
            finally {
                if (active()) {
                    container.inert = false;
                    refresh.disabled = false;
                }
            }
        };
    }
    if (paged) {
        const label = add(settings, 'label', 'field', '', '状态栏排版');
        settings.prepend(label);
        layout = add(label, 'select', '', 'layout');
        for (const [mode, title] of [['cards', '卡片'], ['compact', '紧凑'], ['profile', '人物档案']]) {
            add(layout, 'option', '', '', title).value = mode;
        }
        layout.value = data.layout;
        layout.onchange = () => {
            if (!active() || container.inert) return;
            if (readOnly) data.layout = layout.value;
            else void remember({ layout: layout.value });
            if (overview) draw();
        };
        if (readOnly) add(settings, 'p', 'muted', '', '排版和折叠仅本次查看生效。');
        if (previous) add(archive, 'p', 'muted', 'comparison', '变化标记与本分支上一次不同的已存状态相比，编辑时优先显示草稿变化。');
        updateWorkspace = options.workspace?.(archive, settings);
    }
    function ensureTools() {
        if (readOnly || tools) return;
        if (baseline.size || data.remind.length) {
            permissions = mountPermissions({ root: policyArea, add, button, bind, active, confirm, data, save, saved, onLock });
        } else policyArea.hidden = true;
        tools = mountTools({
            ...options, saved, newId, data, save, add, bind, button, active,
            root: add(settings, 'div', 'stack'), generator, revision: () => revision,
            apply(next) { nav?.select('edit'); value.groups = next.groups; overview = false; revise(); },
        });
    }
    function switchPage(key) {
        const edit = nav?.bar.querySelector('[data-testid="status-tab-edit"]');
        updateWorkspace?.({ info: key === 'history' || key === 'edit', edit: key === 'edit', display: key === 'view',
            archive: key === 'history',
            showDraft(dirty) {
                if (!edit) return;
                edit.toggleAttribute('data-draft', dirty);
                edit.setAttribute('aria-label', dirty ? '编辑，有未保存的修改' : '编辑');
            },
            resume: () => nav.select('edit'), restored: () => nav.select('view') });
        if (key === 'settings' || key === 'generate') ensureTools();
        if (key === 'generate') tools?.open?.();
        if (key !== 'view' && key !== 'edit') return;
        if (overview === (key === 'view') && page.childElementCount) return;
        page.replaceChildren();
        overview = key === 'view';
        page = overview ? home : editing;
        draw();
    }
    if (paged) {
        nav = options.pages(container, {
            prefix: 'status', label: '状态栏', initial: 'view',
            tabs: [
                { key: 'view', label: '状态', panel: home },
                !readOnly && { key: 'edit', label: '编辑', panel: editing },
                !readOnly && { key: 'generate', label: '生成', panel: generator },
                (!readOnly || refreshArea || releaseRecords || previous) && { key: 'history', label: '历史', panel: archive },
                { key: 'settings', label: '设置', panel: settings },
            ].filter(Boolean),
            onChange: switchPage,
        });
        switchPage(nav.current);
    } else { ensureTools(); draw(); }
    focusBox?.scrollIntoView?.({ block: 'center' });
    signal?.addEventListener('abort', dispose, { once: true });
    return dispose;
}
