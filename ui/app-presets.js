import { presetPlan } from '../core/app-presets.js';
import { visual } from './home.js';

export function mountPresets(ui, area, { owner, examples, signal, report, home, draft }) {
    const { element, button, box, label, picture, content, confirm } = ui;
    const session = owner.presets;
    const alive = () => !signal.aborted && area.isConnected;
    const status = element('p', 'notice error');
    status.setAttribute('role', 'alert');
    status.dataset.testid = 'preset-notice';
    let library, form, busy = false;
    const active = () => alive() && !busy;
    function show(...parts) {
        area.replaceChildren(...parts);
        status.textContent = '';
        content.scrollTop = 0;
    }
    function problem(error) {
        if (!alive()) return;
        status.textContent = error.message;
        if (error.code === 'PRESET_CHANGED' || !library) {
            status.append(button('preset-retry', '重新载入', () => load(), 'quiet', 'refresh'));
        }
        status.scrollIntoView?.({ block: 'nearest' });
    }
    async function run(action) {
        if (!active()) return false;
        busy = true;
        area.inert = true;
        status.textContent = '';
        try {
            await action();
            return alive();
        } catch (error) { problem(error); return false; }
        finally { busy = false; area.inert = false; }
    }
    function load(restore) {
        return run(async () => {
            show(label('正在读取预设…', 'muted'), status);
            form = library = null;
            const current = await session.read(signal);
            if (!alive()) return;
            library = current;
            if (restore && restore.token === library.token) edit(restore);
            else {
                overview();
                if (restore) problem(Error('预设已在其他窗口更新，请重新选择。'));
            }
        });
    }
    async function update(command, message) {
        const next = await session.edit({ ...command, token: library.token }, signal);
        if (!alive()) return;
        library = next;
        overview();
        report({ text: message });
    }
    function overview() {
        form = null;
        if (!library.entries.length) { edit(); return; }
        const { apps, revision } = owner.snapshot();
        const current = library.entries.find(entry => entry.id === library.defaultId);
        const intro = box('preset-summary stack'), heading = box('row');
        heading.append(element('h2', 'stretch', current ? '新聊天默认' : '新聊天手动选装'),
            button('preset-new', '新建预设', () => edit(), 'quiet', 'add'));
        intro.append(heading);
        if (current) intro.append(element('strong', 'preset-current', current.name + ' · ' + current.apps.length + ' 个应用'));
        intro.append(element('p', 'muted', '默认预设只在打开尚未设置过 AminOS 的聊天时安装一次。已设置的聊天各自保留选择。'));
        show(intro, status);
        for (const [i, entry] of library.entries.entries()) {
            const chosen = entry.id === library.defaultId;
            const card = box('panel stack preset-card'), top = box('row'), actions = box('row');
            card.dataset.testid = 'preset-card-' + i;
            top.append(element('h3', 'stretch', entry.name));
            const toggle = button('preset-toggle-' + i, chosen ? '取消默认' : '设为默认', () => run(() =>
                update({ action: 'default', id: chosen ? '' : entry.id },
                    chosen ? '已关闭自动选装。已有聊天不变。' : '新聊天将自动安装「' + entry.name + '」。')),
            'quiet', 'pin');
            toggle.setAttribute('aria-pressed', String(chosen));
            top.append(toggle);
            const plan = presetPlan(entry, apps);
            card.append(top, element('p', 'sub', entry.apps.map(id => apps.find(m => m.id === id)?.name ?? id).join('、')));
            const add = plan.add;
            if (add.length) card.append(element('p', 'muted', '待安装　' +
                add.map(item => item.name + (item.hasData ? '（沿用本聊资料）' : '')).join('、')));
            if (plan.disabled.length) card.append(element('p', 'muted', '保持停用　' + plan.disabled.join('、')));
            if (plan.unavailable.length) card.append(element('p', 'muted', '暂不可用　' + plan.unavailable.join('、')));
            const use = button('preset-use-' + i, add.length ? '装到本聊 · ' + add.length : '本聊无需补装', async () => {
                if (!active() || !add.length) return;
                if (add.some(m => m.permissions.includes('modelSettings')) && apps.some(m => m.analysisCount) &&
                    !await confirm({ title: '安装新的模型设置？', description: '本聊天的自动分析将停止，需要重新授权。',
                        accept: '补装应用', signal })) return;
                if (await run(() => session.apply({ token: library.token, id: entry.id, revision }, signal))) home();
            }, 'primary');
            use.disabled = !add.length;
            actions.append(use, box('spacer'), button('preset-edit-' + i, '编辑', () => edit(entry), 'quiet'),
                button('preset-delete-' + i, '删除', async () => {
                    if (!await confirm({ title: '删除「' + entry.name + '」？',
                        description: (chosen ? '自动选装将关闭。' : '') + '只删除本机的应用清单，各聊天已安装的应用和资料都保留。',
                        accept: '删除预设', signal, dangerous: true })) return;
                    await run(() => update({ action: 'delete', id: entry.id }, '已删除预设，已有聊天不变。'));
                }, 'quiet danger-text'));
            card.append(actions);
            area.append(card);
        }
        area.append(element('p', 'muted', '本机同账号共用清单。套用时只补装缺少的应用，不传递资料、设置或授权。'));
    }

    function edit(source) {
        const apps = owner.snapshot().apps;
        const enabled = apps.filter(item => item.enabled).map(m => m.id);
        const existing = !!source?.id;
        const names = new Set(library.entries.map(item => item.name));
        function freeName(base) {
            let n = 2, value = base;
            while (names.has(value)) value = base + ' ' + n++;
            return value;
        }
        const selected = new Set(source?.apps ?? enabled);
        const heading = box('row'), field = element('label', 'field'), input = element('input');
        heading.append(element('h2','stretch', existing ? '编辑预设' : '新建预设'));
        if (library.entries.length) heading.append(button('preset-cancel', '返回列表', back, 'quiet'));
        input.type = 'text';
        input.maxLength = 32;
        input.autocomplete = 'off';
        input.dataset.testid = 'preset-name';
        input.value = source?.name ?? freeName('我的常用');
        field.append(label('预设名称'), input);
        const samples = box('row preset-samples'), checks = new Map(), grid = box('preset-grid');
        const counts = box('row'), count = label('', 'stretch');
        count.setAttribute('aria-live', 'polite');
        const footer = box('stack preset-save-bar'), option = element('label', 'check');
        const auto = element('input');
        auto.type = 'checkbox';
        auto.dataset.testid = 'preset-default';
        auto.checked = source?.makeDefault ?? (existing ? library.defaultId === source.id : !library.entries.length);
        option.append(auto, label('设为新聊天默认'));
        const hint = element('p', 'muted');
        const values = () => ({ id: source?.id ?? '', name: input.value, makeDefault: auto.checked,
            apps: [...checks].filter(([, node]) => node.checked).map(([id]) => id) });
        const save = button('preset-save', '保存预设', () => run(async () => {
            const command = { ...values(), action: 'save' };
            await update(command, command.makeDefault ? '已保存为新聊天默认。本聊天可按需补装。' : '已保存预设，已有聊天不变。');
        }), 'primary');
        function sync() {
            const size = values().apps.length;
            count.textContent = '已选 ' + size + ' / ' + apps.length;
            save.disabled = !size || !input.value.trim();
            save.textContent = auto.checked ? '保存为新聊天默认' : '保存预设';
            hint.textContent = auto.checked
                ? '本机同账号下，尚未设置过的聊天打开时自动安装一次。'
                : '仅保存清单，之后可手动装到其他聊天。';
        }
        let suggested = input.value;
        function choose(ids, name) {
            for (const [key, node] of checks) node.checked = ids.includes(key);
            if (name && !existing && (!input.value.trim() || input.value === suggested)) {
                input.value = suggested = freeName(name);
            }
            sync();
        }
        if (enabled.length) samples.append(button('preset-current', '本聊已启用', () => choose(enabled, '我的常用'), 'quiet'));
        for (const [i, example] of examples.entries()) {
            if (example.apps.every(id => apps.some(item => item.id === id))) {
                samples.append(button('preset-example-' + i, example.name, () => choose(example.apps, example.name), 'quiet'));
            }
        }
        counts.append(count, button('preset-all', '全选', () => choose(apps.map(m => m.id)), 'quiet'),
            button('preset-none', '清空', () => choose([]), 'quiet'));
        for (const app of apps) {
            const row = element('label', 'check preset-option'), check = element('input');
            check.type = 'checkbox';
            check.checked = selected.has(app.id);
            check.dataset.testid = 'preset-app-' + visual(app.id);
            check.onchange = sync;
            checks.set(app.id, check);
            row.append(check, picture(app), label(app.name));
            grid.append(row);
        }
        auto.onchange = input.oninput = sync;
        footer.append(option, hint, status, save);
        show(heading, element('p', 'muted', '只记住应用名称。资料、模型设置和联动授权仍由各聊天单独管理。'), field);
        if (samples.childElementCount) area.append(samples);
        const missing = [...selected].filter(id => !checks.has(id));
        if (missing.length) area.append(element('p', 'notice error', '重新保存时会移除已下架的应用　' + missing.join('、')));
        area.append(counts, grid, footer);
        sync();
        const base = source?.base ?? JSON.stringify(values());
        form = { values, base };
        if (source?.top) content.scrollTop = source.top;
    }

    async function leave() {
        if (!active()) return false;
        if (!form || JSON.stringify(form.values()) === form.base) return true;
        const started = form;
        return await confirm({ title: '放弃这次预设修改？', description: '已保存的预设和各聊天应用都保持原样。',
            accept: '放弃修改', signal }) && active() && form === started;
    }
    async function back() {
        if (busy) return true;
        if (!form || !library.entries.length) return false;
        if (await leave()) overview();
        return true;
    }
    void load(draft);
    return { leave, back, draft: () => form && !busy ?
        { ...form.values(), base: form.base, top: content.scrollTop, token: library.token } : null };
}
