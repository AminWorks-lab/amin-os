export const columnChoices = { 0:'自动', 1:'1 列', 2:'2 列', 3:'3 列', 4:'4 列', 5:'5 列', 6:'6 列' };
export const maxRow = 24;
export const maxCollections = 8;

export function readAnchor(tile) {
    const { row, column } = tile;
    return Number.isInteger(row) && row >= 1 && row <= maxRow && Number.isInteger(column) &&
        column >= 1 && column <= 6 ? { row, column } : {};
}

// Reserve fixed coordinates first. Smaller screens may temporarily reflow a
// tile, but never modify the stored desktop or place one button over another.
export function placeTiles(tiles, columns) {
    const count = Number.isInteger(columns) && columns >= 1 && columns <= 6 ? columns : 2;
    const occupied = new Map(), warnings = [], slots = [];
    const span = tile => tile.size === 'wide' && count > 1 ? 2 : 1;
    const key = (row, column) => (row-1)*count + column;
    function reserve(index, row, column) {
        const width = span(tiles[index]);
        if (column + width - 1 > count) return { index, reason:'outside' };
        const start = key(row, column);
        for (let i = start; i < start + width; i++) {
            if (occupied.has(i)) return { index, reason:'occupied', owner:occupied.get(i) };
        }
        for (let i = start; i < start + width; i++) occupied.set(i,index);
        slots[index] = { row, column, width };
    }
    tiles.forEach((tile, index) => {
        const { row, column } = readAnchor(tile);
        if (!row) return;
        const issue = reserve(index, row, column);
        if (issue) warnings.push(issue);
    });
    tiles.forEach((tile,index) => {
        if (slots[index]) return;
        for (let n = 0; n < count * (tiles.length + maxRow); n++) {
            if (!reserve(index, 1 + Math.floor(n / count), 1 + n % count)) break;
        }
    });
    return { slots, warnings };
}

export function applyGrid(node, columns, tiles) {
    const auto = !columns;
    if (auto && !tiles?.some(tile => tile.row)) return () => {};
    const compact = node.classList.contains('mode-compact');
    function draw() {
        const width = node.clientWidth;
        if (!width) return;
        const count = Math.min(columns || 2, Math.max(1, Math.floor((width + 10) / (compact ? 70 : 98))));
        node.style.gridTemplateColumns = 'repeat(' + count + ', minmax(0, 1fr))';
        if (!tiles) return;
        node.classList.add('desk-positioned');
        placeTiles(tiles, count).slots.forEach(({ row, column, width }, i) => {
            const button = node.children[i];
            button.style.gridRow = String(row);
            button.style.gridColumn = column + ' / span ' + width;
        });
    }
    const Resize = node.ownerDocument.defaultView.ResizeObserver;
    const observer = Resize && new Resize(draw);
    observer?.observe(node);
    draw();
    return () => observer?.disconnect();
}

export function placementEditor(ui, draft, select, target, refresh) {
    const { box, button, label, element } = ui;
    const status = element('p','muted'), board = box('desk-placement'), actions = box('row');
    status.setAttribute('role','status');
    status.dataset.testid = 'shortcut-status';
    const columns = select('快捷方式列数', 'desktop-columns', columnChoices, draft.columns, value => {
        draft.columns = Number(value);
        draw();
    });
    columns.classList.add('stretch');
    function unpin(tile) {
        delete tile.row;
        delete tile.column;
    }
    const reset = button('positions-reset', '全部自动排布', () => {
        draft.tiles.forEach(unpin);
        refresh();
    }, 'quiet');
    actions.append(columns, reset);
    target.append(actions, board, status);
    function inspect() {
        return placeTiles(draft.tiles, draft.columns || 2);
    }
    function draw() {
        const count = draft.columns || 2;
        board.replaceChildren();
        board.hidden = reset.hidden = !draft.tiles.length;
        board.style.gridTemplateColumns = 'repeat(' + count + ',minmax(0,1fr))';
        const { slots, warnings } = inspect();
        const last = Math.max(0,...slots.map(item=>item.row));
        const rows = Math.min(last+1,maxRow);
        board.style.gridTemplateRows = 'repeat(' + rows + ',var(--slot-height,40px))';
        const title = i => draft.tiles[i].label || '入口 ' + (i+1);
        slots.forEach(({row,column,width}, i) => {
            const item = button('slot-' + i, String(i+1), () => {
                const card = target.querySelector('[data-slot="' + i + '"]');
                card?.scrollIntoView({block:'center'});
                card?.querySelector('select')?.focus({preventScroll:true});
            }, 'desk-slot');
            item.style.gridColumn = column + ' / span ' + width;
            item.style.gridRow = String(row);
            item.title = title(i) + ' · 第 ' + row + ' 行第 ' + column + ' 列';
            item.setAttribute('aria-label', item.title);
            item.setAttribute('aria-pressed', String(!!draft.tiles[i].row));
            item.classList.toggle('conflict', warnings.some(w => w.index === i));
            board.append(item);
        });
        const issue = warnings[0];
        status.classList.toggle('error', !!issue);
        status.textContent = issue ?
            '入口 ' + (issue.index + 1) + (issue.reason === 'outside' ? ' 超出列数。' :
                ' 与入口 ' + (issue.owner + 1) + ' 位置重叠。') + '请换位置或改为自动。' :
            draft.tiles.length ? '拖动编号或按方向键排布，点按跳到设置。自动列数下按 2 列定位。' : '自动根据窗口宽度调整，一列时宽幅占整行。';
        for (const item of board.children) {
            const index = Number(item.textContent)-1, slot = slots[index];
            let start, target;
            const marker = box('desk-drop-marker');
            const cancel = () => {
                start = target = null;
                item.classList.remove('moving');
                marker.remove();
            };
            item.onpointerdown = event => {
                if (!event.isPrimary || event.button !== 0 || item.disabled) return;
                item.setPointerCapture(event.pointerId);
                start = { id:event.pointerId, x:event.clientX, y:event.clientY };
            };
            item.onpointermove = event => {
                if (event.pointerId !== start?.id || Math.hypot(event.clientX-start.x,event.clientY-start.y) < 5) return;
                const rect = board.getBoundingClientRect(), style = board.ownerDocument.defaultView.getComputedStyle(board);
                const x = event.clientX-rect.left, y = event.clientY-rect.top;
                const column = 1 + Math.floor(x * count / (rect.width + parseFloat(style.columnGap)));
                const row = 1 + Math.floor(y / (item.offsetHeight + parseFloat(style.rowGap)));
                item.classList.add('moving');
                if (x<0 || x>=rect.width || y<0 || row>rows || column+slot.width-1>count) {
                    target = null;
                    marker.remove();
                    return;
                }
                target = { row,column };
                marker.style.gridColumn = column + ' / span ' + slot.width;
                marker.style.gridRow = String(row);
                board.append(marker);
            };
            item.onpointerup = event => {
                if (event.pointerId !== start?.id) return;
                const next = target;
                cancel();
                if (!next || item.disabled) return;
                Object.assign(draft.tiles[index],next);
                refresh();
                board.children[index]?.focus({preventScroll:true});
            };
            item.onpointercancel = item.onlostpointercapture = cancel;
            item.onkeydown = event => {
                if (event.key==='Escape' && start) { event.stopPropagation(); cancel(); return; }
                const delta = {ArrowLeft:[0,-1],ArrowRight:[0,1],ArrowUp:[-1,0],ArrowDown:[1,0]}[event.key];
                if (!delta) return;
                event.preventDefault();
                event.stopPropagation();
                const row = slot.row + delta[0], column = slot.column + delta[1];
                if (row < 1 || row > maxRow || column < 1 || column + slot.width - 1 > count) return;
                Object.assign(draft.tiles[index], {row,column});
                refresh();
                board.children[index]?.focus({preventScroll:true});
            };
        }
    }
    function fields(tile,i) {
        const rows = {0:'自动'}, cols = {};
        for (let j=1;j<=maxRow;j++) rows[j] = '第 '+j+' 行';
        for (let j=1;j<=6;j++) cols[j] = '第 '+j+' 列';
        const column = select('所在列', 'shortcut-column-'+i, cols, tile.column || 1, value => {
            tile.column = Number(value);
            draw();
        });
        const input = column.querySelector('select');
        input.disabled = !tile.row;
        const row = select('所在行','shortcut-row-'+i,rows,tile.row || 0,value=>{
            if (Number(value)) Object.assign(tile,{ row:Number(value), column:Number(input.value) });
            else unpin(tile);
            input.disabled = !tile.row;
            draw();
        });
        return [row,column];
    }
    function validate() {
        if (!inspect().warnings.length) return true;
        draw();
        status.scrollIntoView({ block:'center' });
        board.querySelector('.conflict')?.focus({ preventScroll:true });
        return false;
    }
    return { fields, draw, validate };
}
