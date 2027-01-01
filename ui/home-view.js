import { icon } from './icons.js';
import { livePanel } from './home-live.js';
import { applyGrid } from './home-layout.js';
import { collectionStrip } from './home-groups.js';
import { showMedia, tilePictures } from './home-media.js';
import { paintTile } from './home-tile-style.js';
import { quickPanel, quickChoices } from './quick-actions.js';
import { mountStart } from './start-grid.js';
import { arrangeApps, category, findApps, groupResults, searchTask, visual } from './home.js';

// Only the explicit data button is allowed to call session.search. Typing or
// pressing Enter in the app search only looks at public directory metadata.
export function desktopView(ui, options) {
    const { element, button, box, label, picture, document, content, openApp, install } = ui;
    const { prefs, items, session, market, filter, edit, browse, marketCard, active } = options;
    const { apps, favorites, tiles, latest } = arrangeApps(items, prefs);
    const catalog = market || !apps.length, source = catalog ? items : apps;
    const firstRun = !market && !apps.length && items.length > 0 && !items.some(item => item.installed);
    const canDefer = firstRun && typeof session.setAppearance === 'function';
    const deferred = canDefer && prefs.deferSetup;
    const search = searchTask();
    const gridCleanup = [];
    let installIds, installButton, startButton, history, settings, start, restore = options.restore;
    const live = livePanel(ui, session, prefs, active, rows => start?.summarize(rows));
    const pictures = tilePictures(document,ui.chatKey?.());
    const strip = box(catalog && !market ? 'desk-strip first-run' : 'desk-strip');
    const headline = market ? '应用中心' : firstRun && !deferred ? '选择第一个应用' : '开始';
    strip.append(element('h2', 'stretch', headline));
    const presets = session.presets && ui.openPresets && button('app-presets', '应用预设',
        () => active() && ui.openPresets(), 'quiet preset-launch', 'presets');
    if (market) {
        if (presets) strip.append(presets);
        else strip.append(label('已安装 ' + items.filter(item => item.installed).length + ' / ' + items.length, 'badge'));
    }
    else {
        if (typeof ui.openHistory === 'function' && apps.some(app => app.stores?.includes('progress'))) {
            history = button('desktop-history', '存档与历史', () => {
                if (active()) return ui.openHistory();
            });
        }
        settings = button('desktop-edit', '整理桌面', edit, catalog ? 'quiet arrange' : '', catalog ? 'tune' : '');
        settings.title = '整理桌面';
        if (catalog) strip.append(settings);
        else {
            for (const app of apps) {
                for (const panel of app.panels ?? []) {
                    const shortcut = button('home-panel-' + panel.role, panel.name, () => {
                        if (active()) return openApp(app.id, { panelRole: panel.role });
                    }, 'start-panel');
                    shortcut.title = app.name + ' · ' + panel.name;
                    strip.append(shortcut);
                }
            }
            startButton = button('start-edit', '编辑布局', () => start?.enter(), 'start-edit');
            strip.append(startButton);
        }
    }
    function setupPreference(value) {
        return button(value ? 'desktop-later' : 'desktop-reselect', value ? '稍后再选' : '恢复选装列表', async node => {
            if (!active() || node.disabled) return;
            node.disabled = true;
            try {
                await session.setAppearance({ ...session.appearance(), deferSetup:value });
            } finally { if (active() && node.isConnected) node.disabled = false; }
        }, 'quiet');
    }
    if (deferred) {
        const card = box('panel stack desk-deferred');
        const marketButton = button('desktop-market', '前往应用中心', () => browse({}), 'primary', 'market');
        card.append(element('h3','','这段聊天还没有安装应用'), marketButton, setupPreference(false));
        content.append(strip,card);
        const media = showMedia(ui,prefs,strip,active);
        media.visible(options.visible());
        return media;
    }
    if (catalog && session.installSelected && items.filter(m => !m.installed && m.compatible && !m.clearing).length > 1) {
        installButton = button('install-selected', '批量选装', async node => {
            if (!active() || node.disabled) return;
            node.disabled = true;
            try { await session.installSelected(installIds); }
            finally { if (active()) node.disabled = false; }
        }, 'quiet arrange');
        if (!canDefer) strip.append(installButton);
    }
    const controls = box('desk-controls');
    const finder = box('desk-search');
    const input = element('input');
    input.type = 'search';
    input.autocomplete = 'off';
    input.enterKeyHint = 'search';
    input.maxLength = 120;
    input.dataset.testid = market ? 'market-search' : 'desktop-search';
    input.placeholder = catalog ? '查找应用或用途' : session.search ? '搜索应用、人物、物品、任务、地点…' : '查找已启用的应用';
    input.setAttribute('aria-label', input.placeholder);
    input.value = filter.query;
    const clear = button('clear-search', '清除搜索', () => {
        input.value = '';
        input.focus();
        update();
    }, 'glyph quiet', 'close');
    finder.append(icon(document, 'search', 18), input, clear);
    const groups = element('select', 'desk-groups');
    groups.dataset.testid = market ? 'market-category' : 'desktop-category';
    groups.setAttribute('aria-label', '按类别筛选');
    for (const name of ['', ...new Set(source.map(category))]) {
        const option = element('option', '', name || (market ? '全部分类' : '全部'));
        option.value = name;
        groups.append(option);
    }
    groups.hidden = groups.options.length < 3;
    groups.value = groups.hidden ? '' : filter.group;
    filter.group = groups.value;
    controls.append(finder, groups);
    content.append(strip, controls);
    const background = !market && showMedia(ui, prefs, strip, active);
    if (background) background.visible(options.visible());
    const collections = collectionStrip(ui,prefs,apps,filter,groups,update);
    if (!catalog) content.append(collections.area);
    const starts = box('desk-group-strip'), categories = new Map();
    if (catalog && !market && !groups.hidden) {
        groups.hidden = true;
        starts.classList.add('desk-starts');
        for (const name of new Set(items.map(category))) {
            const tab = button('start-group-' + categories.size, name, () => {
                groups.value = groups.value === name ? '' : name;
                update();
            }, 'quiet');
            categories.set(name,tab);
            starts.append(tab);
        }
        content.append(starts);
    }
    if (canDefer) {
        const actions = box('row desk-start-actions');
        if (presets) actions.append(presets);
        if (installButton) actions.append(installButton);
        actions.append(box('spacer'), setupPreference(true));
        content.append(actions);
    }
    const switches = box('desk-tabs');
    const list = box('desk-list');
    const hits = box('desk-hits');
    hits.setAttribute('role', 'region');
    hits.setAttribute('aria-label', '本聊天资料搜索结果');
    const buckets = box('desk-data-results');
    buckets.setAttribute('aria-live', 'polite');
    const filters = { all: '全部', installed: presets ? '已安装 ' + items.filter(item => item.installed).length : '已安装',
        new: '可安装', disabled: '已停用' };
    const marked = new Map();
    if (market) {
        for (const [key, text] of Object.entries(filters)) {
            const tab = button('market-' + key, text, () => { filter.filter = key; update(); }, 'quiet');
            marked.set(key, tab);
            switches.append(tab);
        }
        content.append(switches);
    } else if (!catalog && session.search) {
        const query = button('search-data', '搜索本聊天资料', async node => {
            const text = input.value.trim();
            if (!text || !active()) return;
            node.disabled = true;
            buckets.replaceChildren(label('正在查询…', 'muted'));
            await search.run(text, async (term, signal) => {
                const agreed = await ui.confirm({ title: '搜索本聊天资料？',
                    description: '仅在本机搜索已启用应用为当前候选保存的资料摘要，不发送给模型。',
                    preview: term, accept: '仅搜索这一次', signal });
                if (!agreed || signal.aborted || !active()) return null;
                return session.search(term, signal);
            }, results => {
                if (!active() || !hits.isConnected) return;
                if (results === null) { buckets.replaceChildren(); return; }
                const current = session.snapshot().apps;
                const groups = groupResults(results, current);
                buckets.replaceChildren();
                if (!groups.length) buckets.append(label('未找到可显示的资料。', 'muted'));
                if (groups.length) buckets.append(label('展开结果可查看摘要。支持定位的应用会跳到条目，其余请按标题查找。', 'muted'));
                for (const { app, rows } of groups) {
                    const block = box('desk-hits-card panel stack');
                    const top = box('row');
                    top.append(picture(app), element('h3', 'stretch', app.name),
                        button('result-' + visual(app.id), '打开应用', () => openApp(app.id), 'quiet'));
                    block.append(top);
                    for (const result of rows) {
                        const detail = element('details');
                        detail.append(element('summary', '', result.title), element('p', 'sub', result.text));
                        if (result.ref) detail.append(button('locate-' + visual(app.id) + '-' + rows.indexOf(result),
                            '在应用中查看', () => openApp(app.id, {focusId: result.ref}), 'quiet', 'forward'));
                        block.append(detail);
                    }
                    buckets.append(block);
                }
            }, error => buckets.replaceChildren(label(error.message || '查询失败，请重试。', 'error')));
            if (node.isConnected && active()) node.disabled = false;
        }, 'quiet data-search', 'storage');
        hits.append(query, buckets);
        content.append(hits);
    }
    content.append(list);
    if (!catalog) content.append(live.panel);
    function tile(item, key, style, custom = {}) {
        const title = custom.label || item.name;
        const node = button(key, title, () => openApp(item.id), 'desk-app ' + style);
        node.dataset.color = custom.color || item.color;
        node.title = title === item.name ? title : title + ' · ' + item.name;
        node.dataset.app = item.id;
        node.dataset.tone = custom.tone || 'normal';
        const look = custom.look ?? prefs.tileLooks[item.id] ?? {};
        const base = style === 'desk-favorite';
        const badge = picture({ ...item, icon:base ? item.icon : look.icon || item.icon,
            color:custom.iconColor || custom.color || item.color });
        if (!base) paintTile(node,look,prefs,node.firstElementChild,badge,pictures);
        node.prepend(badge);
        if (item.draft) {
            const dot = label('暂存', 'draft-mark');
            node.append(dot);
            node.setAttribute('aria-label', node.title + '，有暂存编辑');
        }
        if (style.includes('desk-line')) node.append(icon(document, 'forward', 16));
        return node;
    }
    function showSection(name, nodes, classes, positioned) {
        if (!nodes.length) return;
        const grid = box(classes);
        grid.append(...nodes);
        if (name) list.append(element('h3', 'desk-subtitle', name));
        list.append(grid);
        if (positioned || grid.matches('.mode-tiles,.mode-compact')) {
            gridCleanup.push(applyGrid(grid, prefs.columns, positioned));
        }
    }
    function intro(app) {
        const card = box('desk-intro');
        const text = box('desk-intro-copy');
        text.append(element('h3', '', app.name), element('p', 'muted', app.description));
        if (app.hasData) text.append(label('资料已保留', 'status-good'));
        card.append(picture(app), text, app.installed || !app.compatible ?
            button('manage-' + visual(app.id), '管理', () => browse({ query: app.name })) : install(app, true));
        return card;
    }
    function systemTile(id, node, name, icon, fill, rank) {
        node.className = 'desk-app';
        const copy = label(name);
        node.replaceChildren(copy);
        const badge = picture({ icon });
        paintTile(node, {}, prefs, copy, badge, pictures);
        node.prepend(badge);
        return { id, node, name, start: { fill, rank } };
    }
    function startMenu(display) {
        const entries = display.map(app => {
            if (!catalog) return { ...app, node: tile(app, 'open-' + visual(app.id), 'start-app') };
            const manage = app.installed || !app.compatible;
            const node = manage ? button('manage-' + visual(app.id), app.name, () => browse({query:app.name})) :
                install(app, true);
            const entry = systemTile(app.id, node, app.name, app.icon, app.start?.fill, app.start?.rank);
            node.title = app.name + ' · ' + app.description;
            const action = manage ? '管理' : app.hasData ? '重装' : '安装';
            node.setAttribute('aria-label', action + (manage ? '' : '并打开') + app.name);
            node.append(label(action, 'start-install'));
            return { ...entry, start: app.start };
        });
        if (!catalog) {
            if (history) entries.push(systemTile('@history', history, '存档与历史', 'saves', '#526079', 100));
            entries.push(systemTile('@settings', settings, '整理桌面', 'tune', '#565B63', 130));
            entries.push(systemTile('@market', button('add-app', '添加应用', () => browse({})),
                '添加应用', 'add', '#3D5268', 1000));
        }
        // An explicit app order wins over the factory order.
        if (catalog || prefs.order.every((id, i) => id === items[i]?.id)) {
            entries.sort((a, b) => (a.start?.rank ?? 500) - (b.start?.rank ?? 500));
        }
        start = mountStart(ui, options, entries, list, startButton, restore);
        restore = null;
        gridCleanup.push(() => { start?.dispose(); start = null; });
    }
    let detachQuick;
    function update() {
        detachQuick?.();
        search.cancel();
        pictures.clear();
        gridCleanup.splice(0).forEach(dispose=>dispose());
        filter.query = input.value;
        filter.group = groups.value;
        const term = filter.query.trim();
        clear.hidden = !input.value;
        hits.hidden = !term;
        if (hits.firstElementChild) hits.firstElementChild.disabled = false;
        buckets.replaceChildren();
        for (const [key, node] of marked) node.setAttribute('aria-pressed', String(key === filter.filter));
        for (const [name,node] of categories) node.setAttribute('aria-pressed',String(name === filter.group));
        const display = findApps(catalog ? source : collections.subset(), filter);
        if (installButton) {
            installIds = (term || filter.group || filter.filter !== 'all') ?
                display.filter(m=>!m.installed && m.compatible && !m.clearing).map(m=>m.id) : undefined;
            installButton.hidden = installIds?.length === 0;
            installButton.textContent = installIds ? '选装这组 · ' + installIds.length : '批量选装';
        }
        const selected = !!(term || filter.group || Number.isInteger(filter.collection));
        if (startButton) startButton.hidden = selected;
        live.update(!catalog && !selected && options.visible());
        list.replaceChildren();
        if (!catalog && !selected) {
            const quick = quickChoices(items,prefs.quickActions);
            if (quick.length && session.quick) {
                const panel=box('stack start-quick');
                list.append(panel);
                detachQuick=quickPanel(panel,session,quick);
            }
            if (ui.getLatestFloor) showSection('从最新楼层打开', latest.map(app =>
                button('latest-open-' + visual(app.id), app.name, () => {
                    if (!active()) return;
                    const floor = ui.getLatestFloor(app.id);
                    return openApp(app.id, { floor });
                }, 'desk-latest', app.icon)), 'desk-favorites');
            showSection('常用', favorites.map(app => tile(app, 'pin-open-' + visual(app.id), 'desk-favorite')), 'desk-favorites');
            showSection('快捷方式', tiles.map(item => tile(item.app, 'shortcut-' + item.index,
                'desk-card ' + item.size, item)), 'desktop-grid', tiles);
        }
        if (!display.length) {
            list.append(element('p', 'muted', items.length ? '没有符合条件的应用。' : '应用目录为空。'));
        }
        if (market) {
            showSection('', display.map(marketCard), 'market-cards');
        } else if (!selected && display.length) {
            if (catalog) list.append(element('p', 'muted start-hint', '点磁贴安装并打开，也可用应用预设一次选好。'));
            else if (favorites.length || tiles.length || latest.length) list.append(element('h3', 'desk-subtitle', '全部应用'));
            startMenu(display);
        } else if (catalog) {
            showSection('', display.map(intro), 'market-cards');
        } else {
            const nodes = display.map(app => tile(app, 'open-' + visual(app.id), 'desk-line'));
            nodes.push(button('add-app', term ? '在应用中心查找' : '添加应用',
                () => browse({ query: term }), 'desk-app desk-add desk-line', selected ? 'search' : 'add'));
            showSection('', nodes, 'desktop-grid mode-list');
        }
        if (!market && items.some(item => item.installed && !item.enabled)) {
            list.append(button('manage-disabled', '管理已停用的应用', () => browse({ filter: 'disabled' }), 'quiet', 'market'));
        }
        pictures.visible(options.visible());
    }
    input.oninput = update;
    groups.onchange = () => { delete filter.collection; update(); };
    input.onkeydown = event => {
        if (event.isComposing) return;
        if (event.key === 'Escape' && input.value) {
            event.stopPropagation();
            event.preventDefault();
            clear.click();
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            // Never implicitly install a package or authorize a data search.
            if (!catalog && input.value.trim()) list.querySelector('[data-app]')?.click();
        }
    };
    update();
    return {
        editing: () => start?.editing(),
        capture: () => start?.capture(),
        leave: () => start?.leave(),
        visible(show) {
            if (show) start?.measure();
            if (background) background.visible(show);
            pictures.visible(show);
            live.update(show && !catalog && !filter.query.trim() && !filter.group && !Number.isInteger(filter.collection));
        },
        dispose() {
            detachQuick?.();
            search.cancel();
            live.clear();
            if (background) background.dispose();
            pictures.clear();
            gridCleanup.splice(0).forEach(dispose=>dispose());
        },
    };
}
