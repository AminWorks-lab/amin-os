import { icon } from './icons.js';
import { editLive } from './home-live.js';
import { editCollections } from './home-groups.js';
import { placementEditor } from './home-layout.js';
import { editMedia, tileImages, tileImageLimit } from './home-media.js';
import { editTileLooks } from './home-tile-editor.js';
import { baseStyle, styleFields, masks, finishes, tileOpacity, tones } from './home-window.js';
import { editFloorTools } from './quick-actions.js';
import { themes, scales, backdrops, tileSizes, colors, tileLimit,
    arrangeApps, readDesktop, reorder, visual } from './home.js';

export function editDesktop(ui, { items, draft, preview, accept, cancel, session, signal }) {
    const { content, document, element, box, button, picture, label } = ui;
    const jump = element('select','desk-jump'), panels = [];
    jump.dataset.testid = 'desktop-jump';
    jump.setAttribute('aria-label','跳到设置分区');
    jump.append(element('option','','整理桌面'));
    jump.onchange = () => {
        const panel = panels[jump.selectedIndex-1];
        jump.selectedIndex = 0;
        panel?.scrollIntoView({block:'start'});
    };
    const section = name => {
        const panel = box('panel stack desk-section');
        panels.push(panel);
        jump.append(element('option','',name));
        panel.append(element('h3', '', name));
        content.append(panel);
        return panel;
    };
    const select = (name, id, choices, value, change) => {
        const field = element('label', 'field');
        const input = element('select');
        input.dataset.testid = id;
        for (const [key, text] of Object.entries(choices)) {
            const option = element('option', '', text);
            option.value = key;
            input.append(option);
        }
        input.value = value;
        input.onchange = () => change(input.value);
        field.append(label(name), input);
        return field;
    };
    const edit = (key, value) => { draft[key] = value; preview(draft); };
    const row = box('row desk-edit-bar');
    let placement;
    const save = button('desktop-save', '保存', async node => {
        if (placement && !placement.validate()) return;
        const controls = [...content.querySelectorAll('button, input, select')].filter(item => !item.disabled);
        for (const control of controls) control.disabled = true;
        try { await media.commit(readDesktop(draft, items), accept); }
        finally { if (node.isConnected) for (const control of controls) control.disabled = false; }
    }, 'primary', 'check');
    row.append(jump, button('desktop-cancel', '取消', cancel, 'quiet'), save);
    content.append(row);
    const style = section('本聊天窗口与背景');
    const scaleLabels = Object.fromEntries(scales.map(n => [n, n + '%']));
    const grid = box('desk-options');
    const wide = element('label', 'check');
    const expand = element('input');
    expand.type = 'checkbox';
    expand.dataset.testid = 'desktop-wide';
    wide.append(expand, label('大屏默认展开宽窗'));
    function drawOptions() {
        expand.checked = draft.wide;
        expand.onchange = () => edit('wide', expand.checked);
        grid.replaceChildren(
            select('应用窗口配色', 'desktop-theme', themes, draft.theme, value => edit('theme', value)),
            select('文字大小', 'desktop-zoom', scaleLabels, draft.zoom, value => edit('zoom', Number(value))),
            select('桌面背景', 'desktop-backdrop', backdrops, draft.backdrop, value => edit('backdrop', value)),
            ...styleFields(select,draft,edit));
    }
    const controls = box('row');
    controls.append(wide, box('spacer'), button('reset-style', '恢复外观', () => {
        const value = readDesktop({}, items);
        Object.assign(draft, baseStyle, { theme: value.theme, wide: value.wide, backdrop: value.backdrop, zoom: value.zoom,
            mask:value.mask, tileOpacity:value.tileOpacity, finish:value.finish, motionPaused:false });
        drawOptions();
        drawFinish();
        preview(draft);
    }, 'quiet'));
    drawOptions();
    style.append(grid, controls);
    const background = section('背景与磁贴质感'), finish = box('desk-options');
    function drawFinish() {
        finish.replaceChildren(
            select('快捷方式质感','desktop-finish',finishes,draft.finish,value=>edit('finish',value)),
            select('磁贴不透明度','desktop-tile-opacity',tileOpacity,draft.tileOpacity,value=>edit('tileOpacity',Number(value))),
            select('背景遮罩','desktop-mask',masks,draft.mask,value=>edit('mask',Number(value))),
            select('进入桌面时','desktop-motion',{play:'播放动效',pause:'暂停动效'},draft.motionPaused?'pause':'play',
                value=>{ draft.motionPaused = value==='pause'; }));
    }
    drawFinish();
    background.append(finish);
    const media = editMedia(ui,draft,background,signal,save,session.appearance());
    const refreshLooks = editTileLooks(ui,draft,items,section,select,signal,save);
    const floor = section('消息旁的按钮');
    const floorOptions = box('desk-options');
    floorOptions.append(
        select('首排数量', 'desktop-floor-count', { 2:'2 个', 3:'3 个', 4:'4 个', 6:'6 个', 99:'全部' },
            draft.floorCount, n => { draft.floorCount = Number(n); }),
        select('对齐方式', 'desktop-floor-align', { start:'靠左', center:'居中', end:'靠右' },
            draft.floorAlign, value => { draft.floorAlign = value; }),
        select('楼层面板', 'desktop-floor-panels', {single:'单开 · 整个聊天只展开一个',multiple:'多开 · 先打开的排在上方'},
            draft.floorPanelMode, value => { draft.floorPanelMode = value; }));
    const latest = element('label', 'check'), toggle = element('input');
    toggle.type = 'checkbox';
    toggle.dataset.testid = 'desktop-latest';
    toggle.checked = draft.latestOnly;
    toggle.onchange = () => { draft.latestOnly = toggle.checked; };
    latest.append(toggle, label('只在最新一条非系统消息下显示'));
    const saves = element('label','check'), showSaves = element('input');
    showSaves.type = 'checkbox';
    showSaves.dataset.testid = 'desktop-floor-saves';
    showSaves.checked = draft.floorSaves !== false;
    showSaves.onchange = () => { draft.floorSaves = showSaves.checked; };
    saves.append(showSaves, label('最新楼显示存档与历史'));
    floor.append(floorOptions,element('p','muted','单开时，打开新面板会收起其他楼层面板并保留输入。多开时，同一楼按打开顺序排列。'),
        latest, saves, element('p', 'muted', '应用入口可在应用中心单独隐藏。'));
    editFloorTools(ui,floor,draft,items);
    const available = () => arrangeApps(items, draft).apps;
    if (!available().length) {
        content.append(element('p', 'muted', '启用应用后可以在这里调整顺序和常用入口。'));
        return;
    }
    const quickApps = available().filter(item => item.floor && item.floorVisible);
    if (ui.getLatestFloor && quickApps.length) {
        const details = element('details', 'desk-latest-options');
        const shortcuts = box('desk-options');
        details.append(element('summary', '', '桌面快捷操作 · 从最新楼层打开'),
            element('p', 'muted', '仅打开对应应用和消息，不自动生成、播放或提交。'), shortcuts);
        for (const app of quickApps) {
            const field = element('label', 'check'), pick = element('input');
            pick.type = 'checkbox';
            pick.dataset.testid = 'latest-' + visual(app.id);
            pick.checked = draft.latest.includes(app.id);
            pick.onchange = () => {
                draft.latest = draft.latest.filter(id => id !== app.id);
                if (pick.checked) draft.latest.push(app.id);
            };
            field.append(pick, label(app.name));
            shortcuts.append(field);
        }
        floor.append(details);
    }
    editLive(ui, session, draft, items, section, select, signal, () => save.disabled);
    editCollections(ui, draft, available(), section);
    const sort = section('排序与常用');
    const positions = box('desk-positions');
    const status = element('p', 'muted');
    status.setAttribute('role', 'status');
    sort.append(element('p', 'muted', '拖动左侧手柄排序，点图钉放到首页常用区。'), positions, status);
    const move = (source, target, focusIndex = 0) => {
        if (!target || target === source) return;
        const apps = available();
        draft.order = reorder(draft.order, apps.map(app => app.id), source, target);
        draft.start.cells = draft.start.cells.map(({ x, y, ...tile }) => tile);
        drawOrder();
        const index = available().findIndex(app => app.id === source);
        if (index < 0) return;
        status.textContent = available()[index].name + ' 已移至第 ' + (index + 1) + ' 位';
        const line = positions.children[index];
        const controls = line.querySelectorAll('button');
        (controls[focusIndex]?.disabled ? controls[0] : controls[focusIndex]).focus({ preventScroll: true });
        line.scrollIntoView({ block: 'nearest' });
    };
    function bindHandle(handle, app, line) {
        let active, destination;
        const reset = () => {
            destination?.classList.remove('move-here');
            line.classList.remove('moving');
            destination = active = null;
        };
        handle.onpointerdown = event => {
            if (event.button !== 0 || !event.isPrimary || handle.disabled) return;
            handle.setPointerCapture(event.pointerId);
            active = event.pointerId;
            line.classList.add('moving');
        };
        handle.onpointermove = event => {
            if (active !== event.pointerId) return;
            const rect = content.getBoundingClientRect();
            if (event.clientY < rect.top + 72) content.scrollTop -= 12;
            else if (event.clientY > rect.bottom - 32) content.scrollTop += 12;
            destination?.classList.remove('move-here');
            destination = [...positions.children].find(node => {
                const area = node.getBoundingClientRect();
                return area.top <= event.clientY && area.bottom >= event.clientY &&
                    area.left <= event.clientX && area.right >= event.clientX;
            });
            if (destination !== line) destination?.classList.add('move-here');
        };
        handle.onpointerup = event => {
            if (active !== event.pointerId) return;
            const target = destination?.dataset.app;
            reset();
            if (!handle.disabled) move(app.id, target);
        };
        handle.onpointercancel = handle.onlostpointercapture = reset;
        handle.onkeydown = event => {
            if (event.key === 'Escape' && active != null) { event.stopPropagation(); reset(); return; }
            const apps = available(), index = apps.findIndex(item => item.id === app.id);
            const target = { ArrowUp: index-1, ArrowDown: index+1, Home: 0, End: apps.length-1 }[event.key];
            if (!Number.isInteger(target)) return;
            event.preventDefault();
            move(app.id, apps[target]?.id);
        };
    }
    function drawOrder() {
        const apps = available();
        const lines = apps.map((app, i) => {
            const line = box('desk-order');
            const id = visual(app.id);
            line.dataset.app = app.id;
            const grip = button('drag-' + id, '移动' + app.name, () => {}, 'glyph quiet grip');
            grip.prepend(icon(document, 'drag', 22));
            grip.title = '拖动或按上下方向键调整';
            bindHandle(grip, app, line);
            const up = button('up-' + id, '上移' + app.name, () => move(app.id, apps[i-1]?.id, 1), 'glyph quiet', 'up');
            const down = button('down-' + id, '下移' + app.name, () => move(app.id, apps[i+1]?.id, 2), 'glyph quiet', 'down');
            up.disabled = !i;
            down.disabled = i === apps.length - 1;
            const pin = button('pin-' + id, '常用 ' + app.name, () => {
                if (draft.pins.includes(app.id)) draft.pins = draft.pins.filter(key => key !== app.id);
                else draft.pins.push(app.id);
                pin.setAttribute('aria-pressed', String(draft.pins.includes(app.id)));
            }, 'glyph quiet pin', 'pin');
            pin.setAttribute('aria-pressed', String(draft.pins.includes(app.id)));
            line.append(grip, picture(app), label(app.name, 'stretch'), up, down, pin);
            return line;
        });
        positions.replaceChildren(...lines);
    }
    drawOrder();
    sort.append(button('reset-order', '恢复默认顺序', () => {
        draft.order = items.map(app => app.id);
        draft.start.cells = draft.start.cells.map(({ x, y, ...tile }) => tile);
        drawOrder();
    }, 'quiet'));

    const options = Object.fromEntries(available().map(app => [app.id, app.name]));
    const overrides = section('单个应用');
    let selected = available()[0].id;
    const local = box('desk-options');
    function chooseLocal() {
        const value = draft.overrides[selected] || { theme: '', zoom: null };
        const update = (key, next) => {
            if (next === undefined) delete value[key];
            else value[key] = next;
            if (value.theme || value.zoom || Object.keys(baseStyle).some(name=>value[name]!==undefined)) draft.overrides[selected] = value;
            else delete draft.overrides[selected];
        };
        local.replaceChildren(
            select('主题', 'app-theme', { '': '跟随桌面', ...themes }, value.theme, choice => update('theme', choice)),
            select('文字大小', 'app-zoom', { '': '跟随桌面', ...scaleLabels }, value.zoom ?? '', choice => update('zoom', Number(choice) || null)),
            ...styleFields(select,value,update,true));
    }
    overrides.append(select('选择应用', 'style-app', options, selected, id => { selected = id; chooseLocal(); }), local,
        button('reset-app-style', '恢复跟随桌面', () => { delete draft.overrides[selected]; chooseLocal(); }, 'quiet'));
    chooseLocal();

    const custom = section('快捷方式');
    placement = placementEditor(ui,draft,select,custom,renderCards);
    const cards = box('stack');
    const undo = [];
    const add = button('shortcut-add', '添加快捷方式', () => {
        draft.tiles.push({id: selected, label: '', color: '', size: 'normal', tone:'normal', iconColor:'', look:{}});
        renderCards();
        cards.lastElementChild?.querySelector('select')?.focus();
    }, 'quiet', 'add');
    const restore = button('shortcut-undo', '撤销删除', () => {
        const prior = undo.at(-1);
        if (prior && tileImages({ ...draft, tiles:[...draft.tiles,prior.tile] }).size > tileImageLimit) {
            throw Error('恢复此入口会超出图片上限。请先移除一张磁贴图片，再撤销删除。');
        }
        const removed = undo.pop();
        if (removed) draft.tiles.splice(removed.index, 0, removed.tile);
        renderCards();
    }, 'quiet');
    function renderCards() {
        placement.draw();
        refreshLooks?.();
        add.disabled = draft.tiles.length >= tileLimit;
        restore.disabled = !undo.length || add.disabled;
        cards.replaceChildren();
        draft.tiles.forEach((tile, i) => {
            const card = box('desk-options shortcut-card');
            card.dataset.slot = String(i);
            const targets = Object.hasOwn(options,tile.id) ? options :
                { ...options, [tile.id]: items.find(item=>item.id===tile.id)?.name + '（未启用）' };
            card.append(element('h3','shortcut-heading','入口 ' + (i+1)));
            const name = element('label', 'field'), text = element('input');
            text.type = 'text';
            text.maxLength = 32;
            text.value = tile.label;
            text.dataset.testid = 'shortcut-name-' + i;
            text.placeholder = '跟随应用名称';
            text.oninput = () => { tile.label = text.value; placement.draw(); };
            text.onchange = () => refreshLooks?.();
            name.append(label('名称'), text);
            const duplicate = button('shortcut-copy-' + i, '复制', () => {
                const copy = { ...tile, look:{...tile.look} };
                delete copy.row;
                delete copy.column;
                draft.tiles.splice(i+1, 0, copy);
                renderCards();
            });
            duplicate.disabled = add.disabled;
            const update = key => value => { tile[key] = value; refreshLooks?.(); };
            card.append(select('打开应用', 'shortcut-app-' + i, targets, tile.id, update('id')), name,
                select('底色预设', 'shortcut-color-' + i, {'': '跟随应用', ...colors}, tile.color, update('color')),
                select('尺寸', 'shortcut-size-' + i, tileSizes, tile.size, value => { tile.size = value; placement.draw(); refreshLooks?.(); }),
                select('文字预设', 'shortcut-tone-' + i, tones, tile.tone, update('tone')),
                select('图标预设', 'shortcut-icon-' + i, {'':'跟随底色',...colors}, tile.iconColor, update('iconColor')),
                ...placement.fields(tile,i),
                button('shortcut-look-'+i, '调整本块外观', () => refreshLooks?.(tile),'quiet'),
                duplicate, button('shortcut-remove-' + i, '删除入口', () => {
                    undo.push({ tile: draft.tiles.splice(i, 1)[0], index: i });
                    if (undo.length>tileLimit) undo.shift();
                    renderCards();
                }, 'danger-text'));
            cards.append(card);
        });
    }
    const actions = box('row');
    actions.append(add, restore);
    custom.append(element('p', 'muted', '同一应用可添加多次。删除快捷方式不影响应用和资料。'), cards, actions);
    renderCards();
}
