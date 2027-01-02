import { definition, requireValue } from './library.js';
import { appendSkills, bookRows, verifyBook } from './book-import.js';

const pageSize = 20;
const rank = book => book.sources.length ? 0 : book.global ? 1 : 2;
const lower = text => text.trim().toLowerCase();

export function showBookPicker(ui, catalog, group, edit) {
    const { page, add, button, line, field, note, host, guard } = ui;
    const form = add(page, 'div', '', 'book-import stack');
    add(form, 'strong', '从世界书导入能力' + (ui.library?.available ?
        ui.library.target === 'shared' ? ' · 同账号共用' : ' · 本聊天专用' : ''));
    if (!catalog.books.length) return note(page, '找不到可读取的世界书。请检查酒馆中的世界书或绑定。');
    const choices = [...catalog.books].sort((a, b) => rank(a) - rank(b)).map(book => {
        const labels = [...book.sources];
        if (book.global) labels.push('全局已启用');
        return [book.key, book.name + ' · ' + (labels.join(' / ') || '其他世界书')];
    });
    if (!catalog.complete) note(form, '酒馆只提供了部分书目，未列出的书可先绑定到当前聊天。');
    let shown = '', selected = new Set(), ticket = 0;
    const shelf = add(form, 'div', '', 'book-import-shelf');
    const picker = field(shelf, '选择世界书', 'book', '', [['', '请选择一本世界书'], ...choices], key => load(key));
    host.mountBookSearch?.(picker);
    const bar = line(form);
    const status = note(bar, '选书后才会读取条目。', 'book-status');
    const refresh = button(bar, '重读本书', 'book-reload', () => load(shown), 'quiet', () => !!shown);
    const area = add(form, 'div', '', 'stack');

    function reveal(section) {
        // Only scroll this editor. Calling scrollIntoView here also moves the
        // actual chat when the app is embedded underneath a message.
        const scroller = form.closest?.('.inline-content, .content');
        if (!scroller) return;
        const viewport = scroller.getBoundingClientRect();
        const header = scroller.querySelector('.progress-header');
        const from = header && scroller.ownerDocument.defaultView.getComputedStyle(header).position === 'sticky'
            ? header.getBoundingClientRect().height + parseFloat(scroller.ownerDocument.defaultView.getComputedStyle(scroller).paddingTop)
            : 0;
        const first = section.querySelector('.book-entry');
        const offset = (scroller.clientHeight < 310 && first ? first : section).getBoundingClientRect().top;
        const top = viewport.top + from + 8;
        if (offset > top) scroller.scrollTop += offset - top;
    }

    async function load(key) {
        const attempt = ++ticket;
        const active = () => attempt === ticket && !ui.signal.aborted && page.contains(area);
        // Reload can supersede an in-flight save check without changing the field.
        ui.mark(selected.size > 0);
        const verify = guard();
        area.inert = true;
        try {
            if (!key) return;
            if (selected.size && !await ui.ask(key === shown ? '重新读取本书？' : '切换世界书？',
                '读取成功后会清空本次勾选。已入库的能力不受影响。', '已勾选 ' + selected.size + ' 项', '继续读取')) return;
            verify();
            if (!active()) return;
            status.textContent = '正在读取所选世界书…';
            const book = structuredClone(await host.bookLibrary.read(key));
            verify();
            if (!active()) return;
            requireValue(book.key === key && typeof book.token === 'string' && book.token &&
                Array.isArray(book.rows), '无法确认所选世界书，请刷新目录。');
            const section = page.ownerDocument.createElement('div');
            section.className = 'stack';
            const picks = new Set();
            renderEntries(ui, section, book, picks, group, edit);
            area.replaceChildren();
            area.append(section);
            shown = key;
            selected = picks;
            ui.mark(false);
            reveal(section);
        } catch (error) {
            if (active()) ui.notice(error.message || '读取失败，请重试。', true);
        } finally {
            if (active()) {
                area.inert = false;
                picker.value = shown;
                refresh.disabled = !shown;
                status.textContent = shown ? '只复制勾选的条目，不改原书。' : '选书后才会读取条目。';
            }
        }
    }
}

function renderEntries(ui, root, book, selected, initialGroup, edit) {
    const { add, button, line, note, details, field, prefs, host } = ui;
    const newId = ui.newLibraryId ?? ui.newId;
    if (!book.rows.length) return note(root, '本书没有条目。');
    const entries = bookRows(prefs, book.rows);
    let matches = entries, current = 0, saving = false;
    const filters = add(root, 'div', '', 'book-import-filters');
    const search = field(filters, '查找条目 · ' + book.name, 'filter', '', 'input', query => {
        const term = lower(query);
        const contains = part => part.toLowerCase().includes(term);
        matches = entries.filter(({ row }) => !term || contains(row.title) || contains(row.uid) ||
            row.keys.some(contains) || contains(row.text));
        current = 0;
        draw();
    });
    search.type = 'search';
    search.title = book.name;
    search.placeholder = '标题、关键词、编号或原文';
    const group = field(filters, '导入分组', 'book-group', initialGroup,
        [['', '未分组'], ...prefs.groups.map(g => [g.id, g.name])], () => {});
    const tools = line(root);
    const selectable = ({ row, block }) => !block && row.enabled && !selected.has(row.id);
    const bulk = button(tools, '全选匹配的启用项', 'book-select-all', () => {
        for (const entry of matches) if (selectable(entry)) selected.add(entry.row.id);
        update();
    }, 'quiet', () => matches.some(selectable));
    const clear = button(tools, '清空勾选', 'book-clear', () => {
        selected.clear();
        update();
    }, 'quiet', () => selected.size > 0);
    const summary = note(root, '', 'book-count');
    const list = add(root, 'div', '', 'book-import-list', 'book-list');
    list.style.maxHeight = 'min(42vh, 460px)';
    list.style.overflow = 'auto';
    const submit = add(root, 'div', '', 'row book-submit');
    const pages = add(submit, 'div', '', 'row book-pager');
    const remaining = 500 - prefs.skills.length;
    const canSubmit = () => !saving && selected.size > 0 && selected.size <= remaining;
    const save = button(submit, '加入能力库', 'book-save', async () => {
        const verify = ui.guard();
        const picked = entries.filter(({ row }) => selected.has(row.id)).map(item => item.row);
        saving = true;
        try {
            await verifyBook(host.bookLibrary, book, picked, verify);
            verify();
            const next = appendSkills(prefs, picked, group.value, newId);
            await ui.savePrefs(next, undefined, '已从「' + book.name + '」加入 ' + picked.length + ' 项能力。');
        } finally {
            saving = false;
            save.textContent = '加入能力库 · ' + selected.size + ' 项';
        }
    }, 'primary stretch', canSubmit);
    const capacity = note(root, '', 'book-limit');
    const checks = new Map();

    function update() {
        ui.mark(selected.size > 0);
        for (const [node, row] of checks) node.checked = selected.has(row.id);
        bulk.disabled = !matches.some(selectable);
        clear.disabled = !selected.size;
        save.disabled = !canSubmit();
        save.textContent = saving ? '正在复核…' : '加入能力库 · ' + selected.size + ' 项';
        const visible = matches.filter(entry => selected.has(entry.row.id)).length;
        const outside = selected.size - visible;
        summary.textContent = '匹配 ' + matches.length + ' / ' + entries.length +
            ' · 已勾选 ' + selected.size + (outside ? '（含筛选外 ' + outside + ' 项）' : '');
        capacity.hidden = selected.size <= remaining && !!remaining;
        capacity.textContent = !capacity.hidden ?
            '能力库还可添加 ' + remaining + ' 项，最多 500 项（含回收站）。' : '';
    }

    function draw() {
        list.replaceChildren();
        checks.clear();
        list.scrollTop = 0;
        if (!matches.length) note(list, '没有匹配的条目，试试其他关键词。');
        for (const { row, index, block } of matches.slice(current * pageSize, (current + 1) * pageSize)) {
            const item = add(list, 'div', '', 'book-entry');
            const label = [row.title, !row.enabled && '原书中已停用', block].filter(Boolean).join(' · ');
            const checkbox = field(item, label, 'select-book-' + index, selected.has(row.id), 'check', checked => {
                if (block) return;
                if (checked) selected.add(row.id);
                else selected.delete(row.id);
                update();
            });
            checkbox.disabled = !!block;
            checks.set(checkbox, row);
            const keywords = row.keys.slice(0, 6).join('、') + (row.keys.length > 6 ? '…' : '');
            const info = details(item, ['查看原文', row.uid && '#' + row.uid].filter(Boolean).join(' · '), row.text);
            if (keywords) {
                info.title = keywords;
                note(info, '关键词　' + keywords);
            }
            if (!block) button(info, '复制到编辑表单', 'copy-' + index, () => ui.go(next => {
                const skill = { ...definition(newId(), row), group: group.value };
                edit(next, skill, verify => verifyBook(host.bookLibrary, book, [row], verify));
            }));
        }
        const last = Math.ceil(matches.length / pageSize) - 1;
        pages.replaceChildren();
        pages.hidden = last < 1;
        if (last > 0) {
            button(pages, '上一页', 'book-prev', () => { current--; draw(); }, '', () => current > 0);
            note(pages, (current + 1) + '/' + (last + 1));
            button(pages, '下一页', 'book-next', () => { current++; draw(); }, '', () => current < last);
        }
        update();
    }
    draw();
}
