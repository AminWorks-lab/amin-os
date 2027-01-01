import { readLibrary, changePreset } from './library.js';

export function presetEditor(ui, options, quick, preferences, signal, changed) {
    const { add, field, button } = ui;
    let library, version, busy = false, recent = [];
    const area = add(options, 'div', 'stack');
    const notice = add(area, 'span', 'muted', '', 'library-status');
    function readStore() {
        const snapshot = preferences?.read() ?? { value: null, version: 0 };
        library = readLibrary(snapshot.value);
        version = snapshot.version;
    }
    try { readStore(); }
    catch (error) {
        notice.textContent = error.message;
        library = { writing: [], content: [], next: 1, trash: {} };
        preferences = null;
    }
    if (!preferences) notice.textContent ||= '当前环境只能在窗口内临时编辑预设。';
    const editors = [];
    function refresh() {
        quick.replaceChildren();
        for (const key of recent) {
            const editor = editors.find(e => e.items().some(x => x.id === key));
            if (!editor) continue;
            const item = editor.items().find(x => x.id === key);
            const active = editor.id() === key;
            const chip = button(quick, (active ? '✓ ' : '') + item.name, 'tag-' + quick.childElementCount,
                () => editor.select(active ? '' : key), 'quiet');
            chip.title = editor.title + ' · ' + item.name;
            chip.setAttribute('aria-pressed', String(active));
        }
        quick.hidden = !quick.childElementCount;
    }
    function make(key, title) {
        const writing = key === 'writing';
        const section = add(area, 'div', 'stack');
        const select = add(add(section, 'label', 'field', title), 'select', '', '', key + '-preset');
        const effective = add(section, 'span', 'muted', '', key + '-effective');
        effective.style.whiteSpace = 'pre-wrap';
        effective.style.overflowWrap = 'anywhere';
        const detail = add(section, 'details', '', '', key + '-library');
        add(detail, 'summary', '', '管理' + title);
        const box = add(detail, 'div', 'stack');
        const name = add(add(box, 'label', 'field', '名称'), 'input', '', '', key + '-name');
        name.type = 'text';
        name.maxLength = 40;
        const text = field(box, '预设要求', key + '-prompt', 3, '', '写下希望采用的具体要求');
        const state = add(box, 'span', 'muted', '', key + '-state');
        const actions = add(box, 'div', 'row');
        const drafts = new Map();
        const items = () => library[key];
        const item = id => items().find(x => x.id === id);
        let editing = '', selected = '';
        function changedEditor() {
            const source = item(editing);
            if (name.value !== (source?.name || '') || text.value !== (source?.text || ''))
                drafts.set(editing, { name: name.value, text: text.value });
            else drafts.delete(editing);
            drawState();
            if (editing && editing === selected) changed();
        }
        function drawState() {
            state.textContent = (item(editing) ? '正在编辑「' + item(editing).name + '」' : '新增预设') +
                (drafts.has(editing) ? ' · 尚未保存' : '');
            const chosen = item(selected);
            effective.textContent = !selected ? '' : selected === 'sample' ?
                '仅模仿已勾选聊天摘录的表达，最多取末尾 16 条。' : !chosen ? '预设已失效，请重新选择。' :
                    drafts.has(selected) ? '所选预设有未保存修改，请保存或放弃后生成。' : chosen.text || '未附加额外要求';
            effective.hidden = !selected;
            remove.disabled = copy.disabled = !editing;
            restore.hidden = !library.trash[key];
            restore.textContent = '恢复「' + (library.trash[key]?.name || '') + '」';
        }
        function edit(id) {
            editing = item(id) ? id : '';
            const current = drafts.get(editing) || item(editing);
            name.value = current?.name || '';
            text.value = current?.text || '';
            drawState();
        }
        function draw() {
            select.replaceChildren();
            add(select, 'option', '', '不指定').value = '';
            if (writing) add(select, 'option', '', '模仿近文').value = 'sample';
            for (const preset of items()) add(select, 'option', '', preset.name).value = preset.id;
            if (selected && selected !== 'sample' && !item(selected)) add(select, 'option', '', '已失效').value = selected;
            select.value = selected;
            edit(selected);
        }
        function choose(id, remember = true) {
            if (busy) { select.value = selected; return; }
            selected = id;
            if (remember && item(id)) recent = [id, ...recent.filter(x => x !== id)].slice(0, 5);
            draw();
            refresh();
            if (remember) changed();
        }
        async function apply(action) {
            if (busy) return;
            if (action === 'delete' && !section.ownerDocument.defaultView.confirm('删除「' + item(editing).name + '」？只能恢复最近删除的一项。')) return;
            let title = name.value;
            if (action === 'copy') {
                let number = 1;
                do { title = name.value.slice(0, 31) + ' 副本 ' + number++; }
                while (items().some(x => x.name === title));
            }
            const next = changePreset(library, key, action, { id: editing, name: title, text: text.value });
            busy = true;
            for (const control of area.querySelectorAll('button,input,textarea,select')) control.disabled = true;
            try {
                if (preferences) {
                    const result = await preferences.write(next.value, version);
                    if (signal.aborted) return;
                    version = result.version;
                }
                library = next.value;
                if (action === 'save') drafts.delete(editing);
                notice.textContent = preferences ? '本聊天预设库已保存。' : '本窗口临时生效。';
            } catch (error) {
                if (!signal.aborted) notice.textContent = '预设未保存，编辑仍在。' + error.message;
                return;
            } finally {
                busy = false;
                if (!signal.aborted) {
                    for (const control of area.querySelectorAll('button,input,textarea,select')) control.disabled = false;
                    for (const editor of editors) editor.drawState();
                }
            }
            choose(next.id);
        }
        button(actions, '新增', key + '-new', () => edit(''), 'quiet');
        button(actions, '保存并使用', key + '-save', () => apply('save'), 'primary');
        const copy = button(actions, '复制', key + '-copy', () => apply('copy'), 'quiet');
        button(actions, '放弃修改', key + '-discard', () => {
            drafts.delete(editing);
            edit(editing);
            changed();
        }, 'quiet');
        const remove = button(actions, '删除', key + '-delete', () => apply('delete'), 'quiet');
        const restore = button(actions, '恢复', key + '-restore', () => apply('restore'), 'quiet');
        name.oninput = text.oninput = changedEditor;
        select.onchange = () => choose(select.value);
        return {
            title, items, select: choose, id: () => selected, drawState,
            checked() {
                if (!selected || selected === 'sample') return '';
                if (!item(selected)) throw Error('请重新选择' + title + '。');
                if (drafts.has(selected)) throw Error('请先保存或放弃所选' + title + '的修改。');
                return item(selected).text;
            },
        };
    }
    const writing = make('writing', '文风');
    const content = make('content', '内容风格');
    editors.push(writing, content);
    return {
        read: () => ({ writingId: writing.id(), contentId: content.id(), recentStyles: [...recent] }),
        load(settings) {
            recent = [...settings.recentStyles];
            writing.select(settings.writingId, false);
            content.select(settings.contentId, false);
        },
        verify() {
            if (busy) throw Error('预设正在保存，请稍后再试。');
            if (preferences && ((writing.id() && writing.id() !== 'sample') || content.id()) && preferences.read().version !== version)
                throw Error('预设已在别处修改，请重新打开写作核对。');
            return { writing: writing.checked(), content: content.checked() };
        },
        busy: () => busy,
    };
}
