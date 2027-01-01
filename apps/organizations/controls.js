export function controls(root, options, render) {
    const { signal, readOnly, change, notice = () => {}, preferences, confirm } = options;
    const el = (to, tag, text = '', css = '', id = '') => {
        const node = root.ownerDocument.createElement(tag);
        if (text !== '') node.textContent = text;
        if (css) node.className = css;
        if (id) node.dataset.testid = 'organizations-' + id;
        to.append(node);
        return node;
    };
    const page = el(root, 'div', '', 'stack', 'editor');
    const section = (to=page, css='panel stack') => el(to,'div','',css);
    const row = to => section(to,'row');
    const note = (to,msg) => el(to,'p',msg,'muted');
    const body = (to,msg) => {
        const p = el(to,'p',msg);
        p.style.whiteSpace = 'pre-wrap';
        return p;
    };
    let revision = 0, busy = false, disposed = false;
    const active = () => !disposed && !signal?.aborted && root.isConnected !== false && root.contains(page);
    const fresh = () => {
        const rev = revision;
        return () => {
            if (!active() || rev !== revision) throw Error('页面或草稿已变化，旧结果未采用。');
            options.assertActive?.();
        };
    };
    const draw = () => { if (active()) { revision++; page.replaceChildren(); render(); } };
    const changed = (redraw=true) => { revision++; change(options.value); if(redraw) draw(); };
    const error = e => { if(active()) notice(e.message || '操作未完成。',true); };
    function button(to,id,label,fn,style='',view=false) {
        if (readOnly && !view) return;
        const node = el(to,'button',label,style,id);
        node.type = 'button';
        node.onclick = async () => {
            if (!active() || !page.contains(node) || busy) return;
            busy = true;
            node.disabled = true;
            try { options.assertActive?.(); await fn(); } catch(e) { error(e); }
            finally { busy = false; node.disabled = false; }
        };
        return node;
    }
    function input(to,id,title,start,fn,choices=null,view=false) {
        const wrap = el(to,'label',title,'field');
        const node = el(wrap,choices===true?'textarea':choices?'select':'input','','',id);
        if (choices===true) node.rows=3;
        else if (choices) for(const [key,text] of Object.entries(choices)) el(node,'option',text).value=key;
        else node.type='text';
        node.setAttribute('aria-label',title);
        node.value=start;
        node.disabled=!!readOnly&&!view;
        node[choices && choices!==true ? 'onchange':'oninput']=()=>{
            if (!active() || !page.contains(node) || node.disabled) return;
            revision++;
            try { options.assertActive?.(); fn(node.value); } catch(e) { error(e); }
        };
        return node;
    }
    const ask = async (title,preview,accept,dangerous=false,description='确认后仍需保存当前进度。') => {
        const check=fresh();
        const ok=await confirm({title,description,preview,accept,dangerous});
        check();
        return ok===true;
    };
    const prefs = () => readOnly ? {} : preferences?.read()?.value ?? {};
    async function writePrefs(edit) {
        if (!preferences) throw Error('当前没有可用的聊天偏好。');
        const {value, version}=preferences.read();
        const draft=structuredClone(value??{});
        edit(draft);
        await preferences.write(draft,version);
        if (active()) draw();
    }
    const stop = () => { disposed=true; page.remove(); };
    return { el,page,section,row,note,body,button,input,ask,prefs,writePrefs,changed,draw,stop,fresh };
}
