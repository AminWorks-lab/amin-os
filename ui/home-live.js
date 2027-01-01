import { liveLimit, liveSelection, visibleTiles, searchTask } from './home.js';

// A tile stores a reference only. Never carry a title, value or last result to
// another view or treat a previous successful fetch as permission for a new one.
export function livePanel(ui, session, prefs, active) {
    const { box, button, label, openApp, element } = ui;
    const panel = box('desk-live');
    const task = searchTask();
    function clear() {
        task.cancel();
        panel.replaceChildren();
        panel.hidden = true;
    }
    function update(show) {
        clear();
        if (!show || !active() || !session.tileData || !prefs.live.length) return;
        const selected = liveSelection(prefs.live, session.snapshot().apps.filter(item => item.enabled && item.compatible));
        if (!selected.length) return;
        void task.run({ tiles: selected }, (request, signal) => session.tileData(request, signal), rows => {
            if (!active() || !panel.isConnected) return;
            const grid = box('desktop-grid');
            for (const { index, app, title, text } of visibleTiles(selected, rows, session.snapshot().apps)) {
                const node = button('live-' + index, title, () => openApp(app.id), 'desk-value');
                node.prepend(label(app.name, 'muted'));
                node.append(element('strong', '', text));
                node.title = [app.name, title, text].join('\n');
                grid.append(node);
            }
            if (!grid.childElementCount) return;
            panel.append(element('h3', 'desk-subtitle', '当前候选'), grid);
            panel.hidden = false;
        }, () => {
            if (!active() || !panel.isConnected) return;
            panel.append(button('live-retry', '资料暂不可用，重新读取', () => update(true), 'quiet'));
            panel.hidden = false;
        });
    }
    clear();
    return { panel, update, clear };
}

export function editLive(ui, session, draft, items, section, select, signal, saving) {
    if (!session.tileData) return;
    const apps = items.filter(item => item.enabled && item.compatible && item.stores.includes('progress'));
    if (!apps.length) return;
    const { element, box, button, label, confirm } = ui;
    const area = section('资料磁贴');
    area.append(element('p', 'muted', '最多 6 项。保存后，每次打开桌面都会在本机读取当前候选的所选摘要。'));
    const rows = box('stack'), controls = box('row'), notice = element('p', 'muted');
    notice.setAttribute('role', 'status');
    const titles = new Map();
    const original = [...draft.live];
    let source = apps[0].id;
    const picker = select('来自应用', 'live-source', Object.fromEntries(apps.map(app => [app.id, app.name])),
        source, value => { source = value; notice.textContent = ''; });
    picker.classList.add('stretch');
    const sourceField = picker.querySelector('select');
    function render() {
        rows.replaceChildren();
        draft.live.forEach((tile, index) => {
            const app = apps.find(a => a.id === tile.id);
            const row = box('row');
            const name = (app?.name || '已停用') + ' · ' + (titles.get(tile) || '第 ' + (index+1) + ' 项');
            row.append(label(name, 'stretch'), button('live-remove-' + index, '移除', () => {
                draft.live.splice(index, 1);
                notice.textContent = '';
                render();
            }, 'danger-text'));
            rows.append(row);
        });
        add.disabled = draft.live.length >= liveLimit;
    }
    const add = button('live-pick', '选取资料', async node => {
        const app = apps.find(a => a.id === source);
        if (!app || !await confirm({ title: '读取' + app.name + '的可选摘要？',
            description: '仅列出本聊天当前候选已保存的可见资料，供你挑选。不会发送给模型。',
            signal, accept: '读取本次列表' })) return;
        if (signal.aborted || !node.isConnected) return;
        node.disabled = true;
        sourceField.disabled = true;
        notice.textContent = '正在查找可选资料…';
        try {
            const found = await session.tileData({ pick: app.id }, signal);
            if (signal.aborted || !node.isConnected) return;
            if (node.closest('[hidden]') || saving()) { notice.textContent = ''; return; }
            const choices = found.filter(row => row.id === app.id && !draft.live.some(tile =>
                tile.id === row.id && tile.key === row.key));
            if (!choices.length) {
                notice.textContent = app.name + '没有更多可选资料。';
                return;
            }
            notice.textContent = '';
            const chosen = await confirm({ title: '添加资料磁贴',
                description: '保存后会显示在本聊天桌面。还可添加 ' + (liveLimit - draft.live.length) + ' 项。',
                choices, signal, accept: '加入桌面草稿' });
            if (!chosen || signal.aborted || !node.isConnected) return;
            if (chosen.length + draft.live.length > liveLimit) {
                notice.textContent = '选择超出上限，未添加。请减少选择。';
                return;
            }
            for (const index of chosen) {
                const choice = choices[index];
                const tile = liveSelection([choice], [app])[0];
                if (!tile) continue;
                titles.set(tile, choice.title);
                draft.live.push(tile);
            }
        } catch (error) {
            if (!signal.aborted) notice.textContent = error?.message || '读取失败，请重试。';
        } finally {
            if (!signal.aborted && node.isConnected) {
                sourceField.disabled = false;
                render();
            }
        }
    });
    controls.append(picker, add);
    area.append(rows, controls, notice);
    render();
    // Resolve saved titles only for already authorized references. If the
    // current candidate lacks one, the bare slot is still removable.
    if (original.length) void session.tileData({ tiles: original }, signal).then(found => {
        if (signal.aborted || !area.isConnected) return;
        for (const { index, title } of visibleTiles(original, found, apps)) titles.set(original[index], title);
        if (!saving() && !sourceField.disabled) render();
    }).catch(() => {});
}
