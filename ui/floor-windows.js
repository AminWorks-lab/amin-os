// Outside .mes_text so the host and other apps never quote a panel as chat.
const widths = ['100%', '75%', '50%'];
const heights = ['min(58vh, 560px)', 'min(80vh, 850px)', 'none'];
const alignments = ['0 auto 0 0', '0 auto', '0 0 0 auto'];

// One coordinator per chat scope. Tickets are issued before dialogs and mounts
// so a slow first click cannot take over from a later successful one.
export function floorPanels(prefs) {
    const visible=new Set();
    let multiple=prefs?.floorPanelMode==='multiple', serial=0, latest=0;
    const accepts=order=>multiple || order>=latest;
    function keep(selected) {
        for (const record of visible) if (record!==selected) record.hide();
    }
    return {
        get multiple(){return multiple;},
        next:()=>++serial, accepts,
        configure(next){
            multiple=next?.floorPanelMode==='multiple';
            if (multiple || visible.size<2) return;
            let last;
            for (const record of visible) if (!last || record.activated>last.activated) last=record;
            keep(last);
        },
        activate(record,order){
            if (!accepts(order)) return false;
            latest=Math.max(latest,order);
            record.activated=order;
            if (!multiple) keep(record);
            visible.add(record);
            return true;
        },
        forget:record=>visible.delete(record),
    };
}

export function floorWindows(anchor, services, reflect, openApp, report, onEmpty, panels) {
    const doc=anchor.ownerDocument, records=new Map();
    let group,batch;
    const expanded=id=>records.get(id)?.expanded() ?? false;
    function updateBatch() {
        const count=[...records.values()].filter(r=>r.ready).length;
        if (!panels.multiple || count<2) {
            if (batch && anchor.contains(batch)) batch.remove();
            return;
        }
        if (!batch) {
            batch=doc.createElement('button');
            batch.type='button';
            batch.dataset.testid='floor-panels';
            batch.onclick=()=>{
                if (!panels.multiple || !anchor.contains(batch)) return;
                const hide=!group.hidden;
                try {
                    const ready=[...records.values()].filter(r=>r.ready).sort((a,b)=>a.order-b.order);
                    if (!hide) for (const record of ready) record.check();
                    for (const record of ready) hide ? record.hide() : record.show(panels.next());
                } catch(error) {report(error);}
            };
        }
        const label=(group.hidden?'展开本楼面板':'收起本楼面板')+' · '+count;
        if (batch.textContent!==label) batch.textContent=label;
        batch.setAttribute('aria-expanded',String(!group.hidden));
        if (!anchor.contains(batch)) anchor.append(batch);
    }
    function update(id) {
        if (group) group.hidden=![...records.values()].some(r=>!r.host.hidden);
        reflect(id, expanded(id));
        updateBatch();
    }
    function close(record) {
        if (records.get(record.app.id)!==record) return;
        records.delete(record.app.id);
        panels.forget(record);
        record.control.abort();
        try { record.release?.(); } finally {
            record.host.remove();
            if (!records.size) {group?.remove();group=null;onEmpty?.();}
            update(record.app.id);
        }
    }
    function place(record,order) {
        let next;
        for (const item of records.values()) {
            if (item!==record && item.order>order && (!next || next.order>item.order)) next=item;
        }
        record.order=order;
        group.insertBefore(record.host,next?.host ?? null);
    }
    async function open(app,floor,prefs,checkLatest,order=panels.next(),mounted) {
        floor.assertActive();
        const existing=records.get(app.id);
        if (existing) {
            if (!existing.ready) {
                if (!checkLatest) close(existing);
                return;
            }
            if (!checkLatest && existing.expanded()) {existing.hide();return;}
            existing.check();
            return existing.show(order) ? existing : null;
        }
        const session=services.session();
        if (!session) throw Error('聊天还没有就绪。');
        const host=doc.createElement('div');
        host.hidden=true;
        host.className='amin-floor-window';
        host.dataset.floorWindow=app.id;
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
            ':host {display:block;min-width:0;container-type:inline-size}',
            ':host([hidden]) {display:none}',
            '.inline-pane {background:var(--paper);border:1px solid var(--line);border-radius:var(--radius, 10px);min-width:min(100%,280px);max-width:100%;overflow:hidden}',
            '.inline-tools {padding:8px 10px;background:var(--card);border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;align-items:center;gap:5px}',
            '.inline-tools button {font-size:13px;padding:4px 8px;min-height:32px}',
            '.inline-title {flex:1 1 145px;overflow-wrap:anywhere}',
            '.inline-content {padding:12px;overflow:auto;overflow-wrap:anywhere;min-width:0}',
            '.inline-content:focus-visible {outline-offset:-3px}',
            '@container (max-width: 420px) {.inline-title {flex-basis:100%} .inline-content,.inline-tools {padding:6px} .inline-tools button {padding-inline:5px}}',
        ].join('\n');
        const pane=add(shadow,'section','inline-pane');
        const bar=add(pane,'div','inline-tools');
        const title=add(bar,'strong','inline-title','第 '+(floor.index+1)+' 楼 · '+app.name);
        title.tabIndex=-1;
        pane.setAttribute('aria-label',title.textContent);
        const content=add(pane,'div','inline-content');
        content.tabIndex=0;
        const holder=add(content,'div');
        const record={app,host,control:new AbortController(), check:floor.assertActive,
            single:app.floor?.single || floor.latest && app.stores?.includes('progress'),
            expanded:()=>!host.hidden && !content.hidden,
            hide(){
                panels.forget(record);
                host.hidden=true;
                fold(false);
            },
            show(position){
                if (!panels.activate(record,position)) return false;
                if (host.hidden && record.order!==position) place(record,position);
                host.hidden=false;
                fold(false);
                return true;
            },
            locate(){
                if (record.control.signal.aborted || !host.isConnected || !record.expanded()) return false;
                record.check();
                title.focus({preventScroll:true});
                pane.scrollIntoView?.({block:'start',inline:'nearest'});
                return true;
            }};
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
        if (app.floor && openApp) {
            const desktop=button('desktop','桌面版',async()=>{
                if (desktop.disabled) return;
                desktop.disabled=true;
                try {
                    record.check();
                    await openApp(app.id);
                } catch(error) {
                    if (!record.control.signal.aborted) report(error);
                } finally {desktop.disabled=false;}
            });
            desktop.title='打开桌面应用，不转交本楼正文或临时输入';
        }
        const collapse=button('fold','折叠',()=>{
            if (host.hidden) return;
            if (content.hidden) record.show(panels.next());
            else fold(true);
        });
        function fold(hidden) {
            content.hidden=hidden;
            collapse.textContent=hidden?'展开':'折叠';
            collapse.setAttribute('aria-expanded',String(!hidden));
            update(app.id);
        }
        button('close','关闭',()=>close(record));
        if (!group) {
            group=doc.createElement('div');
            group.className='amin-floor-stack';
            anchor.after(group);
        }
        place(record,order);
        records.set(app.id,record);
        fold(false);
        applyTheme(record,prefs);
        try {
            const signal=record.control.signal;
            let release;
            if (app.id==='history') release=await session.mountHistory(holder,floor,signal);
            else if (app.id==='summary') {
                const notice=add(holder,'p','notice');
                notice.hidden=true;
                const area=add(holder,'div','stack');
                const report=item=>{notice.hidden=false;notice.textContent=item.text;};
                let revision=0;
                record.refresh=async()=>{
                    if (signal.aborted) return;
                    const token=++revision;
                    area.textContent='正在核对候选和保存版本…';
                    try {
                        const [index,{displayTurn}]=await Promise.all([session.turnSummaries(),import('./turns.js')]);
                        if (signal.aborted || token!==revision) return;
                        floor.assertActive();
                        const snapshot=index?.detail(floor);
                        if (!snapshot) throw Error('本楼没有可核对的修改。');
                        area.replaceChildren();
                        displayTurn(area,{floor,signal,snapshot,openApp,report,refresh:record.refresh});
                    } catch(error) {
                        if (signal.aborted || token!==revision) return;
                        if (!record.ready) throw error;
                        area.textContent=error.message || '本楼记录已变化。';
                        const retry=add(area,'button','quiet','重新核对');
                        retry.type='button';retry.onclick=record.refresh;
                    }
                };
                await record.refresh();
            } else {
                const action=checkLatest || app.floor.action==='play' ? undefined : app.floor.action;
                release=await session.mount(app.id,holder,{action,floor,inline:true},signal);
            }
            if (record.control.signal.aborted) {release?.();return;}
            record.release=release;
            if (checkLatest) checkLatest();
            else floor.assertActive();
            mounted?.();
            record.ready=true;
            if (!record.show(order)) {update(app.id);return;}
            return record;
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
        open,expanded,updateBatch,
        get size(){return records.size;},
        single(id) {const record=records.get(id);return record?.single ? record : null;},
        close,
        cancelPending(id){
            const record=records.get(id);
            if (record && !record.ready) close(record);
        },
        refreshSummary(){
            const record=records.get('summary');
            if (record?.ready) void record.refresh();
        },
        sync(apps,prefs,history,summary) {
            for (const record of records.values()) {
                const id=record.app.id;
                const available=id==='history'?history:id==='summary'?summary:apps.some(a=>a.id===id);
                if (prefs?.floorWindows===false || !available) close(record);
                else applyTheme(record,prefs);
            }
        },
        dispose(){for (const record of records.values()) close(record);},
    };
}
