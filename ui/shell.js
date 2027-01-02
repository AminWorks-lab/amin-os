import { icon } from './icons.js';
import { createBrandMark } from './brand.js';
import { createDialog } from './dialog.js';
import { pages } from './pages.js';
import { promptPresets } from './prompt-presets.js';
import { readDesktop, visual, colors } from './home.js';
import { desktopView } from './home-view.js';
import { editDesktop } from './home-editor.js';
import { createMaximize, applyAppearance } from './home-window.js';

const tabs = { home: '桌面', market: '应用中心', link: '联动', storage: '数据' };
const emptyFilter = () => ({ query: '', group: '', filter: 'all' });

export function createShell({ document, directory, retry, exportRaw, getLatestFloor, openLatestFloor, hasFloorSingle, closeFloorSingle,
    presetExamples = [], preview = false }) {
    const host = document.createElement('div');
    host.id = 'amin-platform';
    const root = host.attachShadow({ mode: 'open' });
    const reminder = document.createElement('div');
    reminder.className = 'turn-reminder';
    reminder.dataset.testid = 'regenerate-reminder';
    reminder.setAttribute('role', 'status');
    reminder.hidden = true;
    root.append(reminder);
    let reminderTimer;
    function remind(text) {
        clearTimeout(reminderTimer);
        reminder.hidden = !text;
        reminder.textContent = text;
        if (text) reminderTimer = setTimeout(() => remind(''), 7000);
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./ui.css', import.meta.url).href;
    root.append(link);
    const startStyle = document.createElement('link');
    startStyle.rel = 'stylesheet';
    startStyle.href = new URL('./start.css', import.meta.url).href;
    root.append(startStyle);
    const dialog = createDialog(root, document);
    let session, scope, phase = 'loading', problem = '', page = 'home', mounting, release, life;
    let open = preview, messageTimer, detached = false, activeFloor = false;
    let desktop, editor, editBase, presetView, wide, saving = false, filter = emptyFilter();
    const catalog = directory.list();
    const sections = new Map();
    const entry = id => catalog.find(item => item.id === id);
    const element = (tag, className, text) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    };
    const label = (text, className = '') => element('span', className, text);
    const box = className => element('div', className);
    const button = (id, text, click, classes, glyph) => {
        const node = element('button', classes);
        node.type = 'button';
        node.dataset.testid = id;
        if (glyph) node.append(icon(document, glyph));
        node.append(label(text));
        node.onclick = async () => {
            if (node.disabled || !node.isConnected) return;
            const started = session;
            try { await click(node); }
            catch (error) {
                if (started === session && error.code !== 'EXPIRED' && !detached) report({ error: true, text: error.message });
            }
        };
        return node;
    };
    const picture = app => {
        const badge = box('app-icon ' + (Object.hasOwn(colors, app.color) ? app.color : 'aqua'));
        badge.append(icon(document, app.icon, 24));
        return badge;
    };
    const brand = button('launcher', 'Amin', () => show(), 'launcher', 'orbit');
    brand.firstChild.replaceWith(createBrandMark(document, {compact:true}));
    brand.setAttribute('aria-label', '打开 AminOS');
    const shell = element('aside', 'window');
    shell.setAttribute('aria-label', 'AminOS 应用工作台');
    shell.id = 'amin-platform-window';
    brand.setAttribute('aria-controls', shell.id);
    const header = element('header', 'top');
    const heading = box('heading');
    const close = button('minimize', '收起', hide, 'glyph quiet', 'down');
    const context = box('context');
    context.dataset.testid = 'chat-name';
    const bar = box('bar');
    const expand = button('expand', '展开宽窗', () => {
        wide = !host.hasAttribute('data-wide');
        appearance();
    }, 'glyph quiet', 'expand');
    let currentOptions;
    const parked = [];
    const routeBars = new WeakMap();
    const parkedView = id => parked.find(view => view.id === id);
    const park = button('park-app', '暂放窗口，去查资料', () => {
        if (!release || dialog.open) return;
        parked.unshift(takeWindow());
        go('home');
    }, 'quiet desk-park', 'copies');
    park.title = '暂放此窗口，打开另一个应用后可来回切换';
    park.setAttribute('aria-label', park.title);
    park.lastChild.textContent = '暂放';
    const reload = button('refresh-app', '重新打开当前应用', async () => {
        const owner = session, id = page, options = currentOptions;
        if (!release || !await dialog.confirm({ title: '重新打开' + entry(id).name + '？',
            description: '将重新读取资料。未保存的编辑可能丢失。', accept: '重新打开', signal: life })) return;
        if (owner === session && page === id) await openApp(id, { floor: options?.floor, panelRole: options?.panelRole, reload: true });
    }, 'glyph quiet', 'refresh');
    reload.title = '重新打开当前应用';
    park.hidden = reload.hidden = true;
    bar.append(heading, box('spacer'), park, reload, expand, close);
    header.append(bar, context);
    const content = element('main', 'content');
    content.dataset.testid = 'content';
    const toast = box('toast');
    toast.setAttribute('role', 'status');
    toast.hidden = true;
    const feedback = box('feedback');
    const jobBar = box('jobs row');
    jobBar.hidden = true;
    const switcher = box('desk-switch');
    const stash = box('desk-stash');
    stash.hidden = switcher.hidden = true;
    feedback.append(toast, jobBar, switcher);
    const nav = element('nav', 'tabs');
    nav.setAttribute('aria-label', '系统导航');
    const buttons = {};
    for (const [key, name] of Object.entries(tabs)) {
        const node = button('nav-' + key, name, () => go(key), 'nav-button', key);
        buttons[key] = node;
        nav.append(node);
    }
    shell.append(header, content, feedback, nav);
    root.append(brand, shell, stash);
    document.body.append(host);
    const disposeDrag = dragLauncher(brand, document.defaultView);
    const height = resizeWindow(shell, header, document);
    const composer = avoidComposer(host, document);
    const maximize = createMaximize({ host, shell, bar, expand, close, button, align: composer.align });
    const ui = { content, document, element, button, box, label, picture, openApp, getLatestFloor, install,
        confirm: dialog.confirm, chatKey: () => scope?.key, openHistory, openPresets };
    function appearance() {
        const prefs = editor || readDesktop(session?.appearance?.(), catalog);
        const local = prefs.overrides[page];
        const isWide = editor ? prefs.wide : wide ?? prefs.wide;
        host.dataset.theme = local?.theme || prefs.theme;
        host.dataset.zoom = String(local?.zoom || prefs.zoom);
        applyAppearance(host, prefs, local);
        host.toggleAttribute('data-wide', isWide);
        shell.dataset.page = page;
        shell.dataset.backdrop = page === 'home' ? prefs.backdrop : 'none';
        expand.disabled = !!editor;
        expand.setAttribute('aria-label', isWide ? '还原窗口' : '展开宽窗');
        expand.setAttribute('aria-pressed', String(isWide));
        expand.replaceChildren(icon(document, isWide ? 'shrink' : 'expand'));
        composer.align();
        return prefs;
    }
    function visible() {
        brand.hidden = open;
        shell.hidden = !open;
        host.toggleAttribute('data-open', open);
        brand.setAttribute('aria-expanded', String(open));
        composer.align();
    }
    function show(refresh = true) {
        const closed = !open;
        open = true;
        visible();
        if (closed && refresh) desktop?.visible(true);
    }
    function hide(keepFocus = false) {
        if (dialog.open) { dialog.cancel(); return; }
        open = false;
        desktop?.visible(false);
        if (desktop && page === 'home' && filter.query) {
            filter = emptyFilter();
            drawSystem();
        }
        visible();
        if (keepFocus !== true) brand.focus({ preventScroll: true });
    }
    // The short-lived toast may disappear on the very next message. Keep
    // counts only, never a title, app identifier, prompt, or skip reason.
    const outcomes = { skipped: '跳过', replaced: '已替换', appended: '已追加', fallback: '已另附' };
    let lastPrompt = '';
    function showCounts() {
        const box = content.querySelector('[data-testid="prompt-last"]');
        if (box) {
            box.textContent = lastPrompt;
            box.hidden = !lastPrompt;
        }
    }
    function report({ text, error, details }) {
        clearTimeout(messageTimer);
        toast.textContent = text;
        toast.hidden = !text;
        toast.classList.toggle('error', !!error);
        if (text && Array.isArray(details) && details.length) {
            const panel = element('details');
            panel.dataset.testid = 'prompt-results';
            panel.append(element('summary', '', '查看处理记录 · ' + details.length));
            const counts = new Map();
            for (const row of details) {
                const status = Object.hasOwn(outcomes, row.status) ? outcomes[row.status] : '已处理';
                counts.set(status, (counts.get(status) ?? 0) + 1);
                panel.append(element('p', '', [row.title, status, row.reason].filter(Boolean).join(' · ')));
            }
            if (scope?.key && !life?.aborted) {
                lastPrompt = '本聊天最近一次正文提示处理 · ' + new Date().toLocaleTimeString() + '\n' +
                    [...counts].map(([name, count]) => name + ' ' + count + ' 项').join(' · ') +
                    '\n仅统计生成前的处理，无法确认模型是否收到。';
                showCounts();
            }
            panel.ontoggle = () => {
                if (!panel.isConnected) return;
                clearTimeout(messageTimer);
                if (!panel.open) messageTimer = setTimeout(() => report({ text: '' }), 8000);
            };
            toast.append(panel);
            messageTimer = setTimeout(() => report({ text: '' }), 18000);
            return;
        }
        if (text) messageTimer = setTimeout(() => { toast.hidden = true; toast.textContent = ''; }, error ? 8000 : 4000);
    }
    // Keep one live mount per visited related app. Moving a window preserves
    // the actual draft, caret, scroll position and source confirmations.
    // Nothing in the window list survives a session change.
    function takeWindow() {
        const area = content.firstElementChild;
        const window = { id: page, top: content.scrollTop, options: currentOptions, area, release, mounting };
        stash.append(area);
        mounting = release = currentOptions = null;
        return window;
    }
    function dropWindow(target) {
        const index = parked.indexOf(target);
        if (index < 0) return;
        parked.splice(index, 1);
        target.mounting.abort();
        try { target.release(); } catch { /* isolate failed app cleanup */ }
        target.area.remove();
        drawSwitch();
    }
    function dropWindows() {
        for (const window of parked.slice()) dropWindow(window);
    }
    function drawSwitch() {
        park.hidden = !release || !entry(page);
        reload.hidden = !release || !entry(page);
        switcher.hidden = !parked.length || page === 'edit';
        switcher.replaceChildren();
        if (switcher.hidden) return;
        parked.forEach((target, index) => {
            const name = entry(target.id).name;
            const suffix = target.options?.floor ? ' · 第 ' + (target.options.floor.index + 1) + ' 楼' : '';
            const key = index ? '-' + visual(target.id) : '';
            const group = box('desk-return');
            const back = button('switch-app' + key, (index ? '' : '切换到') + name + suffix, async () => {
                if (desktop?.editing?.() && !await desktop.leave()) return;
                if (presetView && !await presetView.leave()) return;
                resume(target);
            }, 'quiet stretch', index ? undefined : 'copies');
            const close = button('close-parked' + key, '关闭暂放的' + name, async () => {
                if (await dialog.confirm({ title: '关闭暂放的' + name + '？',
                    description: '未保存的编辑可能丢失。', accept: '关闭窗口', signal: life })) dropWindow(target);
            }, 'quiet glyph', 'close');
            close.title = '关闭暂放的' + name;
            group.append(back, close);
            switcher.append(group);
        });
        switcher.scrollLeft = 0;
    }
    function resume(target, panelRole) {
        if (!target || !parked.includes(target) || dialog.open || editor) return;
        try { target.options?.floor?.assertActive(); }
        catch {
            dropWindow(target);
            report({ text: '暂放的消息已变化，请从当前楼层重新打开。', error: true });
            return;
        }
        parked.splice(parked.indexOf(target), 1);
        if (release) parked.unshift(takeWindow());
        clearView();
        page = target.id;
        release = target.release;
        mounting = target.mounting;
        currentOptions = target.options;
        activeFloor = !!currentOptions?.floor;
        content.append(target.area);
        routeBars.get(target.area)?.();
        drawHeader();
        content.scrollTop = panelRole ? 0 : target.top;
        if (panelRole) currentOptions = { ...currentOptions, panelRole };
        release.resume?.({ panelRole });
    }
    // Both the related-app strip and in-form shortcuts use this route.
    // It can only switch windows. It never carries a draft or user data.
    function navigation(app, options, owner, signal) {
        if (!app.related || options.floor?.latest === false ||
            options.historyOnly || options.historyVersion !== undefined) return;
        return id => {
            if (!app.related.includes(id) || owner !== session || signal.aborted) return;
            const target = () => owner.snapshot().apps.find(m => m.id === id && m.enabled && m.compatible);
            if (!target()) return;
            return async () => {
                if (page !== app.id || owner !== session || signal.aborted) return;
                const live = target();
                if (!live) throw Error('关联应用已停用，请先在本聊天中启用。');
                options.floor?.assertActive();
                const existing = parkedView(id);
                if (existing) return resume(existing);
                const floor = options.floor && live.floor && live.floorVisible ? options.floor : undefined;
                await openApp(id, { keepSource: true, floor });
            };
        };
    }
    function nearby(area, app, options, signal, returnTo) {
        if (!session || signal.aborted || options.floor?.latest === false ||
            options.historyOnly || options.historyVersion !== undefined) return;
        const owner = session, items = owner.snapshot().apps;
        const near = new Set([app.id, ...(app.related ?? []), returnTo?.id]);
        const visible = items.filter(m => near.has(m.id) && m.enabled && m.compatible);
        const key = JSON.stringify([owner.appearance?.()?.floorMode, visible.map(m => [m.id, m.floorVisible])]);
        if (routeBars.get(area)?.key === key) return;
        const render = () => {
            if (session !== owner || signal.aborted) return;
            const fresh = owner.snapshot().apps.find(item => item.id === app.id);
            if (fresh) nearby(area, fresh, options, signal, returnTo);
        };
        routeBars.set(area, Object.assign(render, { key }));
        const old = area.querySelector('.app-nearby'), scroll = old?.scrollLeft || 0;
        old?.remove();
        const line = element('nav', 'app-nearby');
        line.setAttribute('aria-label', '关联应用和楼层');
        if (returnTo?.id && items.some(m => m.id === returnTo.id && m.enabled && m.compatible)) {
            line.append(button('return-source', '返回' + entry(returnTo.id).name, async () => {
                if (page !== app.id || owner !== session || signal.aborted) return;
                returnTo.check();
                await openApp(returnTo.id, returnTo.journalOrigin
                    ? { journalOrigin: returnTo } : { focusId: returnTo.focusId });
            }, 'quiet at-floor', 'back'));
        }
        if (openLatestFloor && app.floorVisible && app.floor && owner.appearance?.()?.floorMode !== 'window') {
            line.append(button('open-latest-floor', '定位到最新楼', async node => {
                if (page !== app.id || owner !== session || signal.aborted) return;
                node.disabled = true;
                try {
                    if (await openLatestFloor(app.id) && owner === session && open) hide(true);
                } finally { node.disabled = false; }
            }, 'quiet at-floor', 'down'));
        }
        const route = navigation(app, options, owner, signal);
        for (const id of app.related ?? []) {
            if (id === returnTo?.id) continue;
            const target = items.find(m => m.id === id && m.enabled && m.compatible);
            if (!target) continue;
            const visit = route?.(id);
            if (visit) line.append(button('related-' + visual(id), target.name, visit, 'quiet'));
        }
        if (line.childElementCount) {
            if (line.querySelector('[data-testid="return-source"]')) area.prepend(line);
            else area.append(line);
            line.scrollLeft = scroll;
        }
    }
    function clearView() {
        sections.clear();
        desktop?.dispose();
        desktop = editor = editBase = null;
        presetView = null;
        mounting?.abort();
        mounting = null;
        try { release?.(); } catch { /* an app cannot prevent navigation */ }
        release = null;
        currentOptions = null;
        activeFloor = false;
        content.replaceChildren();
        content.scrollTop = 0;
    }
    function drawHeader() {
        drawSwitch();
        appearance();
        heading.replaceChildren();
        if (page === 'presets') {
            heading.append(button('back', '返回', async () => {
                const view = presetView;
                if (view && await view.back()) return;
                if (view === presetView) await go(currentOptions?.from || 'market');
            }, 'glyph quiet', 'back'), element('h1', '', '应用预设'));
        } else if (page === 'turn' || page === 'saves') {
            heading.append(button('back', '返回桌面', () => go('home'), 'glyph quiet', 'back'),
                element('h1', '', page === 'turn' ? '本楼变更' : '存档与历史'));
        } else if (page === 'edit') {
            heading.append(button('back', '返回桌面', () => go('home'), 'glyph quiet', 'back'),
                element('h1', '', '桌面设置'));
        } else if (entry(page)) {
            heading.append(button('back', '返回桌面', () => go('home'), 'glyph quiet', 'back'),
                element('h1', '', entry(page).name));
        } else {
            heading.append(createBrandMark(document), element('h1', 'wordmark', 'Amin os'));
        }
        if (preview) heading.append(label('预览', 'badge'));
        context.replaceChildren(icon(document, 'chat', 15), label(scope?.label || '请先打开一段聊天'));
        context.title = scope?.label || '';
        for (const [key, btn] of Object.entries(buttons)) {
            btn.setAttribute('aria-current', page === key || page === 'presets' && key === 'market' ? 'page' : 'false');
        }
    }
    async function discardEditor() {
        const original = editor;
        if (saving || !original) return !saving;
        if (JSON.stringify(readDesktop(original, catalog)) === editBase) return true;
        return await dialog.confirm({ title: '放弃这次桌面调整？', description: '已保存的外观和顺序不会改变。',
            accept: '放弃调整', signal: life }) && original === editor;
    }
    async function go(key, options = {}) {
        if (desktop?.editing?.() && !await desktop.leave()) return;
        if (dialog.open || (editor && !await discardEditor())) return;
        if (presetView && !await presetView.leave()) return;
        reopen = null;
        clearView();
        filter = { ...emptyFilter(), ...options };
        page = key;
        drawHeader();
        drawSystem();
    }
    async function openPresets(restore) {
        const owner = session, from = restore?.from ?? page;
        if (!owner?.presets || dialog.open) return;
        clearView();
        page = 'presets';
        currentOptions = { from };
        drawHeader();
        const view = mounting = new AbortController();
        const area = box('application preset-page');
        content.append(area);
        area.append(element('p', 'muted', '正在读取应用预设…'));
        try {
            const { mountPresets } = await import('./app-presets.js');
            if (view.signal.aborted || session !== owner) return;
            presetView = mountPresets(ui, area, {
                owner, examples: presetExamples, report, signal: view.signal, draft: restore?.draft,
                home: () => { if (session === owner && !view.signal.aborted) void go('home'); },
            });
        } catch (error) {
            if (!view.signal.aborted) area.replaceChildren(label('暂时无法打开预设。' + error.message, 'error'),
                button('preset-retry', '重试', () => openPresets({ from })));
        }
    }
    async function openHistory(floor) {
        const owner = session;
        if (desktop?.editing?.() && !await desktop.leave()) return;
        if (presetView && !await presetView.leave()) return;
        if (!owner || dialog.open || (editor && !await discardEditor()) || session !== owner) return;
        floor?.assertActive();
        clearView();
        page = 'saves';
        activeFloor = !!floor;
        show(false);
        drawHeader();
        const view = mounting = new AbortController();
        const area = box('application');
        content.append(area);
        try {
            const stop = await owner.mountHistory(area, floor, view.signal);
            if (view.signal.aborted) stop();
        } catch (error) {
            if (!view.signal.aborted) area.replaceChildren(element('p', 'notice error', error.message),
                button('open-storage', '查看本聊天备份', () => go('storage')));
        }
    }
    async function openSummary(floor) {
        const owner = session;
        if (desktop?.editing?.() && !await desktop.leave()) return;
        if (presetView && !await presetView.leave()) return;
        if (!owner || dialog.open || (editor && !await discardEditor()) || session !== owner) return;
        floor.assertActive();
        clearView();
        page = 'turn';
        activeFloor = true;
        currentOptions = { floor };
        show(false);
        drawHeader();
        const controller = mounting = new AbortController();
        const signal = controller.signal;
        const live = () => !signal.aborted && owner === session && page === 'turn';
        const area = box('stack');
        content.append(area);
        area.append(label('正在核对候选和保存版本…', 'muted'));
        const refresh = () => live() && openSummary(floor);
        try {
            const [index, { displayTurn }] = await Promise.all([owner.turnSummaries(), import('./turns.js')]);
            if (!live()) return;
            const snapshot = index?.detail(floor);
            if (!snapshot) throw Error('本楼没有可核对的修改。');
            area.replaceChildren();
            displayTurn(area, { floor, signal, snapshot, openApp, refresh, report: item => {
                if (owner === session) report(item);
            } });
        } catch (error) {
            if (!live()) return;
            area.replaceChildren(element('p', 'notice', error.message || '本楼记录已变化。'),
                button('turn-retry', '重新核对', refresh), button('turn-saves', '前往数据与备份', () => go('storage')));
        }
    }
    async function closeSingle(id, signal, check) {
        const writable = opts => entry(id)?.floor?.single || opts?.floor?.latest !== false;
        const owner = session, view = page === id && writable(currentOptions) && mounting;
        const existing = parkedView(id);
        const stored = existing && writable(existing.options) && existing;
        if (!view && !stored) return true;
        if (!await dialog.confirm({ title: '在这条消息里打开' + entry(id).name + '？',
            description: '桌面上的同一窗口将关闭。未保存的编辑可能丢失。', accept: '移到消息里', signal }) ||
            signal?.aborted || owner !== session || (stored && !parked.includes(stored)) ||
            (view && (view !== mounting || page !== id))) return false;
        check?.();
        if (stored) dropWindow(stored);
        if (view) {
            await go('home');
            if (session !== owner || page !== 'home' || signal?.aborted) return false;
            if (open) hide();
        }
        return true;
    }
    async function openApp(id, options = {}) {
        const owner = session, origin = mounting;
        if (desktop?.editing?.() && !await desktop.leave()) return;
        if (dialog.open || (editor && !await discardEditor())) return;
        if (presetView && !await presetView.leave()) return;
        if (owner !== session) return;
        if (!session) { show(false); go('home'); return; }
        const target = session.snapshot().apps.find(a => a.id === id);
        if (!target?.enabled || !target.compatible) {
            show(false);
            if (!release) go('market');
            report({ text: '请先在本聊天中安装并启用应用。' });
            return;
        }
        if (release && page === id && !options.floor && !options.action && !options.focusId &&
            !options.shortcutTicket && !options.linkTicket && !options.journalOrigin &&
            !options.reload && options.historyVersion === undefined && !currentOptions?.floor &&
            !currentOptions?.historyOnly && currentOptions?.historyVersion === undefined) {
            show(false);
            if (options.panelRole) {
                currentOptions = { ...currentOptions, panelRole: options.panelRole };
                content.scrollTop = 0;
            }
            release.resume?.({ panelRole: options.panelRole });
            return;
        }
        const source = hasFloorSingle?.(id);
        if ((options.shortcutTicket || options.linkTicket || options.journalOrigin) && (parkedView(id) || source || page === id)) {
            throw Error('请先处理已经打开的' + target.name + '窗口，再从来源发起。');
        }
        if ((target.floor?.single || target.stores?.includes('progress') && options.floor?.latest !== false) && source) {
            if (!await dialog.confirm({ title: '在桌面打开' + target.name + '？',
                description: '消息内的同一面板将关闭。未保存的编辑可能丢失。', accept: '移到桌面', signal: life }) ||
                session !== owner || source !== hasFloorSingle(id)) return;
            options.floor?.assertActive();
            if (closeFloorSingle(id, source) === false) return;
        }
        show(false);
        const old = parkedView(id);
        if (old) {
            if (!options.floor && !options.action && !options.focusId && options.historyVersion === undefined &&
                !old.options?.floor && !editor && !old.options?.historyOnly && old.options?.historyVersion === undefined) {
                resume(old, options.panelRole);
                return;
            }
            if (!await dialog.confirm({ title: '重新打开' + target.name + '？',
                description: '将关闭已暂放的窗口。未保存的编辑可能丢失。', accept: '重新打开', signal: life }) ||
                !parked.includes(old) || owner !== session) return;
            dropWindow(old);
        }
        if (owner !== session || options.keepSource && origin !== mounting) return;
        // The shell keeps the return address, never the receiving editor.
        // Re-open the original record at the latest saved revision on return.
        options.journalOrigin?.check();
        const returnTo = options.shortcutTicket?.check() ?? options.linkTicket?.check();
        options.floor?.assertActive();
        if (options.keepSource && release && entry(page) && id !== page) {
            parked.unshift(takeWindow());
        }
        clearView();
        filter = emptyFilter();
        page = id;
        currentOptions = options;
        activeFloor = !!options.floor;
        drawHeader();
        const view = mounting = new AbortController();
        const area = box('application');
        content.append(area);
        area.append(element('p', 'muted', '正在打开' + target.name + '…'));
        const holder = box('app-mount');
        area.append(holder);
        try {
            const related = navigation(target, options, owner, view.signal);
            const cleanup = await session.mount(id, holder, { ...options, related }, view.signal);
            if (view.signal.aborted) { cleanup(); return; }
            area.firstElementChild.remove();
            release = cleanup;
            nearby(area, target, options, view.signal, returnTo);
            drawSwitch();
        } catch (error) {
            if (view.signal.aborted) return;
            area.replaceChildren(element('p', 'notice error', '无法打开' + target.name + '。' + error.message),
                button('retry-app', '重试', () => openApp(id, options)));
        }
    }
    function transactionButton(id, title, action, classes) {
        const target = session;
        return button(id, title, async node => {
            if (!target || session !== target) return;
            node.disabled = true;
            try { await action(target); }
            finally { if (node.isConnected) node.disabled = false; }
        }, classes);
    }
    function title(text, subtitle) {
        const line = box('section-title');
        line.append(element('h2', '', text));
        if (subtitle) line.append(element('p', 'muted', subtitle));
        content.append(line);
    }
    function install(item, openAfter = false) {
        return transactionButton('install-' + visual(item.id), openAfter ? '安装并打开' : '安装',
            async target => {
                await target.manage(item.id, 'install');
                if (openAfter && target === session && page === 'home') await openApp(item.id);
            }, 'primary');
    }
    function marketCard(item) {
        const panel = box('panel stack market-card'), row = box('row'), controls = box('row');
        const id = visual(item.id);
        row.append(picture(item), element('h3', 'stretch', item.name), label(
            item.enabled ? '已启用' : item.installed ? '已停用' : item.hasData ? '资料已保留' : '未安装', 'badge'));
        panel.append(row, element('p', 'sub', item.description));
        if (!item.compatible) panel.append(label('资料版本无法识别，请先导出备份。', 'error'));
        if (item.installed) {
            if (item.compatible && item.enabled) controls.append(button('open-' + id, '打开', () => openApp(item.id), 'primary'));
            if (item.compatible) {
                const op = item.enabled ? 'disable' : 'enable';
                controls.append(transactionButton(op + '-' + id, item.enabled ? '停用' : '启用', async target => {
                    if (item.enabled && !await dialog.confirm({ title: '停用' + item.name,
                        description: '本聊天中的任务会停止，未保存的编辑会丢弃，相关授权将撤销。已保存的资料保留。',
                        accept: '停用', signal: life })) return;
                    await target.manage(item.id, op);
                }));
            }
            controls.append(transactionButton('uninstall-' + id, '卸载', async target => {
                if (await dialog.confirm({ title: '从本聊天卸载' + item.name,
                    description: '已保存的资料将保留。未保存的编辑会丢弃，相关授权会撤销。其他聊天不受影响。',
                    accept: '卸载并保留资料', signal: life })) await target.manage(item.id, 'uninstall');
            }, 'quiet'));
        } else if (item.compatible) controls.append(install(item));
        panel.append(controls);
        if (item.compatible && item.enabled && item.surfaces.includes('floor')) {
            const owner = session;
            const field = element('label', 'check');
            const visible = element('input');
            visible.type = 'checkbox';
            visible.checked = item.floorVisible;
            visible.dataset.testid = 'floor-' + id;
            visible.onchange = async () => {
                if (owner !== session || !visible.isConnected || visible.disabled) return;
                visible.disabled = true;
                try { await owner.setFloorVisible(item.id, visible.checked); }
                catch (error) {
                    visible.checked = item.floorVisible;
                    if (owner === session && error.code !== 'EXPIRED') report({ text: error.message, error: true });
                } finally { visible.disabled = false; }
            };
            field.append(visible, label('在消息旁显示“' + item.floor.label + '”'));
            panel.append(field);
        }
        return panel;
    }
    function edit(resume) {
        if (!session?.setAppearance) {
            report({ text: '当前会话不支持保存桌面。', error: true });
            return;
        }
        clearView();
        const owner = session;
        const initial = readDesktop(owner.appearance(), catalog);
        editBase = JSON.stringify(initial);
        const draft = editor = resume ? readDesktop(resume, catalog) : initial;
        const priorWidth = wide;
        page = 'edit';
        drawHeader();
        mounting = new AbortController();
        editDesktop(ui, {
            items: owner.snapshot().apps, draft, preview: appearance, session: owner, signal: mounting.signal,
            cancel() {
                if (owner !== session || saving) return;
                editor = null;
                wide = priorWidth;
                go('home');
            },
            async accept(value) {
                if (owner !== session || saving) return;
                saving = true;
                try {
                    await owner.setAppearance({ ...owner.appearance(), ...value });
                    if (owner !== session || editor !== draft) return;
                    editor = null;
                    wide = undefined;
                    go('home');
                    report({ text: '已保存本聊天的桌面。' });
                } finally { if (owner === session) saving = false; }
            },
        });
    }
    function drawDesktop(items) {
        const owner = session, key = page;
        desktop = desktopView(ui, {
            report, signal: life, redraw: drawSystem, restore: pendingStart,
            prefs: appearance(), items, session, market: page === 'market', filter, edit: () => edit(), marketCard,
            browse: options => go('market', options), visible: () => open,
            active: () => owner === session && key === page && !detached && !life?.aborted,
        });
        pendingStart = null;
    }
    function sectionsFor(prefix, label, tabs) {
        const group = box('stack');
        content.append(group);
        for (const { panel } of tabs) group.append(panel);
        if (tabs.length > 1) pages(group, { prefix, label, tabs }, sections);
    }
    function links(items) {
        title('应用联动', '授权只在本聊天生效。');
        const analysis = box('stack'), prompts = box('stack'), automation = box('stack');
        const counts = box('sub');
        counts.dataset.testid = 'prompt-last';
        counts.style.whiteSpace = 'pre-line';
        counts.setAttribute('role', 'status');
        for (const source of items.filter(item => item.enabled && item.permissions?.includes('analysis'))) {
            const row = box('panel stack');
            row.append(element('h3', '', '正文完成后分析'),
                element('p', 'sub', source.analysisCount ? '本聊天已授权 ' + source.analysisCount +
                    ' 个字段。新回复完成且连接与字段仍匹配时，会再发一次模型请求。' : '自动分析已关闭。你仍可手动核对本楼或一起建立资料。'),
                button('review-' + visual(source.id), '打开' + source.name, () => openApp(source.id)));
            if (source.analysisCount) {
                row.append(transactionButton('revoke-analysis', '撤销自动分析', target => target.revoke(source.id, 'analysis')));
            }
            analysis.append(row);
        }
        for (const source of items.filter(item => item.enabled && item.scanCount)) {
            const row = box('panel stack');
            row.append(element('h3', '', '世界书生成快照'),
                element('p', 'sub', '本聊天已授权 ' + source.scanCount + ' 项条目开关。只影响生成时的扫描，原书保持不变。'),
                button('review-scan', '查看' + source.name, () => openApp(source.id)),
                transactionButton('revoke-scan', '撤销生成快照', target => target.revoke(source.id, 'scan')));
            prompts.append(row);
        }
        const eligible = items.filter(item => item.enabled && item.compatible && (item.promptSource || item.promptEnabled));
        const senders = eligible.filter(item => item.promptEnabled);
        if (eligible.length || session.enablePrompts && items.some(item => item.promptSource)) {
            const box1 = box('panel stack');
            box1.append(element('h3', '', '随正文发送的资料'),
                element('p', 'sub', '先在各应用选好资料，再按本聊天授权。只有当前候选已保存且符合条件的内容可以参与。'));
            if (typeof session.enablePrompts === 'function') promptPresets(ui, box1, { items, session, signal: life, report });
            const showSource = source => {
                const row = box('row');
                row.append(picture(source),
                    button('prompt-app-' + visual(source.id), source.name, () => openApp(source.id), 'quiet stretch'),
                    source.promptEnabled
                        ? transactionButton('revoke-prompt-' + visual(source.id), '关闭正文提示', target => target.revoke(source.id, 'prompt'))
                        : transactionButton('allow-prompt-' + visual(source.id), '预览并开启', target => target.enablePrompt(source.id, life)));
                return row;
            };
            if (senders.length) {
                box1.append(transactionButton('review-prompts', '预览本次正文资料', async target => {
                    const signal = life;
                    const data = await target.materials({ signal, review: true });
                    await data.assertActive?.();
                    if (!open || signal.aborted || session !== target || page !== 'link' || !box1.isConnected) return;
                    const lines = [
                        ...data.reminders.map(r => '【提示 · ' + r.title + '】\n' + r.text),
                        ...data.replacements.map(r => '【替换 · ' + r.title + '】\n' + r.text),
                    ];
                    data.check?.();
                    await dialog.confirm({ title: '本次正文资料 · ' + lines.length + ' 条',
                        description: '这是本机预览。实际生成还会检查原文、去重和长度限制。不会在这里请求模型。',
                        preview: lines.join('\n\n') || '还没有可发送的资料。请在应用内选择提示内容并保存。',
                        accept: '看完了', signal });
                }, 'quiet'));
                box1.append(...senders.map(showSource));
            }
            const remaining = eligible.filter(item => !item.promptEnabled);
            if (remaining.length) {
                const more = element('details');
                more.dataset.testid = 'prompt-apps';
                more.append(element('summary', '', '选择参与应用 · ' + remaining.length + ' 个未开启'),
                    ...remaining.map(showSource));
                box1.append(more);
            }
            prompts.prepend(box1);
        }
        for (const source of items.filter(item => item.automation)) {
            const spec = source.automation;
            const row = box('panel stack');
            row.append(element('h3', '', spec.label), element('p', 'sub', spec.description));
            const providers = items.filter(item => source.providers.includes(item.id));
            if (!source.enabled || !providers.length) {
                const required = items.filter(item => !item.enabled && (item === source || item.provides.includes(spec.name)));
                row.append(label('尚需启用 ' + required.map(m => m.name).join('、'), 'muted'),
                    button('link-market', '选择应用', () => go('market')));
            } else if (source.linked) {
                row.append(label(source.name + ' → ' + entry(source.linked)?.name + ' · 已开启', 'status-good'),
                    transactionButton('revoke-' + visual(source.id), '关闭并撤销授权', target => target.configureLink(source.id, null)));
            } else {
                for (const target of providers) row.append(transactionButton('allow-' + visual(source.id), '允许发送给' + target.name,
                    active => active.configureLink(source.id, target.id), 'primary'));
            }
            automation.append(row);
        }
        const tabs = [
            { key: 'prompts', label: '正文资料', panel: prompts },
            { key: 'analysis', label: '剧情分析', panel: analysis },
            { key: 'apps', label: '应用互联', panel: automation },
        ].filter(tab => tab.panel.childElementCount);
        if (prompts.childElementCount) prompts.prepend(counts);
        sectionsFor('link', '应用联动', tabs);
        showCounts();
    }
    function download(value) {
        const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
        const anchor = element('a');
        anchor.download = 'AminOS-' + new Date().toISOString().slice(0, 10) + '.json';
        anchor.href = url;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    function storage(items) {
        title('本聊天的数据', '资料保存在本机，不随聊天文件同步。共用库在各应用内管理，单独计算容量，导出或清除本聊天资料都不包含共用库。清除站点数据前请先备份。');
        const usage = box('stack'), backup = box('stack');
        const data = items.filter(item => item.hasData);
        if (!data.length) usage.append(element('p', 'muted', '本聊天还没有单独保存的应用资料。'));
        for (const item of data) {
            const card = box('panel stack');
            const row = box('row');
            row.append(picture(item), element('h3', 'stretch', item.name),
                label((item.bytes / 1024).toFixed(1) + ' KiB', 'muted'));
            card.append(row);
            if (item.progressSaves !== undefined) card.append(label(
                '随候选保存 · 本聊天有 ' + item.progressSaves + ' 份命名存档', 'muted'));
            if (item.clearing) card.append(label('音频清理未完成。请在重装前重试清除。', 'notice error'));
            if (item.permissions?.includes('voice')) card.append(label('容量不含单独存储的音频。清除会同时移除本聊天音频库。', 'muted'));
            if (item.installed) card.append(label('版本 ' + item.versionSaved + ' · 先卸载再单独清除资料', 'muted'));
            else card.append(transactionButton('clear-' + visual(item.id), '彻底清除本聊天资料', async target => {
                if (await dialog.confirm({ title: '永久清除' + item.name + '资料？', dangerous: true,
                    description: '将删除“' + scope.label + '”中这款应用的已保存内容。' +
                        (item.permissions?.includes('voice') ? '包括本聊天所有已保存的合成音频。' : '') +
                        (item.permissions?.includes('sharedLibrary') ? '同账号的共用库会保留。' : '') +
                        (item.progressSaves === undefined ? '' : '全部候选、历史版本和 ' + item.progressSaves +
                        ' 份命名存档及近期本机备份中的这款应用资料也会清除。若已无其他进度资料，对应的存档和备份也将删除。') +
                        '此操作无法撤销，可先取消并导出。',
                    accept: '永久清除', signal: life })) await target.manage(item.id, 'clear');
            }, 'danger-text'));
            usage.append(card);
        }
        if (session.canExport?.() ?? data.length) backup.append(transactionButton('export', '导出本聊天应用资料', async target => {
            const output = await target.exportAll();
            if (session !== target) return;
            const warning = [output.warning, ...(output.omitted ?? [])].filter(Boolean).join(' ');
            if (warning && !await dialog.confirm({
                title: '无法生成完整备份', description: warning + ' 当前记录不会被改动。',
                accept: '仍然导出可核实的资料', signal: life,
            })) return;
            if (target === session) download(output);
        }));
        if (session.restoreChat && items.some(item => item.stores.includes('chat'))) {
            const target = session, file = element('input');
            file.type = 'file';
            file.accept = '.json,application/json';
            file.hidden = true;
            file.dataset.testid = 'chat-file';
            const choose = button('restore-chat-file', '从文件导入应用资料', () => file.click());
            file.onchange = async () => {
                const selected = file.files?.[0];
                file.value = '';
                if (target !== session || !selected || !file.isConnected || choose.disabled) return;
                choose.disabled = true;
                try {
                    const text = await target.restoreChat(selected);
                    if (session === target && !detached && text) report({ text });
                } catch (error) {
                    if (session === target && !detached && error.code !== 'EXPIRED') report({ error: true, text: error.message });
                } finally { choose.disabled = false; }
            };
            const panel = box('panel stack');
            panel.append(element('h3', '', '应用资料'),
                element('p', 'muted', '文件可恢复本聊天的写作、专用文风与内容风格、朗读和已保存的剧情。剧情请在下方单独恢复。文件不含账号共用库、模型连接、授权、录音和桌面外观。'), choose, file);
            backup.append(panel);
        }
        if (items.some(item => item.stores.includes('progress'))) {
            const target = session, file = element('input');
            file.type = 'file';
            file.accept = '.json,application/json';
            file.hidden = true;
            file.dataset.testid = 'progress-file';
            const choose = button('restore-file', '从文件恢复进度', () => file.click());
            file.onchange = async () => {
                const selected = file.files?.[0];
                file.value = '';
                if (target !== session || !selected || !file.isConnected || choose.disabled) return;
                choose.disabled = true;
                try { await target.restoreProgress(selected); }
                catch (error) {
                    if (session === target && !detached) report({ error: true, text: error.message });
                } finally { choose.disabled = false; }
            };
            const panel = box('panel stack');
            panel.append(element('h3', '', '找回进度'),
                element('p', 'muted', '完整备份限本聊，单份存档先收纳。同账号同角色或群组下的另一聊天可收纳专用分支副本。写作和朗读资料不变。'),
                choose, file);
            backup.append(panel);
            if (target.protect && target.backups) {
                const alive = () => target === session && !detached && panel.isConnected;
                void import('./progress.js').then(({ mountRecovery }) => {
                    if (alive()) mountRecovery(panel, { view: target, report, alive, current: () => target === session });
                }).catch(() => { if (alive()) report({ error: true, text: '近期备份暂时无法载入，请重试。' }); });
            }
        }
        backup.append(button('reload', '重新载入本聊天', retry, 'quiet'));
        sectionsFor('storage', '本聊天的数据', [
            { key: 'backup', label: '备份与恢复', panel: backup },
            { key: 'usage', label: '用量与清理', panel: usage },
        ]);
    }

    function drawSystem() {
        if (desktop?.editing?.()) return;
        if (entry(page) || page === 'edit' || page === 'turn' || page === 'saves' || page === 'presets') return;
        desktop?.dispose();
        desktop = null;
        const scrollTop = content.scrollTop;
        const focus = root.activeElement?.dataset?.testid;
        const caret = root.activeElement?.selectionStart;
        content.replaceChildren();
        if (!session) {
            title(phase === 'error' ? '暂时无法读取资料' : scope ? '正在打开本聊天…' : '等待聊天就绪',
                problem || (!scope ? '请在酒馆中选择聊天。确认加载完成后才能使用应用。' : ''));
            if (phase === 'error') {
                content.append(button('retry', '重试读取', retry, 'primary'),
                    button('export-original', '导出原始记录', async () => {
                        const current = scope, record = await exportRaw();
                        if (current === scope && record && record.key === scope.key) download(record);
                        else throw Error('未找到归属可核实的原记录。');
                    }));
            }
            for (const item of catalog) {
                const row = box('row');
                row.append(picture(item), label(item.name));
                content.append(row);
            }
        } else {
            const items = session.snapshot().apps;
            ({ home: drawDesktop, market: drawDesktop, storage, link: links })[page](items);
        }
        for (const issue of directory.errors) content.append(label(issue, 'error'));
        content.scrollTop = scrollTop;
        if (focus === 'desktop-search' || focus === 'market-search') {
            const node = content.querySelector('input[type=search]');
            node?.focus({ preventScroll: true });
            if (Number.isInteger(caret)) node?.setSelectionRange(caret, caret);
        }
    }
    function changed() {
        if (!session || detached) return;
        if (page === 'turn' && currentOptions?.floor && !dialog.open) {
            const previous = currentOptions;
            // Let the committing view consume its receipt before a redraw
            // aborts the old view. Recheck identity even within this chat.
            setTimeout(() => {
                if (detached || page !== 'turn' || previous !== currentOptions) return;
                void openSummary(previous.floor).catch(() => { if (page === 'turn') void go('home'); });
            }, 0);
        }
        const { apps, calls } = session.snapshot();
        for (const target of parked.slice()) {
            if (!apps.some(item => item.id === target.id && item.enabled && item.compatible)) dropWindow(target);
        }
        const current = apps.find(item => item.id === page);
        if (current && release) routeBars.get(content.firstElementChild)?.();
        if (current && !current.enabled) go('home');
        else drawSystem();
        jobBar.replaceChildren();
        jobBar.hidden = !calls.length;
        if (calls.length) jobBar.append(label('联动中 · ' + entry(calls.at(-1).target)?.name, 'stretch'),
            button('stop-calls', '停止', () => session?.stopCalls(), 'quiet'));
    }
    let reopen, pendingEdit, pendingPresets, pendingStart;
    function setScope(next, active, nextLife, error) {
        composer.align();
        dialog.cancel();
        if (scope !== next || !active) {
            dropWindows();
            // A single generation may emit several events before IndexedDB
            // returns. Keep the user's application across that whole burst.
            const keep = next?.reason === 'message' && scope?.key === next?.key && !activeFloor;
            if (!keep || error) pendingStart = null;
            else if (desktop?.editing?.()) pendingStart = desktop.capture();
            if (!keep || error) pendingPresets = null;
            else if (page === 'presets') pendingPresets = { from: currentOptions?.from, draft: presetView?.draft() };
            if (!keep || error) pendingEdit = null;
            else if (editor && !saving) pendingEdit = {
                draft: editor, base: editBase, top: content.scrollTop,
            };
            reopen = keep ? entry(page) ? page : phase === 'loading' ? reopen : null : null;
            if (scope?.key !== next?.key || scope?.accountKey !== next?.accountKey || error) lastPrompt = '';
            if (scope?.key !== next?.key) {
                remind('');
                wide = undefined;
                maximize.reset();
                height.reset();
            }
            filter = emptyFilter();
            saving = false;
            clearView();
            page = 'home';
            jobBar.hidden = true;
            jobBar.replaceChildren();
            report({ text: '' });
        }
        scope = next;
        session = active;
        life = nextLife;
        phase = error ? 'error' : active ? 'ready' : 'loading';
        problem = error?.message || '';
        drawHeader();
        drawSystem();
        if (pendingPresets && active) {
            const restore = pendingPresets;
            pendingPresets = null;
            void openPresets(restore);
        }
        if (pendingEdit && active) {
            const { draft, base, top } = pendingEdit;
            pendingEdit = null;
            if (base === JSON.stringify(readDesktop(active.appearance(), catalog))) {
                edit(draft);
                content.scrollTop = top;
            } else report({ text: '桌面设置已在别处更新，已载入新设置。' });
        }
        if (reopen && active) {
            const key = reopen;
            reopen = null;
            if (open) void openApp(key);
        }
    }
    root.addEventListener('keydown', event => {
        if (event.key === 'Escape' && open) {
            event.stopPropagation();
            if (!dialog.open) hide();
        }
    });
    visible();
    return {
        setScope, show, hide, openApp, openHistory, openSummary, closeSingle, report, remind, changed, confirm: dialog.confirm, styleURL: link.href,
        dispose() {
            detached = true;
            remind('');
            dropWindows();
            clearTimeout(messageTimer);
            dialog.cancel();
            clearView();
            composer.dispose();
            disposeDrag();
            host.remove();
        },
    };
}

// Leave the host composer usable while comparing candidates. A growing
// multiline input should push the tool up only when their columns overlap.
function avoidComposer(host, doc) {
    const view = doc.defaultView;
    const visual = view.visualViewport;
    let current, frame;
    const observer = view.ResizeObserver && new view.ResizeObserver(align);
    function align() {
        if (frame) return;
        frame = view.requestAnimationFrame(() => {
            frame = null;
            const form = doc.getElementById('send_form');
            if (current !== form) {
                observer?.disconnect();
                if (form) observer?.observe(form);
                current = form;
            }
            const rect = form?.getBoundingClientRect();
            const width = host.hasAttribute('data-maximized') ? view.innerWidth : host.hasAttribute('data-wide') ? 840 : 448;
            const left = view.innerWidth <= 540 ? 6 : Math.max(16, view.innerWidth - width - 16);
            const top = visual?.offsetTop || 0;
            const keyboard = visual ? Math.max(0, view.innerHeight - visual.height - top) : 0;
            const lift = rect?.height && rect.right > left && rect.left < view.innerWidth &&
                rect.top - top >= 240 && rect.top < view.innerHeight ? Math.ceil(view.innerHeight - rect.top + 10) : 0;
            host.style.setProperty('--amin-top-gap', top + 'px');
            host.style.setProperty('--amin-composer-gap', Math.max(keyboard + 6, lift) + 'px');
            host.toggleAttribute('data-short', view.innerHeight - Math.max(keyboard, lift) - top < 470);
        });
    }
    view.addEventListener('resize', align);
    visual?.addEventListener('resize', align);
    visual?.addEventListener('scroll', align);
    return { align, dispose() {
        observer?.disconnect();
        view.removeEventListener('resize', align);
        visual?.removeEventListener('resize', align);
        visual?.removeEventListener('scroll', align);
        if (frame) view.cancelAnimationFrame(frame);
    } };
}

// Keep manual resizing out of the chat record. Expanding the window and
// returning to the compact view should restore the user's previous height.
function resizeWindow(shell, header, doc) {
    const grip = doc.createElement('div');
    grip.className = 'desk-resize';
    grip.tabIndex = 0;
    grip.dataset.testid = 'resize-height';
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'horizontal');
    grip.setAttribute('aria-label', '调整工作台高度');
    grip.title = '拖动或按上下键调高，双击或按 Home 复位';
    header.append(grip);
    let start;
    function apply(size) {
        const high = Math.max(400, doc.defaultView.innerHeight - 40);
        const value = size == null ? null : Math.round(Math.min(high, Math.max(400, size)));
        if (value == null) shell.style.removeProperty('--manual-height');
        else shell.style.setProperty('--manual-height', value + 'px');
        grip.setAttribute('aria-valuemin', '400');
        grip.setAttribute('aria-valuemax', String(high));
        grip.setAttribute('aria-valuenow', String(value ?? Math.min(740, high)));
    }
    const reset = () => { start = null; apply(null); };
    grip.onpointerdown = event => {
        if (!event.isPrimary || event.button !== 0) return;
        start = { id: event.pointerId, y: event.clientY, height: shell.offsetHeight };
        grip.setPointerCapture(event.pointerId);
    };
    grip.onpointermove = event => {
        if (event.pointerId === start?.id) apply(start.height + start.y - event.clientY);
    };
    grip.onlostpointercapture = () => { start = null; };
    grip.ondblclick = reset;
    grip.onkeydown = event => {
        if (event.key === 'Home') reset();
        else if (event.key === 'ArrowUp') apply(shell.offsetHeight + 30);
        else if (event.key === 'ArrowDown') apply(shell.offsetHeight - 30);
        else return;
        event.stopPropagation();
        event.preventDefault();
    };
    reset();
    return { reset };
}

function dragLauncher(node, view) {
    let start, moved = false, position;
    const key = 'amin-platform-launcher';
    node.title = '拖动或用方向键移动，按 Home 复位';
    try { position = JSON.parse(view.localStorage.getItem(key)); } catch { /* use default */ }
    function align() {
        if (!Number.isFinite(position?.x) || !Number.isFinite(position?.y)) return;
        const maxX = view.innerWidth - (node.offsetWidth || 100) - 8;
        const maxY = view.innerHeight - (node.offsetHeight || 46) - 8;
        node.style.left = Math.max(8, Math.min(position.x, maxX)) + 'px';
        node.style.top = Math.max(8, Math.min(position.y, maxY)) + 'px';
        node.style.right = node.style.bottom = 'auto';
    }
    node.addEventListener('keydown', event => {
        if (event.key === 'Home') {
            event.preventDefault();
            event.stopPropagation();
            position = null;
            for (const side of ['left','top','right','bottom']) node.style.removeProperty(side);
            try { view.localStorage.removeItem(key); } catch { /* page only */ }
            return;
        }
        const shift = { ArrowUp: [0,-10], ArrowDown: [0,10], ArrowLeft: [-10,0], ArrowRight: [10,0] }[event.key];
        if (!shift) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = node.getBoundingClientRect();
        position = { x: rect.left + shift[0], y: rect.top + shift[1] };
        align();
        try { view.localStorage.setItem(key, JSON.stringify(position)); } catch { /* page only */ }
    });
    node.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        const rect = node.getBoundingClientRect();
        moved = false;
        start = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
        node.setPointerCapture?.(event.pointerId);
    });
    node.addEventListener('pointermove', event => {
        if (!start) return;
        const dx = event.clientX - start.x, dy = event.clientY - start.y;
        if (!moved && Math.hypot(dx, dy) < 5) return;
        moved = true;
        position = { x: start.left + dx, y: start.top + dy };
        align();
    });
    node.addEventListener('lostpointercapture', () => {
        start = null;
        if (moved) try { view.localStorage.setItem(key, JSON.stringify(position)); } catch { /* current page only */ }
    });
    node.addEventListener('click', event => {
        if (moved && event.detail) event.stopImmediatePropagation();
        moved = false;
    }, true);
    view.addEventListener('resize', align);
    align();
    return () => view.removeEventListener('resize', align);
}
