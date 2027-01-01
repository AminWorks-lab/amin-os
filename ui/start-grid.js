import { arrangeStart, bottom, changeCell, dimensions, fitStart, gap, maxRows, pack, persistStart, sizes } from './start-layout.js';
import { validColor } from './home-tile-style.js';

// Position the real launch buttons. Moving a tile never opens an app or
// touches a progress record. Only Save serializes a draft to this chat.
export function mountStart(ui, options, entries, list, trigger, restore) {
    const { button, element, box, label, content, document } = ui;
    const { prefs, active, session, redraw, report } = options;
    const byId = new Map(entries.map(e => [e.id, e]));
    const grid = box('desktop-grid mode-tiles start-grid');
    grid.setAttribute('aria-label', trigger ? '开始' : '可安装的应用');
    const toolbar = box('start-toolbar');
    toolbar.hidden = true;
    const base = JSON.stringify([prefs.start, entries.map(t => t.id)]);
    let layout = arrangeStart(entries, trigger ? prefs.start : { columns: 6, scale: 100, cells: [] });
    const original = layout;
    let editing = false, busy = false, selected, timer, drag, ignore, unit, frame, disposed = false;
    const history = [];
    const live = () => !disposed && active() && grid.isConnected;
    const current = () => layout.cells.find(t => t.id === selected);
    const notice = element('span', 'start-notice');
    notice.setAttribute('role', 'status');
    const ghost = box('start-ghost');
    ghost.hidden = true;
    ghost.setAttribute('aria-hidden', 'true');
    function field(id, title, values, change) {
        const input = element('select');
        input.dataset.testid = 'start-' + id;
        input.title = title;
        input.setAttribute('aria-label', title);
        for (const [key, text] of Object.entries(values)) {
            const option = element('option', '', text);
            option.value = key;
            input.append(option);
        }
        input.onchange = () => { if (!busy) change(input.value); };
        return input;
    }
    const size = field('size', '磁贴尺寸', Object.fromEntries(Object.entries(sizes).map(([key, [w,h,text]]) =>
        [key, text + ' ' + w + '×' + h])), value => alter({ size: value }));
    const columns = field('columns', '网格列数', { 4: '4 列', 6: '6 列' }, value => {
        const count = Number(value);
        apply({ ...layout, columns: count, cells: pack(layout.cells, count) });
    });
    const scales = [70,75,80,85,90,95,100];
    if (!scales.includes(layout.scale)) scales.push(layout.scale);
    const scale = field('scale', '网格缩放', Object.fromEntries(scales.map(v => [v, v + '%'])),
        value => apply({ ...layout, scale: Number(value) }));
    const caption = element('input');
    caption.type = 'text';
    caption.autocomplete = 'off';
    caption.dataset.testid = 'start-label';
    caption.setAttribute('aria-label', '磁贴名称，清空恢复应用名称');
    caption.maxLength = 32;
    caption.onchange = () => {
        if (!busy && editing) alter({ label: caption.value.trim() || undefined });
    };
    const cancel = button('start-cancel', '取消', () => { if (!busy) finish(); }, 'quiet');
    const save = button('start-save', '保存', async () => {
        if (!editing || busy || !live()) return;
        caption.onchange();
        busy = true;
        toolbar.inert = true;
        const result = persistStart(layout, prefs.start);
        try {
            await session.setAppearance({ ...session.appearance(), start: result });
            if (!live()) return;
            finish();
            report({ text: '已保存本聊天的磁贴布局。' });
        } finally {
            busy = false;
            toolbar.inert = false;
        }
    }, 'primary');
    const undo = button('start-undo', '撤销', () => {
        if (busy || !history.length) return;
        layout = history.pop();
        render();
    }, 'quiet');
    const reset = button('start-reset', '恢复默认', () => {
        if (busy) return;
        apply(arrangeStart([...entries].sort((a,b) => (a.start?.rank ?? 500) - (b.start?.rank ?? 500)),
            { columns: 6, scale: 100, cells: [] }));
    }, 'quiet');
    const head = box('start-tools');
    head.append(label('编辑布局','stretch'), undo, cancel, save);
    const tools = box('start-tools');
    tools.append(caption, size, columns, scale, reset);
    toolbar.append(head, tools, notice);
    if (trigger) {
        content.prepend(toolbar);
        trigger.onclick = () => enter(layout.cells[0].id);
    }
    list.append(grid);
    for (const { node, start, id } of entries) {
        node.classList.add('start-tile');
        node.dataset.startId = id;
        node.style.setProperty('--start-fill', validColor(start?.fill) ? start.fill : '#365F83');
        grid.append(node);
        if (trigger) bind(node, id);
    }
    function measure() {
        const width = list.getBoundingClientRect().width;
        if (width <= 0) return;
        unit = fitStart(width, layout.columns, layout.scale);
        const length = unit * layout.columns + gap * (layout.columns - 1);
        grid.style.setProperty('--unit', unit + 'px');
        grid.style.width = Math.min(width, length) + 'px';
    }
    function summarize(rows) {
        for (const { node, id } of entries) {
            node.querySelector('.start-live')?.remove();
            const lines = rows.filter(row => row.app.id === id).slice(0, 2);
            if (!lines.length) continue;
            const summary = box('start-live');
            for (const { title, text } of lines) {
                const row = label(title + ' · ' + text);
                row.title = row.textContent;
                summary.append(row);
            }
            node.append(summary);
        }
    }
    function focusTile() {
        const node = byId.get(selected)?.node;
        if (!node) return;
        node.focus({ preventScroll: true });
        const rect = node.getBoundingClientRect();
        const top = toolbar.getBoundingClientRect().bottom + 8;
        const end = content.getBoundingClientRect().bottom - 8;
        if (rect.top < top) content.scrollTop += rect.top - top;
        else if (rect.bottom > end) content.scrollTop += rect.bottom - end;
    }
    function fields() {
        const tile = current();
        if (!editing || !tile) return;
        const item = byId.get(selected);
        size.value = tile.size;
        columns.value = String(layout.columns);
        scale.value = String(layout.scale);
        caption.value = tile.label || '';
        caption.placeholder = item.name;
        undo.disabled = !history.length;
        notice.textContent = (tile.label || item.name) + ' · 第 ' + (tile.y + 1) + ' 行 ' + (tile.x + 1) + ' 列 · 拖动或按方向键移动';
    }
    function render() {
        measure();
        grid.style.gridTemplateColumns = 'repeat(' + layout.columns + ',minmax(0,1fr))';
        grid.style.setProperty('--rows', bottom(layout.cells) + (editing ? 4 : 0));
        grid.classList.toggle('editing', editing);
        for (const t of layout.cells) {
            const { node, name } = byId.get(t.id);
            const [w,h] = dimensions(t.size);
            node.dataset.size = t.size;
            node.style.gridColumn = (t.x + 1) + ' / span ' + w;
            node.style.gridRow = (t.y + 1) + ' / span ' + h;
            node.classList.toggle('selected', editing && selected === t.id);
            if (editing) node.setAttribute('aria-pressed', String(selected === t.id));
            else node.removeAttribute('aria-pressed');
            const copy = node.querySelector('.desk-tile-copy');
            if (copy) copy.textContent = t.label || name;
            if (trigger) {
                node.title = (t.label ? t.label + ' · ' : '') + name;
                node.setAttribute('aria-label', node.title + (node.querySelector('.draft-mark') ? '，有暂存编辑' : ''));
            }
        }
        fields();
    }
    function select(id) {
        if (!byId.has(id) || busy || !editing) return;
        selected = id;
        for (const item of entries) {
            item.node.classList.toggle('selected', selected === item.id);
            item.node.setAttribute('aria-pressed', String(selected === item.id));
        }
        fields();
    }
    function enter(id, keepPosition = false) {
        if (!trigger || !live() || busy) return;
        if (editing) { select(id); return; }
        const before = byId.get(id).node.getBoundingClientRect().top;
        editing = true;
        selected = id;
        toolbar.hidden = false;
        content.classList.add('editing-start');
        render();
        if (keepPosition) content.scrollTop += byId.get(id).node.getBoundingClientRect().top - before;
        else focusTile();
    }
    function finish() {
        editing = false;
        redraw();
    }
    function apply(next) {
        if (busy || !editing || !live() || JSON.stringify(next) === JSON.stringify(layout)) return;
        history.push(layout);
        if (history.length > 80) history.shift();
        layout = next;
        render();
    }
    function alter(patch) { apply(changeCell(layout, selected, patch)); }
    const view = document.defaultView;
    function stop() {
        clearTimeout(timer);
        if (frame) view.cancelAnimationFrame(frame);
        frame = 0;
        if (!drag) return;
        const { node, pointerId } = drag;
        drag = null;
        ghost.remove();
        node.classList.remove('dragging');
        if (node.hasPointerCapture?.(pointerId)) node.releasePointerCapture(pointerId);
    }
    function preview() {
        if (!drag?.moved || !live() || !editing || !unit) return;
        const pos = grid.getBoundingClientRect();
        const [w,h] = dimensions(current().size);
        const step = unit + gap;
        const x = Math.round((drag.x - pos.left - drag.offsetX) / step);
        const y = Math.round((drag.y - pos.top - drag.offsetY) / step);
        drag.valid = x >= 0 && y >= 0 && x + w <= layout.columns && y + h <= Math.min(maxRows, bottom(layout.cells) + 4);
        drag.drop = { x, y };
        if (ghost.parentNode !== grid) grid.append(ghost);
        ghost.hidden = false;
        ghost.style.left = (Math.max(0, Math.min(layout.columns - w, x)) * step) + 'px';
        ghost.style.top = (Math.max(0, Math.min(bottom(layout.cells) + 4 - h, y)) * step) + 'px';
        ghost.style.width = (w * step - gap) + 'px';
        ghost.style.height = (h * step - gap) + 'px';
        ghost.dataset.valid = String(drag.valid);
        ghost.textContent = drag.valid ? (y + 1) + ' 行 ' + (x + 1) + ' 列' : '超出网格';
    }
    function scroll() {
        frame = 0;
        if (!drag?.moved || !live() || !editing) return;
        const before = content.scrollTop;
        const nearTop = drag.y < toolbar.getBoundingClientRect().bottom + 24;
        const nearEnd = drag.y > content.getBoundingClientRect().bottom - 28;
        if (nearEnd || nearTop) content.scrollTop += nearEnd ? 9 : -9;
        preview();
        if (before !== content.scrollTop) frame = view.requestAnimationFrame(scroll);
    }
    function bind(node, id) {
        node.addEventListener('click', e => {
            if (ignore === id && e.detail) {
                ignore = null;
                e.preventDefault(); e.stopImmediatePropagation(); return;
            }
            if (!editing) return;
            e.preventDefault(); e.stopImmediatePropagation();
            select(id);
        }, true);
        node.addEventListener('contextmenu', event => event.preventDefault());
        node.onpointerdown = e => {
            if (e.button !== 0 || e.isPrimary === false || busy || drag) return;
            if (editing) caption.blur();
            ignore = null;
            const rect = node.getBoundingClientRect();
            drag = { node, id, pointerId: e.pointerId, x: e.clientX, y: e.clientY,
                offsetX: e.clientX - rect.left, offsetY: e.clientY - rect.top };
            if (editing) select(id);
            else timer = setTimeout(() => {
                if (!drag || !live()) return;
                ignore = id;
                enter(id, true);
            }, 450);
            try { node.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
        };
        node.onpointermove = e => {
            if (drag?.id !== id || drag.pointerId !== e.pointerId || busy) return;
            if (!drag.moved && Math.hypot(drag.x - e.clientX, drag.y - e.clientY) < 7) return;
            if (!editing) { ignore = id; stop(); return; }
            drag.moved = true;
            drag.x = e.clientX; drag.y = e.clientY;
            node.classList.add('dragging');
            preview();
            if (!frame) frame = view.requestAnimationFrame(scroll);
        };
        node.onpointerup = e => {
            if (drag?.id !== id || drag.pointerId !== e.pointerId) return;
            const last = drag;
            stop();
            if (editing && last.moved) {
                ignore = id;
                if (last.valid) alter(last.drop);
                else fields();
            }
        };
        node.onpointercancel = node.onlostpointercapture = e => {
            if (drag?.id === id && drag.pointerId === e.pointerId) stop();
        };
        node.onkeydown = e => {
            if (!editing && (e.key === 'F2' || (e.altKey && e.key.startsWith('Arrow')))) {
                e.preventDefault(); enter(id, true);
            }
            if (!editing || busy) return;
            const delta = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] }[e.key];
            if (!Array.isArray(delta)) return;
            e.preventDefault(); e.stopPropagation();
            select(id);
            const { x, y } = current();
            alter({ x: x + delta[0], y: y + delta[1] });
            focusTile();
        };
    }
    const resize = view?.ResizeObserver && new view.ResizeObserver(measure);
    resize?.observe(list);
    render();
    if (trigger && restore && restore.base === base && byId.has(restore.selected)) {
        layout = restore.layout;
        history.push(...restore.history);
        enter(restore.selected);
    }
    return {
        measure, summarize,
        enter: () => enter(layout.cells[0].id),
        editing: () => editing,
        capture: () => editing && !busy ? { base, layout, selected, history: [...history] } : null,
        async leave() {
            if (!editing) return true;
            if (busy) return false;
            if (JSON.stringify(layout) !== JSON.stringify(original) &&
                !await ui.confirm({ title: '放弃这次布局调整？', description: '已保存的位置和大小不会改变。',
                    accept: '放弃调整', signal: options.signal })) return false;
            return live() && !busy;
        },
        dispose() {
            disposed = true;
            stop();
            resize?.disconnect();
            toolbar.remove();
            content.classList.remove('editing-start');
        },
    };
}
