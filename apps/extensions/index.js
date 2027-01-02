import { change, MAX_BYTES, parsePackage, planInstall, readWorkshop } from './model.js';

export function activate(ctx) {
    return { mount: (root, { viewSignal } = {}) => mount(root, viewSignal, ctx) };
}

function mount(root, viewSignal, ctx) {
    const doc = root.ownerDocument;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, viewSignal, ctx.signal].filter(Boolean));
    let revision, data, busy = false, importText = '', generation = 0;
    function check() {
        signal.throwIfAborted();
        ctx.assertActive();
    }
    function read() {
        check();
        const current = ctx.store.read();
        data = readWorkshop(current.value);
        revision = current.version;
    }
    function add(parent, tag, className, text, id) {
        const el = doc.createElement(tag);
        if (className) el.className = className;
        if (text) el.textContent = text;
        if (id) el.dataset.testid = 'extensions-' + id;
        parent.append(el);
        return el;
    }
    read();
    const page = add(root, 'div', 'stack');
    const notice = add(page, 'div', 'notice', '', 'notice');
    notice.setAttribute('role', 'status');
    const body = add(page, 'div', 'stack');
    function begin() {
        generation++;
        body.replaceChildren();
        notice.textContent = '';
    }
    function report(text, error = false) {
        notice.className = error ? 'notice error' : 'notice';
        notice.textContent = text;
    }
    function action(fn) {
        const stamp = generation;
        return async () => {
            if (signal.aborted || stamp !== generation || busy) return;
            busy = true;
            body.inert = true;
            report('');
            try {
                check();
                await fn();
            } catch (error) {
                if (!signal.aborted) report(error.code === 'CONFLICT'
                    ? '其他窗口已更新资料，未覆盖。请先复制本页未保存内容，再重读或重新载入工作台。'
                    : error.message || '未完成操作，请重试。', true);
            } finally {
                busy = false;
                body.inert = false;
            }
        };
    }
    function button(parent, label, id, fn, style = '') {
        const el = add(parent, 'button', style, label, id);
        el.type = 'button';
        el.onclick = action(fn);
        return el;
    }
    async function write(op, id, value) {
        check();
        const next = change(data, op, id, value);
        const result = await ctx.store.write(next, revision);
        check();
        data = next;
        revision = result.version;
        if (ctx.scratch.draft?.id === id) delete ctx.scratch.draft;
        if (op === 'install') importText = '';
        if (op === 'save') edit(id);
        else directory(op === 'install' && data.entries.find(row=>row.pkg.id===id)?.state === 'enabled'
            ? 'view' : 'manage');
        report(op === 'save' ? '表单已保存到当前聊天。' : '已更新当前聊天的扩展工坊。');
    }
    function preview() {
        const pkg = parsePackage(importText);
        const verb = planInstall(data, pkg);
        const previous = data.entries.find(entry => entry.pkg.id === pkg.id);
        begin();
        const panel = add(body, 'div', 'panel stack');
        add(panel, 'strong', '', pkg.name);
        add(panel, 'div', 'muted', pkg.id + ' · ' + (previous ? previous.pkg.version + ' → ' : '') + pkg.version);
        if (pkg.description) add(panel, 'div', 'sub', pkg.description);
        const types = { text: '短文字', textarea: '长文字', integer: '整数', select: '单选', check: '勾选' };
        for (const field of pkg.fields) {
            const old = previous?.pkg.fields.find(f => f.id === field.id);
            const prefix = previous && !old ? '新增 · ' : '';
            add(panel, 'div', 'sub', prefix + field.label + ' · ' + types[field.type] +
                (old && old.label !== field.label ? '（原名 ' + old.label + '）' : '') +
                (field.options ? ' · ' + field.options.join(' / ') : ''));
        }
        add(body, 'div', 'muted', '来源未经验证。仅在当前聊天保存表单，无脚本、网络或宿主权限。' +
            (previous ? '相同 ID 会沿用已有内容，更新前请核对来源和字段含义。' : ''));
        const row = add(body, 'div', 'row');
        button(row, verb, 'install', () => write('install', pkg.id, pkg), 'primary');
        button(row, '返回检查', 'cancel', () => directory('install'));
    }
    function installPanel(parent) {
        const box = add(parent, 'div', 'panel stack');
        const file = add(add(box, 'label', 'field', '从本机选择 JSON 包'), 'input', '', '', 'file');
        file.type = 'file';
        file.accept = '.json,application/json';
        const paste = add(add(box, 'label', 'field', '或粘贴包内容'), 'textarea', '', '', 'paste');
        paste.rows = 3;
        paste.maxLength = MAX_BYTES;
        paste.value = importText;
        paste.placeholder = '仅接受 amin.form/1 格式，最多 32 KiB';
        const stamp = generation;
        paste.oninput = () => {
            if (!signal.aborted && !busy && generation===stamp) importText = paste.value;
        };
        const row = add(box, 'div', 'row');
        button(row, '预览安装或更新', 'preview', preview, 'primary');
        add(row, 'span', 'muted', '只在本机解析');
        file.onchange = action(async () => {
            const selected = file.files[0];
            file.value = '';
            if (!selected) return;
            if (selected.size > MAX_BYTES) throw Error('包大小上限为 32 KiB。');
            const text = await selected.text();
            check();
            paste.value = importText = text;
            preview();
        });
    }
    function directory(preferred) {
        begin();
        const enabled = data.entries.filter(row=>row.state==='enabled');
        const view = add(body,'div','stack');
        const install = add(body,'div','stack');
        const manage = add(body,'div','stack');
        const initial = preferred ?? (enabled.length ? 'view' : data.entries.length ? 'manage' : 'install');
        let nav;
        if (!enabled.length) {
            add(view,'p','muted',data.entries.length ? '没有启用的小应用。' : '还没有安装小应用。');
            if (ctx.pages) button(view,data.entries.length ? '管理小应用' : '从本机安装','start',
                () => nav.select(data.entries.length ? 'manage' : 'install'),'primary');
        }
        for (const {pkg,values} of enabled) {
            const card = add(view,'div','panel stack');
            const header = add(card,'div','row');
            add(header,'strong','stretch',pkg.name);
            button(header,'打开','open-'+pkg.id,()=>edit(pkg.id),'primary');
            if (pkg.description) add(card,'div','sub',pkg.description);
            const filled = pkg.fields.filter(f=>f.type==='check' ? values[f.id] : String(values[f.id] ?? '').trim()).length;
            add(card,'small','muted',pkg.version+' · 已填写或勾选 '+filled+' / '+pkg.fields.length+' 项');
        }
        installPanel(install);
        const top = add(manage,'div','row');
        add(top,'strong','stretch','本聊天已保留 '+data.entries.length+' / 24');
        button(top,'重读','reload',()=>{read();directory('manage');},'quiet');
        for (const { pkg, state } of data.entries) {
            const id = pkg.id;
            const card = add(manage, 'div', 'panel stack');
            const header = add(card, 'div', 'row');
            add(header, 'strong', 'stretch', pkg.name);
            add(header, 'span', 'badge', { enabled: '已启用', disabled: '已停用', removed: '已卸载 · 保留资料' }[state]);
            add(card, 'div', 'muted', id + ' · ' + pkg.version);
            if (pkg.description) add(card, 'div', 'sub', pkg.description);
            const row = add(card, 'div', 'row');
            const cmd = (name, text, style) => button(row, text, name + '-' + id, () => write(name, id), style);
            if (state === 'removed') cmd('restore', '重新安装', 'primary');
            else {
                if (state === 'enabled') cmd('disable', '停用');
                else cmd('enable', '启用', 'primary');
                cmd('uninstall', '卸载并保留资料', 'quiet');
            }
            const label = state === 'removed' ? '彻底移除包和资料' : '清空表单';
            button(row, label, 'clear-' + id, () => {
                if (doc.defaultView.confirm('仅对本聊天的 ' + id + ' 执行「' + label + '」？无法撤销。'))
                    return write('clear', id);
            }, 'danger-text');
        }
        nav = ctx.pages?.(body,{prefix:'extensions',label:'扩展工坊',initial,tabs:[
            {key:'view',label:'应用',panel:view},
            {key:'install',label:'安装',panel:install},
            {key:'manage',label:'管理',panel:manage},
        ]});
        if (preferred) nav?.select(preferred);
    }
    function edit(id) {
        const entry = data.entries.find(e => e.pkg.id === id && e.state === 'enabled');
        if (!entry) throw Error('请先启用此应用。');
        begin();
        const { pkg } = entry;
        const draft = ctx.scratch.draft;
        const restored = draft?.id === id && draft.version === revision;
        const values = structuredClone(restored ? draft.values : entry.values);
        const header = add(body, 'div', 'row');
        button(header, '返回工坊', 'back', () => {
            if (ctx.scratch.draft?.id === id) {
                if (!doc.defaultView.confirm('放弃未保存的填写内容并返回工坊？')) return;
                delete ctx.scratch.draft;
            }
            directory('view');
        }, 'quiet');
        add(header, 'strong', 'stretch', pkg.name);
        add(header, 'span', 'badge', pkg.version);
        add(body, 'div', 'muted', pkg.id + ' · 资料仅保存在本聊天。请勿填写密码或访问密钥。');
        if (restored) report('已恢复上次未保存的内容。');
        const panel = add(body, 'div', 'panel stack');
        for (const field of pkg.fields) {
            const checkbox = field.type === 'check';
            const label = add(panel, 'label', checkbox ? 'check' : 'field', field.label);
            const tag = ['textarea', 'select'].includes(field.type) ? field.type : 'input';
            const el = add(label, tag, '', '', 'field-' + field.id);
            if (tag === 'select') {
                add(el, 'option', '', '未选择').value = '';
                for (const v of field.options) add(el, 'option', '', v).value = v;
            } else if (tag === 'textarea') {
                el.rows = 4;
                el.maxLength = 4000;
            } else {
                el.type = checkbox ? 'checkbox' : 'text';
                if (field.type === 'integer') el.placeholder = '最多 12 位整数';
                if (!checkbox) el.maxLength = 240;
            }
            el.autocomplete = 'off';
            if (checkbox) el.checked = values[field.id];
            else el.value = values[field.id];
            const stamp = generation;
            el.oninput = () => {
                if (signal.aborted || busy || stamp !== generation) return;
                check();
                values[field.id] = checkbox ? el.checked : el.value;
                ctx.scratch.draft = { id, version: revision, values, dirty: true };
                report('有未保存的内容。');
            };
        }
        const row = add(body, 'div', 'row');
        button(row, '保存到本聊天', 'save', () => write('save', id, values), 'primary');
        button(row, '重读已保存内容', 'reload-form', () => {
            if (ctx.scratch.draft?.id === id && !doc.defaultView.confirm('重读将丢弃未保存内容，继续？')) return;
            read();
            if (ctx.scratch.draft?.id === id) delete ctx.scratch.draft;
            directory();
            edit(id);
        });
    }
    directory();
    const draft = ctx.scratch.draft;
    if (draft?.version === revision && data.entries.some(e => e.pkg.id === draft.id && e.state === 'enabled')) edit(draft.id);
    return () => { controller.abort(); page.remove(); };
}
