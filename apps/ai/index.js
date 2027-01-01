export function activate(ctx) {
    return { mount: root => mount(root, ctx) };
}

function mount(root, ctx) {
    const admin = ctx.host.ai, doc = root.ownerDocument;
    const life = new AbortController();
    const assertCurrent = () => {
        if (life.signal.aborted) throw Error('窗口已关闭。');
        ctx.assertActive();
    };
    assertCurrent();
    let saved = ctx.store.read();
    let config = admin.read(saved.value);
    let selected = config.defaultId, preset = config.profiles.find(p => p.id === selected).preset;
    let changed = false, busy = false, page = 'profiles', secretInput;
    const optionList = options => options.map(row => [row.id, row.name]);
    const isAPI = p => ['direct','relay'].includes(p.mode);
    const current = () => config.profiles.find(p => p.id === selected);
    function add(parent, tag, label = '', className = '', id) {
        const el = doc.createElement(tag);
        if (label) el.textContent = label;
        if (className) el.className = className;
        if (id) el.dataset.testid = 'ai-' + id;
        parent.append(el);
        return el;
    }
    const note = (parent, text) => add(parent, 'p', text, 'muted');
    const group = parent => add(parent, 'div', '', 'row');
    const panel = (parent, title) => {
        const box = add(parent, 'div', '', 'stack panel');
        add(box, 'h3', title);
        return box;
    };
    const shell = add(root, 'div', '', 'stack');
    const nav = group(shell);
    const status = add(shell, 'p', '', 'notice', 'notice');
    status.setAttribute('role','status');
    const body = add(shell, 'div', '', 'stack');
    const controls = group(shell);
    const footer = add(shell, 'p', '', 'muted', 'state');
    function report(text = '', error = false) {
        if (life.signal.aborted) return;
        status.textContent = text;
        status.classList.toggle('error', error);
    }
    function dirty() {
        changed = true;
        report();
        update();
    }
    function update() {
        footer.textContent = changed ? '尚未保存。生成仍使用上一次保存的设置。' : '仅此聊天使用。切换模型前会展示本次提交内容。';
        save.disabled = busy || !changed;
        reload.disabled = busy;
    }
    function button(parent, id, title, action, cls = '') {
        const el = add(parent, 'button', title, cls, id);
        el.type = 'button';
        el.onclick = async () => {
            if (busy || el.disabled || life.signal.aborted) return;
            try { assertCurrent(); report(); await action(); }
            catch (error) { report(error.message || '操作未完成。', true); }
        };
        return el;
    }
    function field(parent, id, title, value, change, type = 'text') {
        const el = add(add(parent, 'label', title, 'field'), type === 'area' ? 'textarea' : 'input', '', '', id);
        if (type === 'area') el.rows = 4;
        else el.type = type;
        el.value = value;
        if (change) el.oninput = () => { change(el.value); dirty(); };
        return el;
    }
    function select(parent, id, title, items, value, change, edit = true) {
        const el = add(add(parent, 'label', title, 'field'), 'select', '', '', id);
        for (const [key, label] of items) add(el, 'option', label).value = key;
        el.value = value;
        el.onchange = () => {
            if (edit) dirty();
            change(el.value);
        };
        return el;
    }
    function check(parent, id, title, value, change) {
        const label = add(parent, 'label', '', 'check');
        const el = add(label, 'input', '', '', id);
        el.type = 'checkbox';
        el.checked = value;
        add(label, 'span', title);
        el.onchange = () => { change(el.checked); dirty(); };
    }
    function savedOnly() {
        if (changed) throw Error('请先保存连接，或重新载入已保存的配置。');
        if (saved.version !== ctx.store.read().version) throw Error('已保存的地址或配置发生变化，请重读后确认。');
    }
    function credentials(target, p) {
        const box = panel(target, '本页密钥');
        if (!saved.value || changed || !saved.value.profiles.some(x => x.id === p.id && x.base === p.base && x.mode === p.mode)) {
            note(box, '请先保存连接，再为该地址设置密钥。');
            return;
        }
        note(box, p.base + ' · ' + (admin.hasKey(p.id) ? '已设置' : '尚未设置') + '。仅保留在本机页面内存，不写入聊天。刷新后请重新输入。');
        const input = secretInput = field(box, 'secret', '新密钥', '', null, 'password');
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.style.cssText = 'background:var(--card);border:1px solid var(--line);padding:10px;border-radius:10px';
        const actions = group(box);
        button(actions, 'set-key', '应用到本页', () => {
            savedOnly();
            admin.setKey(p.id, input.value.trim());
            input.value = '';
            render();
            report('本页密钥已更新。');
        });
        button(actions, 'clear-key', '清除密钥', () => {
            admin.forget(p.id);
            input.value = '';
            render();
            report('本页密钥已清除。');
        });
        button(actions, 'probe', '测试结构化输出', async () => {
            savedOnly();
            if (input.value) throw Error('请先应用或清空刚填写的密钥。');
            await admin.probe(p.id, life.signal);
            assertCurrent();
            if (box.isConnected && !changed) report('本次返回符合测试结构。未自动修改设置。');
        });
        note(box, '格式测试仅向所选模型发送一条固定测试指令，可能计费。');
        if (p.mode === 'direct') {
            button(actions, 'models', '拉取模型列表', async () => {
                savedOnly();
                if (input.value) throw Error('请先应用或清空刚填写的密钥。');
                const models = await admin.models(p.id, life.signal);
                assertCurrent();
                if (!box.isConnected || changed) return;
                list.replaceChildren();
                if (models.length === 0) return report('接口没有返回可选模型，请手动输入。');
                select(list, 'model-list', '可用模型', [['','请选择模型'], ...models.map(id => [id, id])], '', id => {
                    if (id) { p.model = id; render(); }
                });
            });
            const list = add(box, 'div');
        }
    }
    function profiles() {
        const p = current();
        const list = optionList(config.profiles);
        const picker = panel(body, '本聊天的模型');
        select(picker, 'default', '默认连接', list, config.defaultId, id => { config.defaultId = id; });
        select(picker, 'profile', '编辑连接', list, selected, id => { selected = id; render(); }, false);
        const actions = group(picker);
        button(actions, 'new', '新建连接', () => {
            const item = admin.newProfile();
            item.name = '连接 ' + (config.profiles.length + 1);
            item.preset = config.presets[0].id;
            config.profiles.push(item);
            selected = item.id;
            dirty(); render();
        });
        button(actions, 'as-default', '设为默认', () => { config.defaultId = selected; dirty(); render(); });
        button(actions, 'remove', '删除连接', () => {
            if (config.defaultId === p.id || config.routes.some(r => r.id === p.id)) throw Error('请先更换默认连接和应用分配，避免请求误发。');
            config.profiles = config.profiles.filter(row => row !== p);
            selected = config.defaultId;
            dirty(); render();
        }, 'danger-text');

        const editor = panel(body, '连接和输出');
        field(editor, 'name', '名称', p.name, value => {
            p.name = value;
            for (const select of picker.querySelectorAll('select')) {
                for (const option of select.options) if (option.value === p.id) option.textContent = value;
            }
        });
        select(editor, 'mode', '生成通道', Object.entries(admin.modes), p.mode, mode => {
            p.mode = mode;
            if (!isAPI(p)) { p.base = ''; p.model = ''; }
            render();
        });
        if (p.mode === 'current') note(editor, '通过酒馆当前连接提交文字。酒馆可能另附设置。');
        if (p.mode === 'quiet') note(editor, '按酒馆的静默预设组装，可能加入额外历史、角色与世界书。静默任务依次执行。');
        if (p.mode === 'profile') {
            const rows = admin.connections();
            select(editor, 'connection', '酒馆连接', [['','请选择连接'], ...rows.map(row => [row.id,
                [row.name,row.api,row.model,row.preset].filter(Boolean).join(' · ')])], p.connection, id => { p.connection = id; });
            note(editor, rows.some(row => row.id === p.connection) ? '采用指定连接和采样参数，不切换主聊天。' : '连接未选择或不可用，不会使用其他连接代替。');
            button(editor, 'refresh', '刷新列表', render);
        }
        if (isAPI(p)) {
            const base = field(editor, 'base', 'OpenAI 兼容根地址', p.base, value => { p.base = value.trim(); });
            base.placeholder = 'https://example.org/v1';
            base.autocomplete = 'off';
            field(editor, 'model', '模型名称', p.model, value => { p.model = value.trim(); });
            if (p.mode === 'direct') note(editor, '可先留空模型名称，保存后拉取列表。未选模型的连接不能生成。');
            note(editor, '地址、模型、预设和参数会随普通应用资料保存，请勿填入密钥。');
            if (p.mode === 'relay') note(editor, admin.hasRelay() ? 'TT 后台需本页密钥与宿主授权。' : '未检测到 TT 后台通道，不会自动直连。');
            credentials(body, p);
        }
        const limits = panel(body, '任务选项');
        select(limits, 'use-preset', '消息预设', optionList(config.presets), p.preset, id => { p.preset = id; });
        field(limits, 'tokens', '输出上限（1–131072）', p.maxTokens, value => { p.maxTokens = Number(value); }).inputMode = 'numeric';
        field(limits, 'timeout', '等待上限（秒，含排队）', p.timeout, value => { p.timeout = Number(value); }).inputMode = 'numeric';
        if (p.mode !== 'quiet') check(limits, 'parallel', '允许本聊天内该连接并行请求', p.parallel, v => { p.parallel = v; });
        if (isAPI(p)) {
            check(limits, 'stream', '流式接收，收齐后交付', p.stream, v => { p.stream = v; });
            check(limits, 'structured', '请求 JSON 对象或应用指定的结构', p.structured, v => { p.structured = v; });
            note(limits, '结构化输出取决于模型支持。需要纯文本或数组时请关闭。不自动降级重发。');
            const params = field(limits, 'params', '自定义采样参数（JSON）',
                typeof p.params === 'string' ? p.params : JSON.stringify(p.params,null,2), value => { p.params = value; }, 'area');
            note(limits, '可填 temperature、top_p、seed、frequency_penalty、presence_penalty、reasoning_effort、stop。null 删除选项。');
            button(limits, 'format', '校验并格式化', () => {
                p.params = admin.parameters(params.value);
                params.value = JSON.stringify(p.params, null, 2);
                dirty(); report('参数格式有效。');
            });
        }
    }
    function routes() {
        const target = panel(body, '按应用分配');
        const names = new Map(admin.apps().map(item => [item.id,item.name]));
        for (const row of config.routes) if (!names.has(row.app)) names.set(row.app, row.app);
        note(target, '未单独分配的应用跟随本聊天默认连接。分配不授予模型调用权限。');
        for (const [app, title] of names) {
            select(target, 'route-' + app, title,
                [['','跟随默认'], ...optionList(config.profiles)], config.routes.find(row => row.app === app)?.id ?? '', id => {
                    config.routes = config.routes.filter(row => row.app !== app);
                    if (id) config.routes.push({ app, id });
                });
        }
        const input = field(target, 'app-id', '按其他应用包名分配', '', null);
        input.placeholder = 'amin.writing';
        button(target, 'add-route', '添加分配', () => {
            const app = input.value.trim();
            if (!/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/u.test(app) || names.has(app)) throw Error('请填写尚未列出的有效应用包名。');
            config.routes.push({ app, id: config.defaultId });
            dirty(); render();
        });
    }
    function presets() {
        const p = config.presets.find(item => item.id === preset);
        const target = panel(body, '共享消息预设');
        select(target, 'preset', '编辑预设', optionList(config.presets), preset, id => { preset = id; render(); }, false);
        field(target, 'preset-name', '预设名称', p.name, value => { p.name = value; });
        const actions = group(target);
        function insert(item) {
            item.id = admin.newId();
            preset = item.id;
            config.presets.push(item);
            dirty(); render();
        }
        button(actions, 'preset-new', '新建', () => insert({ name: '新预设', blocks: [{ type:'request', role:'user', enabled:true, text:'' }] }));
        button(actions, 'preset-copy', '复制', () => insert({ ...structuredClone(p), name:p.name + ' 副本' }));
        button(actions, 'preset-delete', '删除', () => {
            if (config.profiles.some(row => row.preset === p.id)) throw Error('该预设仍被连接使用，请先更换。');
            config.presets = config.presets.filter(row => row !== p);
            preset = config.presets[0].id;
            dirty(); render();
        }, 'danger-text');
        note(target, '在连接中选用预设。素材来自调用应用本次提供的文字，缺项会在发送预览中说明。当前连接和静默预设使用合并文本。');
        p.blocks.forEach((b, i) => {
            const box = panel(body, (i + 1) + ' · ' + admin.kinds[b.type]);
            const required = b.type === 'request';
            if (!required) {
                select(box, 'type-' + i, '资料来源', Object.entries(admin.kinds).filter(([id]) => id !== 'request'), b.type, type => {
                    b.type = type; b.text = ''; render();
                });
                check(box, 'enabled-' + i, '启用', b.enabled, v => { b.enabled = v; });
                if (b.type === 'text') field(box, 'text-' + i, '自定义文字', b.text, v => { b.text = v; }, 'area');
            }
            select(box, 'role-' + i, '消息角色', [['system','系统'],['user','用户'],['assistant','助手']], b.role, v => { b.role = v; });
            const move = n => {
                p.blocks.splice(i,1);
                p.blocks.splice(i+n,0,b);
                dirty(); render();
            };
            const row = group(box);
            if (i) button(row, 'up-' + i, '上移', () => move(-1));
            if (i < p.blocks.length - 1) button(row, 'down-' + i, '下移', () => move(1));
            if (!required) button(row, 'delete-' + i, '移除', () => { p.blocks.splice(i,1); dirty(); render(); });
        });
        button(body, 'block-add', '添加消息块', () => {
            p.blocks.push({ type:'text', role:'system', enabled:true, text:'' });
            dirty(); render();
        });
    }
    function tasks() {
        const box = panel(body, '本页近期任务');
        note(box, '只显示本聊天的应用、连接名和状态。停止等待后，服务端可能仍在运行并计费。');
        button(box, 'refresh-tasks', '刷新任务', render);
        const items = admin.tasks();
        if (!items.length) note(box, '暂时没有任务。');
        for (const item of items) {
            const row = group(box);
            add(row, 'span', [item.app,item.name,item.state].join(' · '));
            if (item.running) button(row, 'cancel-' + item.id, '取消任务', () => { admin.cancel(item.id); render(); });
        }
    }
    const pages = { profiles, presets, routes, tasks };
    const tabs = Object.entries({profiles:'连接', presets:'预设', routes:'应用分配', tasks:'任务'}).map(([id,title]) =>
        [id,button(nav, id, title, () => { page = id; render(); })]);
    function render() {
        assertCurrent();
        if (secretInput) secretInput.value = '';
        secretInput = null;
        for (const [id,tab] of tabs) tab.setAttribute('aria-pressed', String(id === page));
        body.replaceChildren();
        pages[page]();
        update();
    }
    const save = button(controls, 'save', '保存本聊天设置', async () => {
        const next = admin.read(config);
        const before = admin.read(saved.value);
        busy = true; body.inert = true; update();
        try {
            const outcome = await ctx.store.write(next, saved.version);
            assertCurrent();
            for (const old of before.profiles) {
                if (!next.profiles.some(p => p.id === old.id && p.mode === old.mode && p.base === old.base)) admin.forget(old.id);
            }
            config = next;
            saved = { value:next, version:outcome.version };
            changed = false;
            render();
            report('已保存到本聊天。');
        } finally { busy = false; body.inert = false; update(); }
    }, 'primary');
    const reload = button(controls, 'reload', '放弃修改并重读', () => {
        saved = ctx.store.read();
        config = admin.read(saved.value);
        selected = config.defaultId;
        preset = current().preset;
        changed = false;
        render();
    }, 'quiet');
    render();
    function close() {
        life.abort();
        if (secretInput) secretInput.value = '';
        ctx.signal.removeEventListener('abort', close);
        shell.remove();
    }
    ctx.signal.addEventListener('abort', close, {once:true});
    return close;
}
