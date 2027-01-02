import { showLibrary } from './library.js';
import { formDraft } from './scratch.js';

export function activate(ctx) {
    return { mount: (root,options) => mount(root, ctx,options) };
}

function mount(root, ctx,{reload:reset=false}={}) {
    const admin = ctx.host.ai, doc = root.ownerDocument;
    const life = new AbortController();
    const assertCurrent = () => {
        if (life.signal.aborted) throw Error('窗口已关闭。');
        ctx.assertActive();
    };
    assertCurrent();
    let saved = ctx.store.read();
    let config = admin.read(saved.value);
    const scratch = ctx.scratch ?? {};
    if (reset) delete scratch.draft;
    // A session can be replaced between committing a write and returning its
    // receipt. Don't restore that exact completed edit as an obsolete draft.
    if (scratch.draft && !scratch.draft.missing && saved.version === scratch.draft.version + 1) {
        const latest = formDraft(config,admin,scratch.draft);
        if (!latest.missing && JSON.stringify(latest.value) === JSON.stringify(scratch.draft.value)) delete scratch.draft;
    }
    const pending = scratch.draft;
    if (pending) config = structuredClone(pending.value);
    let selected = config.defaultId, preset = config.profiles.find(p => p.id === selected).preset;
    if (config.profiles.some(p=>p.id===pending?.selected)) selected = pending.selected;
    if (config.presets.some(p=>p.id===pending?.preset)) preset = pending.preset;
    let changed = !!pending, busy = false, page = pending?.page ?? 'profiles', secretInput, passInput, testing;
    let version = pending?.version ?? saved.version, stale = version !== saved.version;
    let missing = !!pending?.missing;
    let modelLookup, modelList, onceInput, selectedEntry;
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
    const paged = typeof ctx.pages === 'function' && typeof shell.prepend === 'function';
    const nav = paged ? null : group(shell);
    const status = add(shell, 'p', '', 'notice', 'notice');
    status.setAttribute('role','status');
    const controls = group(shell);
    const footer = add(shell, 'p', '', 'muted', 'state');
    const content = add(shell,'div','','stack');
    let body = content, navigation;
    function fold(parent, title, id) {
        const details = add(parent,'details','','panel stack',id);
        add(details,'summary',title,'',id+'-toggle');
        return details;
    }
    function fields(parent) {
        const row = group(parent);
        row.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr));align-items:end';
        return row;
    }
    function report(text = '', error = false) {
        if (life.signal.aborted) return;
        status.textContent = text;
        status.classList.toggle('error', error);
    }
    function remember() {
        if (!changed || life.signal.aborted || ctx.signal.aborted) return;
        scratch.draft = formDraft(config,admin,{version,selected,preset,page,missing});
    }
    function dirty() {
        stopLookup();
        changed = true;
        remember();
        report();
        update();
    }
    function update() {
        footer.textContent = (stale ? '已保存版本有变化，旧草稿仅供核对。请放弃修改并重读后再编辑。' :
            changed ? '尚未保存。生成仍使用上一次保存的设置。' : '仅此聊天使用。切换模型前会展示本次提交内容。') +
            (scratch.draft?.missing ? ' 部分字段未暂存，请核对地址、参数或敏感文字并重新填写。' : '');
        save.disabled = busy || !changed || stale;
        reload.disabled = busy;
        content.inert = busy;
        if (navigation) navigation.bar.inert = busy;
        controls.hidden = paged && !changed && !busy;
        footer.hidden = paged && !changed && !stale;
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
            if (edit) changed = true;
            change(el.value);
            if (edit) dirty();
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
    async function locked(work) {
        busy = true; update();
        try { await work(); }
        finally { busy = false; update(); }
    }
    function useDraft(next) {
        assertCurrent();
        config = next;
        selected = next.profiles.at(-1).id;
        preset = current().preset;
        page = 'profiles'; dirty(); render();
        report('已新增草稿。请核对连接、模型和应用分配后保存本聊天设置。');
    }
    function stopLookup() {
        modelLookup?.abort();
        modelLookup = null;
        modelList?.replaceChildren();
        if (onceInput) onceInput.value = '';
    }
    function modelPicker(target,p,storedInput) {
        const box = panel(target,'读取直连模型');
        const draft = !storedInput;
        if (draft) {
            note(box,'可先读取再保存。只使用此处填写的单次密钥，不读取原连接密钥。保存后需单独应用本页密钥。');
            onceInput = field(box,'model-once','读取列表专用密钥（可选）','',null,'password');
            onceInput.autocomplete = 'off';
            onceInput.spellcheck = false;
        }
        const row = group(box);
        button(row,'models','拉取模型列表',async () => {
            if (!draft) {
                savedOnly();
                if (storedInput.value) throw Error('请先应用或清空刚填写的密钥。');
            }
            const options = draft ? {base:p.base,once:onceInput.value.trim()} : undefined;
            stopLookup();
            const job = modelLookup = new AbortController();
            report('正在读取模型列表…');
            try {
                const models = await admin.models(p.id,job.signal,options);
                if (modelLookup !== job || job.signal.aborted || selected !== p.id || !box.isConnected) return;
                assertCurrent();
                if (!models.length) return report('接口没有返回可选模型，请手动输入。');
                select(list,'model-list','可用模型',[['','请选择模型'],...models.map(id=>[id,id])],
                    models.includes(p.model)?p.model:'',id=>{
                        if (id) { p.model = id; dirty(); render(); }
                    },false);
                report('已读取 '+models.length+' 个模型，选择并保存后生效。');
            } catch (error) {
                if (modelLookup === job && !job.signal.aborted) throw error;
            } finally { if (modelLookup === job) modelLookup = null; }
        });
        button(row,'models-stop','停止读取',()=>{ stopLookup(); report('已停止读取模型列表。'); },'quiet');
        const list = modelList = add(box,'div');
    }
    function credentials(target, p) {
        const box = panel(target, '本页密钥');
        if (!saved.value || changed || !saved.value.profiles.some(x => x.id === p.id && x.base === p.base && x.mode === p.mode)) {
            note(box, '请先保存连接，再为该地址设置密钥。');
            if (p.mode === 'direct') modelPicker(target,p);
            return;
        }
        let local = false, usable = false, readable = true;
        try { local = admin.hasLocal(p.id); } catch { readable = false; }
        try { usable = admin.hasKey(p.id); } catch { note(box,'加密记录已变化，请清除或重新解锁。'); }
        note(box, p.base + ' · ' + (usable ? '已设置' : '尚未设置') + '。默认仅在页面内存中使用，不写入聊天。');
        const input = secretInput = field(box, 'secret', '新密钥', '', null, 'password');
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.style.cssText = 'background:var(--card);border:1px solid var(--line);padding:10px;border-radius:var(--desk-radius,0px)';
        const actions = group(box);
        button(actions, 'set-key', '应用到本页', () => {
            savedOnly();
            admin.setKey(p.id, input.value.trim());
            input.value = '';
            render();
            report('本页密钥已更新。');
        });
        button(actions, 'clear-key', '清除本页及本机密钥', () => {
            savedOnly();
            input.value = '';
            if (readable) admin.erase(p.id);
            else admin.forget(p.id);
            render();
            report(readable ? '已清除此连接的密钥。' : '已清除本页密钥。本机存储不可用，无法确认加密记录是否已清除。',!readable);
        });
        if (local) button(actions, 'lock', '仅锁定本页', () => {
            admin.forget(p.id);
            input.value = '';
            render();
            report('已锁定。再次使用前需输入口令解锁。');
        });
        if (readable) {
            const localBox = add(box,'details');
            add(localBox,'summary',local ? '本机已加密保存 · 按需解锁' : '可选 · 在本机加密记住');
            note(localBox,'仅此聊天、安装与连接可解锁。请先应用新密钥，再用独立长口令加密。忘记口令无法找回。停用、卸载或改址将清除记录。');
            const pass = passInput = field(localBox,'passphrase','独立口令（至少 12 字符）','',null,'password');
            pass.autocomplete = 'off';
            pass.spellcheck = false;
            const controls = group(localBox);
            async function use(unlock) {
                savedOnly();
                if (input.value) throw Error('请先应用或清空新密钥。');
                const password = pass.value;
                pass.value = '';
                busy = true; update();
                try {
                    if (unlock) await admin.unlock(p.id,password,life.signal);
                    else await admin.remember(p.id,password,life.signal);
                    assertCurrent();
                    render();
                    report(unlock ? '已解锁至本页。' : '已加密保存在本机。');
                } finally { busy = false; update(); }
            }
            if (local) button(controls,'unlock','解锁到本页',() => use(true));
            if (usable) button(controls,'remember',local?'用当前密钥重新加密':'加密保存本页密钥',() => use(false));
        } else note(box,'本机存储不可用，仍可只使用本页密钥。');
        if (p.mode === 'direct') modelPicker(target,p,input);
        const tests = fold(target,'兼容性测试与诊断','diagnostics');
        if (p.mode === 'relay') button(tests,'relay-info','检查 TT 通道（不发送）',() => {
            savedOnly();
            const info = admin.relayInfo(p.id);
            report('TT 后台'+(info.available?'已检测到':'不可用')+' · '+(info.hasKey?'已有本页密钥':'缺少本页密钥')+
                ' · '+info.base+' · '+info.model+' · 等待 '+info.timeout+' 秒。未核验地址许可与后台保活。不会回退直连。');
        });
        note(tests,'每次只发送一条固定指令，逐次确认，可能计费。仅“当前采样参数”携带自定义参数。单次成功不保证其他组合可用。');
        const choices = group(tests);
        for (const [kind,label] of Object.entries(admin.probeKinds)) {
            button(choices,kind==='schema'?'probe':'probe-'+kind,label,async () => {
                savedOnly();
                if (testing) throw Error('请等待本次测试结束，或先取消。');
                if (input.value) throw Error('请先应用或清空刚填写的密钥。');
                const control = testing = new AbortController();
                try {
                    report(label+' · 等待确认或模型响应。'+(p.mode==='relay' ? '首次连接请留意酒馆的地址授权窗口。' : ''));
                    await admin.probe(p.id, control.signal,kind);
                    assertCurrent();
                    if (box.isConnected && !changed) result.textContent += '通过 · '+label+' · '+p.model+'\n';
                    report(label+' · 本次符合要求，未修改设置。');
                } catch (error) {
                    if (box.isConnected && !changed) result.textContent += label+' · '+(control.signal.aborted?'已取消':error.message)+'\n';
                    if (!control.signal.aborted) throw error;
                } finally { if (testing===control) testing = undefined; }
            });
        }
        button(choices,'probe-stop','停止测试',() => {
            if (testing) { testing.abort(); report('已停止等待。已发出的请求可能仍会计费。'); }
        });
        const result = add(tests,'pre','','muted','probe-result');
        result.style.whiteSpace='pre-wrap';
    }
    const requestBlocks = () => [{ type:'request', role:'user', enabled:true, text:'' }];
    function cleanPresetId() {
        const plain = config.presets.find(({blocks}) => {
            const [b] = blocks;
            return blocks.length === 1 && b.type === 'request' && b.enabled && b.role === 'user' && b.text === '';
        });
        if (plain) return plain.id;
        if (config.presets.length >= 40) throw Error('没有仅含用户要求的预设。请先腾出一个预设名额，再新建连接。');
        const id = admin.newId();
        config.presets.push({id,name:'仅本次要求',blocks:requestBlocks()});
        return id;
    }
    function profiles() {
        const p = current();
        const list = optionList(config.profiles);
        const picker = add(body,'section','','panel stack');
        const choose = fields(picker);
        select(choose, 'profile', '编辑连接', list, selected, id => { selected = id; render(); }, false);
        const defaultField = select(choose, 'default', '本聊天默认', list, config.defaultId, id => {
            config.defaultId = id;
            setDefault.hidden = id===selected;
        });
        const actions = group(picker);
        button(actions, 'new', '新建连接', () => {
            if (config.profiles.length >= 40) throw Error('已达到 40 个连接上限，请先整理。');
            const item = admin.newProfile();
            item.name = '连接 ' + (config.profiles.length + 1);
            item.preset = cleanPresetId();
            config.profiles.push(item);
            selected = item.id;
            preset = item.preset;
            dirty(); render();
        });
        const setDefault = button(actions, 'as-default', '设为默认', () => {
            config.defaultId = defaultField.value = selected;
            setDefault.hidden = true;
            dirty();
        });
        setDefault.hidden = config.defaultId === selected;
        button(actions,'host-copy','读取酒馆地址与模型',()=>locked(async()=>{
            const draft = await admin.copyHost(config,life.signal);
            if (draft) useDraft(draft);
        }));
        if (!paged) button(actions,'to-library','打开本机连接库',()=>{ page='library'; render(); });
        const remove = button(actions, 'remove', '删除连接', () => {
            if (config.defaultId === p.id || config.routes.some(r => r.id === p.id)) throw Error('请先更换默认连接和应用分配，避免请求误发。');
            config.profiles = config.profiles.filter(row => row !== p);
            selected = config.defaultId;
            dirty(); render();
        }, 'danger-text');
        remove.hidden = config.profiles.length===1;

        const editor = add(body,'section','','panel stack');
        const identity = fields(editor);
        field(identity, 'name', '名称', p.name, value => {
            p.name = value;
            for (const select of picker.querySelectorAll('select')) {
                for (const option of select.options) if (option.value === p.id) option.textContent = value;
            }
        });
        select(identity, 'mode', '生成通道', Object.entries(admin.modes), p.mode, mode => {
            p.mode = mode;
            if (!isAPI(p)) { p.base = ''; p.model = ''; }
            if (mode !== 'profile') p.connection = '';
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
            if (p.mode === 'direct') note(editor, '填好根地址后即可读取模型，也可手填。选好模型并保存后才能生成。');
            note(editor, '地址、模型、预设和参数会随普通应用资料保存，请勿填入密钥。');
            if (p.mode === 'relay') note(editor, admin.hasRelay() ? 'TT 后台需本页密钥与宿主授权。' : '未检测到 TT 后台通道，不会自动直连。');
            credentials(body, p);
        }
        const limits = panel(body, '生成选项');
        const options = fields(limits);
        select(options, 'use-preset', '消息预设', optionList(config.presets), p.preset, id => { p.preset = id; });
        field(options, 'tokens', '输出上限（1–131072）', p.maxTokens, value => { p.maxTokens = Number(value); }).inputMode = 'numeric';
        field(options, 'timeout', '含排队等待（秒）', p.timeout, value => { p.timeout = Number(value); }).inputMode = 'numeric';
        if (p.mode !== 'quiet') check(limits, 'parallel', '允许本聊天内该连接并行请求', p.parallel, v => { p.parallel = v; });
        if (isAPI(p)) {
            check(limits, 'stream', '流式接收，收齐后交付', p.stream, v => { p.stream = v; });
            check(limits, 'structured', '请求 JSON 对象或应用指定的结构', p.structured, v => { p.structured = v; });
            note(limits, '结构化输出取决于模型支持。需要纯文本或数组时请关闭。不自动降级重发。');
            const advanced = fold(body,'自定义采样参数','advanced');
            const params = field(advanced, 'params', '采样参数（JSON）',
                typeof p.params === 'string' ? p.params : JSON.stringify(p.params,null,2), value => { p.params = value; }, 'area');
            note(advanced, '可填 temperature、top_p、seed、frequency_penalty、presence_penalty、reasoning_effort、stop。null 删除选项。');
            button(advanced, 'format', '校验并格式化', () => {
                p.params = admin.parameters(params.value);
                params.value = JSON.stringify(p.params, null, 2);
                dirty(); report('参数格式有效。');
            });
            const row = group(advanced);
            const param = select(row,'param-name','删除覆盖项',
                ['temperature','top_p','seed','frequency_penalty','presence_penalty','reasoning_effort','stop'].map(id=>[id,id]),
                'temperature',()=>{},false);
            button(row,'param-delete','移除此项',() => {
                const values = admin.parameters(params.value);
                delete values[param.value];
                p.params = values;
                params.value = JSON.stringify(values,null,2);
                dirty(); report('保存后不再发送 '+param.value+'。');
            });
            button(row,'param-reset','清空采样覆盖',() => {
                p.params = {};
                params.value = '{}';
                dirty();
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
        button(actions, 'preset-new', '新建', () => insert({ name: '新预设', blocks: requestBlocks() }));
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
            let hint;
            select(box, 'role-' + i, '消息角色', [['system','系统'],['user','用户'],['assistant','助手']], b.role, v => {
                b.role = v;
                if (hint) hint.hidden = v === 'user';
            });
            if (required) {
                hint = add(box,'p','部分接口要求有用户（user）消息。若请求被拒，可将本次要求改为用户。','muted','request-role-hint');
                hint.hidden = b.role === 'user';
            }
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
        note(box, '仅显示本聊天的任务摘要。停止等待后，服务端可能仍在运行并计费。');
        button(box, 'refresh-tasks', '刷新任务', render);
        button(box, 'clear-tasks', '清除已结束任务', () => { admin.clearCompleted();render(); });
        const items = admin.tasks();
        if (!items.length) note(box, '暂时没有任务。');
        for (const item of items) {
            const row = group(box);
            const duration = Math.max(0,(item.ended ?? Date.now())-item.started);
            add(row, 'span', [item.app,item.name,item.channel,item.model,item.state,
                new Date(item.started).toLocaleTimeString(),(duration/1000).toFixed(1)+' 秒'].filter(Boolean).join(' · '));
            if (item.running) button(row, 'cancel-' + item.id, '取消任务', () => { admin.cancel(item.id); render(); });
        }
    }
    function library() {
        showLibrary(body,{admin,config,selected,selectedEntry,add,note,group,button,field,select,panel,
            savedOnly,locked,useDraft,signal:life.signal,
            choose(id,message) { selectedEntry=id;render();if(message)report(message); },
        });
        if (paged) defaults(fold(body,'本机默认模板与密钥清理','defaults'));
    }
    function defaults(parent=body) {
        if (!paged) button(parent,'defaults-library','打开多份命名配置库',()=>{page='library';render();});
        const box = panel(parent,'同账号的本机默认连接模板');
        note(box,'只共享一条连接及其请求选项。不会包含密钥、预设正文或应用分配，不会自动应用。复制时会新增连接并设为本聊天默认，消息预设只包含本次要求。');
        let previous;
        try { previous = admin.template(); }
        catch (error) { note(box,error.message); }
        if (previous) {
            const details = add(box,'pre',JSON.stringify({...previous,id:undefined,preset:undefined},null,2),'muted','template-preview');
            details.style.whiteSpace = 'pre-wrap';
            button(box,'template-copy','复制为本聊天默认（待保存）',() => {
                config = admin.copyTemplate(previous,config);
                selected = config.defaultId; preset = current().preset;
                page = 'profiles'; dirty(); render();
            });
        } else note(box,'暂无可用模板。');
        button(box,'template-save','将已保存的本聊天默认连接设为模板',() => locked(async () => {
            savedOnly();
            if (await admin.publish(life.signal)) { render(); report('已保存模板。其他聊天保持原样。'); }
        }));
        button(box,'template-clear','删除本机模板',() => { admin.clearTemplate(); render(); report('本机模板已删除。'); });
        const keys = panel(parent,'本聊天密钥');
        button(keys,'erase-all','清除本聊天全部本页及本机密钥',() => {
            admin.eraseAll(); render(); report('已清除本聊天密钥并取消等待中的请求。');
        });
    }
    const pages = { profiles, presets, routes, tasks, defaults, library };
    const labels = {profiles:'连接', library:'配置库', presets:'预设', routes:'分配', tasks:'任务'};
    const panels = {};
    const tabKey = id => id==='profiles'?'view':id;
    const pageId = key => key==='view'?'profiles':key;
    const tabs = paged ? [] : Object.entries({...labels,defaults:'本机模板'}).map(([id,title]) =>
        [id,button(nav, id, title, () => { page = id; render(); })]);
    function render() {
        assertCurrent();
        stopLookup();
        modelList = null; onceInput = null;
        testing?.abort();
        if (passInput) passInput.value = '';
        passInput = null;
        if (secretInput) secretInput.value = '';
        secretInput = null;
        for (const [id,tab] of tabs) tab.setAttribute('aria-pressed', String(id === page));
        body.replaceChildren();
        if (navigation) {
            if (navigation.current !== tabKey(page)) navigation.select(tabKey(page));
            body = panels[page];
        }
        pages[page]();
        remember();
        update();
    }
    const save = button(controls, 'save', '保存本聊天设置', async () => {
        if (version !== ctx.store.read().version) {
            stale = true;
            update();
            throw Error('设置版本冲突，请先核对并重读。');
        }
        const next = admin.read(config);
        const before = admin.read(saved.value);
        busy = true; update();
        try {
            const outcome = await ctx.store.write(next, saved.version);
            assertCurrent();
            for (const old of before.profiles) {
                if (!next.profiles.some(p => p.id === old.id && p.mode === old.mode && p.base === old.base)) admin.forget(old.id);
            }
            config = next;
            saved = { value:next, version:outcome.version };
            version = saved.version;
            delete scratch.draft;
            stale = missing = false;
            changed = false;
            render();
            report('已保存到本聊天。');
        } finally { busy = false; update(); }
    }, 'primary');
    const reload = button(controls, 'reload', '放弃修改并重读', () => {
        saved = ctx.store.read();
        config = admin.read(saved.value);
        selected = config.defaultId;
        preset = current().preset;
        version = saved.version;
        delete scratch.draft;
        stale = missing = false;
        changed = false;
        render();
    }, 'quiet');
    if (paged) {
        if (page==='defaults') page='library';
        const tabs = Object.entries(labels).map(([id,label])=>{
            const panel = panels[id] = add(content,'div','','stack');
            return {key:tabKey(id),label,panel};
        });
        body = panels[page];
        navigation = ctx.pages(shell,{prefix:'ai',label:'AI 设置',initial:tabKey(page),tabs,
            onChange(key) {
                if (page===pageId(key) || life.signal.aborted) return;
                page = pageId(key);
                report();
                render();
            },
        });
        if (!pending) page = pageId(navigation.current);
    }
    render();
    if (pending) report(stale ? '其他窗口更新过设置，请核对旧草稿。' : '已恢复本聊天的临时草稿。密钥和口令输入框不会恢复。',stale);
    function close() {
        life.abort();
        stopLookup();
        testing?.abort();
        if (passInput) passInput.value = '';
        if (secretInput) secretInput.value = '';
        ctx.signal.removeEventListener('abort', close);
        navigation?.dispose?.();
        shell.remove();
    }
    ctx.signal.addEventListener('abort', close, {once:true});
    return close;
}
