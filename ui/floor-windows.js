// Outside .mes_text so the host and other apps never quote a panel as chat.
const widths = ['100%', '75%', '50%'];
const heights = ['min(58vh, 560px)', 'min(80vh, 850px)', 'none'];
const alignments = ['0 auto 0 0', '0 auto', '0 0 0 auto'];

export function floorWindows(anchor, services) {
    const doc=anchor.ownerDocument, records=new Map();
    let group;
    function close(record) {
        if (records.get(record.app.id)!==record) return;
        records.delete(record.app.id);
        record.control.abort();
        try { record.release?.(); } finally {
            record.host.remove();
            if (!records.size) {group?.remove();group=null;}
        }
    }
    async function open(app,floor,prefs) {
        floor.assertActive();
        const existing=records.get(app.id);
        if (existing) {
            existing.expand();
            existing.title.focus();
            return;
        }
        const session=services.session();
        if (!session) throw Error('聊天还没有就绪。');
        const host=doc.createElement('div');
        host.className='amin-floor-window';
        host.dataset.floorWindow=app.id;
        host.style.display='block';
        host.style.minWidth='0';
        const shadow=host.attachShadow({mode:'open'});
        const add=(parent,tag,cls='',text='')=>{
            const el=doc.createElement(tag);
            if (cls) el.className=cls;
            if (text) el.textContent=text;
            parent.append(el);
            return el;
        };
        const link=add(shadow,'link');
        link.rel='stylesheet';link.href=services.styleURL;
        add(shadow,'style').textContent=[
            '.inline-pane {background:var(--paper);border:1px solid var(--line);border-radius:14px;min-width:min(100%,280px);max-width:100%;overflow:hidden}',
            '.inline-tools {padding:8px 10px;background:var(--card);border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;align-items:center;gap:5px}',
            '.inline-tools button {font-size:13px;padding:4px 8px;min-height:32px}',
            '.inline-title {flex:1 1 145px;overflow-wrap:anywhere}',
            '.inline-content {padding:12px;overflow:auto;overflow-wrap:anywhere;min-width:0}',
            '.inline-content:focus-visible {outline-offset:-3px}',
        ].join('\n');
        const pane=add(shadow,'section','inline-pane');
        const bar=add(pane,'div','inline-tools');
        const title=add(bar,'strong','inline-title','第 '+(floor.index+1)+' 楼 · '+app.name);
        title.tabIndex=-1;
        pane.setAttribute('aria-label',title.textContent);
        const content=add(pane,'div','inline-content');
        content.tabIndex=0;
        const holder=add(content,'div');
        const record={app,host,title,control:new AbortController(),expand:()=>fold(false)};
        const button=(key,text,fn)=>{
            const b=add(bar,'button','quiet',text);
            b.type='button';b.dataset.testid='inline-'+key;
            b.onclick=()=>{if (!record.control.signal.aborted) fn();};
            return b;
        };
        let width=0,height=0,align=0;
        pane.style.width=widths[width];pane.style.margin=alignments[align];content.style.maxHeight=heights[height];
        const size=button('width','宽 100%',()=>{
            width=(width+1)%widths.length;
            pane.style.width=widths[width];size.textContent='宽 '+widths[width];
        });
        const high=button('height','标准高度',()=>{
            height=(height+1)%heights.length;
            content.style.maxHeight=heights[height];high.textContent=['标准高度','较高','随内容'][height];
        });
        const position=button('align','靠左',()=>{
            align=(align+1)%alignments.length;
            pane.style.margin=alignments[align];position.textContent=['靠左','居中','靠右'][align];
        });
        const collapse=button('fold','折叠',()=>fold(!content.hidden));
        function fold(hidden) {
            content.hidden=hidden;
            collapse.textContent=hidden?'展开':'折叠';
            collapse.setAttribute('aria-expanded',String(!hidden));
        }
        fold(false);
        button('close','关闭',()=>close(record));
        if (!group) {
            group=doc.createElement('div');
            group.className='amin-floor-stack';
            anchor.after(group);
        }
        group.append(host);
        records.set(app.id,record);
        applyTheme(record,prefs);
        try {
            const release=await session.mount(app.id,holder,{action:app.floor.action,floor,inline:true},record.control.signal);
            if (record.control.signal.aborted) {release?.();return;}
            record.release=release;
            floor.assertActive();
        } catch(error) {
            if (!record.control.signal.aborted) {close(record);throw error;}
        }
    }
    function applyTheme({host,app},prefs) {
        const override=prefs?.overrides?.[app.id];
        host.dataset.theme=override?.theme || prefs?.theme || 'auto';
        host.dataset.zoom=String(override?.zoom || prefs?.zoom || 100);
    }
    return {
        open,
        sync(apps,prefs) {
            for (const record of records.values()) {
                if (!prefs?.floorWindows || !apps.some(a=>a.id===record.app.id)) close(record);
                else applyTheme(record,prefs);
            }
        },
        dispose(){for (const record of records.values()) close(record);},
    };
}
