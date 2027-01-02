import { byId, check, estimate, speedKmh, units, routes, destinations, currentLocation, summary, validate, move, visible } from './model.js';
import { serialize, parse, addTemplate, promptFor, generateDraft } from './exchange.js';
import { originalPanel } from './originals.js';

export function travelCommands(value,route,to,sceneId,minutes,reason) {
    const next=move(value,route), live=currentLocation(next);
    check(live.id===to.id && live.mapId===to.mapId && live.name===to.name,'目的地已变化，请重新规划。');
    check(Number.isSafeInteger(minutes) && minutes>0 && minutes<=52560000,'请输入 1 至 52560000 的整数分钟。');
    check(minutes===estimate(route,speedKmh(value.travel)) || reason.trim(),'手动填写时间需要说明原因。');
    return [
        {owner:'amin.map',method:'move',arg:route},
        {owner:'amin.scene',method:'travel',arg:{to:{id:live.id,mapId:live.mapId,name:live.name},sceneId,minutes,route,reason}},
    ];
}
export function travelExpiry(tx, minutes) {
    tx.assertActive();
    if (!tx.owners.some(owner => owner.id === 'amin.effects')) return null;
    check(Number.isSafeInteger(minutes) && minutes > 0 && minutes <= 52560000, '请输入有效的行程分钟数。');
    const from = tx.query('amin.scene', 'minutes');
    check(Number.isSafeInteger(from) && from >= 0, '请先在场景中设置剧情时钟。');
    const result = tx.query('amin.effects', 'expiring', { from, to: from + minutes });
    tx.assertActive();
    return result.map(({name,until}) => ({ name, after:until-from }));
}
export function showTravel(ui) {
    const {side,value,saved,options,travel:t,tx,setTx,title,note,row,el,select,field,bind,button,editable,mutate,draw,guard}=ui;
    const from=currentLocation(value);
    title(side,'行程规划');
    if (!from) {note(side,'请在已发现的地点标记当前位置。');return;}
    note(side,'起点 · '+from.path);
    const choices=destinations(value);
    if (!choices.length) {note(side,'同一张图需要至少两个已发现的地点。');return;}
    const reset=()=>{t.id='';t.minutes='';t.reason='';t.sceneId='';setTx(null);};
    const to=byId(choices,t.to);
    select(side,'目的地','destination',to?.id??'',[['','选择同图地点'],...choices.map(p=>[p.id,p.name])],v=>{reset();t.to=v;draw();});
    if (editable()) {
        bind(side,'移动方式','travel-mode',value.travel,'mode');
        const controls=row(side);
        const speed=bind(controls,'速度','speed',value.travel,'speed','text',Number);
        speed.inputMode='decimal';
        select(controls,'单位','unit',value.travel.unit,Object.keys(units).map(x=>[x,x]),v=>mutate(()=>{value.travel.unit=v;reset();}));
        button(side,'重新估时','recalculate',()=>{t.minutes='';draw();});
    } else note(side,value.travel.mode+' · '+value.travel.speed+' '+value.travel.unit);
    if (!to) return;
    const paths=routes(value,to.id);
    if (!paths.length) {note(side,'无可达路线，请检查方向、封路和未发现地点。');return;}
    const route=paths.find(r=>r.id===t.id) ?? (paths.length===1 ? paths[0] : null);
    if (paths.length>1) note(side,'请选择一条路线，优先显示距离已知的方案，最多 8 条。');
    for (const [i,r] of paths.entries()) {
        const minutes=estimate(r,speedKmh(value.travel));
        const dist=minutes===null?'距离未知':Number(r.km.toPrecision(9))+' km · '+minutes+' 分钟';
        button(side,r.names.join(' → ')+' · '+dist,'route-'+i,()=>{reset();t.id=r.id;draw();},'',r===route);
    }
    if (!route) return;
    ui.setRoute(route);
    const m=byId(value.maps,from.mapId);
    for (const id of route.edges) {
        const e=byId(m.edges,id);
        note(side,[e.name||'未命名道路',e.type,e.km===null?'未知距离':e.km+' km'].filter(Boolean).join(' · '));
    }
    if (!editable()) return;
    if (!options.batch) {note(side,'此处只估时。实际旅行需要场景与联合保存权限。');return;}
    const dirty=()=>JSON.stringify(saved)!==JSON.stringify(value);
    if (dirty()) {note(side,'请先保存地图和移动设置，再确认实际旅行。');return;}
    if (!tx) {
        button(side,'选择目的场景','trip-open',async()=>{
            check(!dirty(),'请先保存地图。');
            const verify=guard(), next=await options.batch.open({signal:options.signal});
            if (!next) return;
            verify();next.assertActive();
            check(next.owners.some(owner=>owner.id==='amin.scene'),'请先安装并启用场景与时间。');
            const scenes=next.query('amin.scene','sceneChoices',{id:to.id,mapId:to.mapId});
            setTx({next,scenes,to:to.id,route:route.id});draw();
        },'primary');
        return;
    }
    if (tx.to!==to.id || tx.route!==route.id) {setTx(null);draw();return;}
    select(side,'目的场景','scene',t.sceneId,[['','匹配已绑定场景，缺少时新建'],...tx.scenes.map(s=>[s.id,s.name])],v=>{t.sceneId=v;});
    const duration=estimate(route,speedKmh(value.travel));
    let expiry;
    const time=field(side,'行程分钟数','duration',t.minutes || duration,v=>{t.minutes=v;expiry?.replaceChildren();});
    time.inputMode='numeric';
    field(side,'手动改时原因','reason',t.reason,v=>{t.reason=v;});
    if (tx.next.owners.some(owner => owner.id==='amin.effects')) {
        button(side,'核对途中到期的效果','expiry',()=>{
            expiry.replaceChildren();
            check(!dirty() && ui.tx===tx,'请保存地图并重新规划。');
            const items=travelExpiry(tx.next,Number(time.value));
            note(expiry, items.length ? '出发后至抵达时到期 · 仅核对，不解除或扣费' : '途中没有生效中的限时效果到期。');
            for (const item of items) note(expiry,item.after+' 分钟后 · '+item.name);
        });
        expiry=el(side,'div','mp-col','','expiry-list');
        expiry.setAttribute('aria-live','polite');
    }
    note(side,'联合预览后才会保存位置、场景和时间。不会自动结算行动。');
    button(side,'预览旅行','trip',async()=>{
        check(!dirty() && ui.tx===tx,'请保存地图并重新规划。');tx.next.assertActive();
        const commands=travelCommands(value,route,to,t.sceneId,Number(time.value),t.reason);
        await tx.next.commit(commands,'旅行至 '+to.name+' · '+time.value+' 分钟');
    },'primary');
}

export function showLibrary(ui) {
    const {side,title,note,button,value,saved,options,field,el,replace,ask,guard,active,draw,run}=ui;
    const {preferences,notice}=options;
    const doc=side.ownerDocument, win=doc.defaultView;
    title(side,'整套地图');
    note(side,'文件包含全部图层、未发现的地点和当前位置。分享前请检查内容。');
    function download(data,name) {
        const link=doc.createElement('a');
        const url=win.URL.createObjectURL(new win.Blob([serialize(data)],{type:'application/json'}));
        link.href=url;link.download='AminOS-地图-'+name+'.json';side.append(link);
        try {link.click();} finally {link.remove();win.setTimeout(()=>win.URL.revokeObjectURL(url),30000);}
    }
    button(side,'导出已存地图','export-saved',()=>download(saved,'已存'));
    button(side,'导出当前草稿','export-draft',()=>download(value,'草稿'));
    function load(next) {
        validate(next);
        return ask('用这套地图替换草稿？','仅替换工作区，保存前可以撤回。',()=>replace(next),
            [summary(next),...next.maps.map(m=>m.name+' · '+m.nodes.length+' 个地点 · '+m.edges.length+' 条路')].join('\n'));
    }
    const file=el(side,'input','','','file');file.type='file';file.accept='.json,application/json';
    file.setAttribute('aria-label','导入二代地图 JSON');
    file.onchange=()=>run(async()=>{
        const selected=file.files?.[0];file.value='';
        if (!selected) return;
        const verify=guard();check(selected.size<=4200000,'地图文件过大。');
        const next=parse(await selected.text());verify();await load(next);
    });
    note(side,'选择二代地图 JSON 后先预览，不会直接覆盖存档。');
    title(side,'本聊天模板');
    if (!preferences) {note(side,'当前编辑器未提供模板存储。');return;}
    const stored=preferences.read(), prefs=stored.value??{};
    const name=field(side,'模板名','template-name',ui.template.name,v=>{ui.template.name=v;});
    button(side,'另存当前草稿为模板','template-save',async()=>{
        const verify=guard(), next=addTemplate(prefs,name.value,value);
        await preferences.write(next,stored.version);
        if (!active()) return;
        verify();ui.template.name='';draw();notice('模板已单独保存。');
    });
    for (const [i,item] of (Array.isArray(prefs.templates)?prefs.templates:[]).entries()) {
        const bar=ui.row(side);
        button(bar,'载入 '+item.name,'template-'+i,()=>load(item.value));
        button(bar,'移除','template-remove-'+i,async()=>{
            const verify=guard();
            if (!await options.confirm({title:'移除模板？',description:'删除模板“'+item.name+'”，当前地图保留。',dangerous:true,accept:'移除'})) return;
            verify();
            await preferences.write({...prefs,templates:prefs.templates.filter((_,j)=>j!==i)},stored.version);
            if (active()) {verify();draw();}
        },'danger-text');
    }
}

// References live only in this editor. A previous selection is never active
// input until the user has reviewed it again.
function referencePanel(ui) {
    const {side,ai,options,button,el,row,note,guard}=ui;
    const {references,signal,floor,confirm}=options;
    const box=el(side,'div','mp-col');
    let busy=false;
    function forget() {
        delete ai.reference;
        delete ai.retry;
    }
    function clear(ref) {
        if (ai.reference!==ref) return;
        forget();
        draw();
    }
    function assertCurrent(ref) {
        options.assertActive?.();
        floor?.assertActive?.();
        ref?.assertActive();
    }
    function checkRef(ref) {
        try { assertCurrent(ref); }
        catch (error) { if (ref) clear(ref);throw error; }
    }
    async function verifyRef(ref) {
        if (!ref) return;
        try { await ref.verify(); }
        catch (error) { clear(ref);throw error; }
    }
    async function choose(last) {
        if (busy) return;
        const active=guard();
        busy=true;box.inert=true;
        try {
            let next;
            if (last) {
                const checkLast=()=>{
                    active();checkRef(last);
                    check(last===ai.reference && ai.retry,'上次选材已变化，请重新选择。');
                };
                checkLast();await verifyRef(last);checkLast();
                const ok=await confirm({title:'重新选中上次制图参考？',
                    description:'只为下一次制图选中以下内容。制图要求、最近聊天和地图草稿保持不变。',
                    preview:last.items.map(item=>item.title+'\n'+item.text).join('\n\n'),accept:'重新选中',signal});
                if (!ok) return;
                checkLast();await verifyRef(last);checkLast();
                next=last;
            } else {
                assertCurrent();
                next=await references.pick({signal,floor});
                if (!next) return;
                active();checkRef(next);
            }
            ai.reference=next;
            delete ai.retry;
            draw();
        } finally { busy=false;box.inert=false; }
    }
    function draw() {
        box.replaceChildren();
        let ref=ai.reference;
        if (ref) {
            try { assertCurrent(ref); }
            catch { forget();ref=undefined;note(box,'参考已失效，请重新选择。'); }
        }
        if (references?.pick) button(box,ref&&!ai.retry?'重新选择已保存的应用资料':'选择已保存的应用资料','pick',()=>choose());
        if (!ref) return;
        if (ai.retry) button(box,'复核并重选上次参考','retry-reference',()=>choose(ref));
        else ref.items.forEach((item,i)=>{
            const line=row(box), details=el(line,'details','mp-flex');
            el(details,'summary','',item.title+' · '+item.text.length+' 字符');
            note(details,item.text);
            button(line,'移除这项','reference-remove-'+i,()=>{
                if (busy || ai.reference!==ref) return;
                const items=ref.items.filter((_,index)=>index!==i);
                if (!items.length) return clear(ref);
                ai.reference={...ref,items};
                draw();
            });
        });
        button(box,ai.retry?'忘记上次参考':'清除参考','clear-reference',()=>{if(!busy) clear(ref);});
    }
    draw();
    return { checkRef,verifyRef,
        begin() { check(!busy,'请先完成参考选择。');busy=true;box.inert=true; },
        consumed(ref) {
            if (ref) ai.retry=true;
            else forget();
        },
        finish() { busy=false;box.inert=false;draw(); },
    };
}

export function showGeneration(ui) {
    const {side,options,m,p,ai,value,title,note,field,button,toggle,select,guard,newId,replace,active}=ui;
    const {host,signal,floor,confirm}=options;
    title(side,'AI 制图');
    if (!visible(value,m)) {note(side,'请先发现父图入口。');return;}
    note(side,'按当前图的已发现地点、坐标和道路制图。只有手动确认才交给酒馆，生成结果先预览。');
    if (!host?.generate || host.canGenerate && !host.canGenerate()) {note(side,'当前没有可用的酒馆模型。');return;}
    select(side,'生成方式','ai-mode',ai.mode,[['expand','保留原图并扩建'],['replace','替换当前图'],['child','入口子图']],v=>{ai.mode=v;ui.draw();});
    if (ai.mode==='child') note(side,p?.found?'入口 · '+p.name:'请在图上点击已发现的入口。');
    for (const [k,label,choices] of [['scale','尺度',['室内','街区','城镇','区域','大陆']],['detail','详略',['精简','标准','细致']]]) {
        select(side,label,'ai-'+k,ai[k],choices.map(s=>[s,s]),v=>{ai[k]=v;});
    }
    toggle(side,'生成路名','ai-roads',ai.roads,v=>{ai.roads=v;});
    toggle(side,'估算道路距离','ai-distance',ai.distance,v=>{ai.distance=v;});
    field(side,'制图要求','request',ai.request,v=>{ai.request=v;},'area');
    const quantity=host.recent && select(side,'最近聊天','ai-chat',ai.count,Array.from({length:31},(_,n)=>[String(n),n?n+' 条':'不包含']),v=>{ai.count=v;});
    const originals=originalPanel(ui,quantity);
    const refs=referencePanel(ui);
    const generate=button(side,'核对材料并生成','generate',async()=>{
        const verify=guard(),gate=p?.id, ref=ai.retry?undefined:ai.reference;
        check(ai.mode!=='child'||p?.found,'请先在图上选择已发现的入口。');
        if (ai.mode==='replace') check(!value.maps.some(child=>child.parent===m.id && child.gate),'请先把原图地点上的子图改挂到整图或解绑。');
        const selected=originals?.capture();
        const items=[...(ref?.items??[]),...(selected?.items??[])];
        const build=()=>promptFor(m,ai,gate,items,Number(ai.count)?host.recent(Number(ai.count),floor?.index):selected?.chat);
        const {prompt,budget}=build();
        const control=new AbortController();
        function checkSource() {
            verify();
            try { refs.checkRef(ref);selected?.assertActive(); }
            catch (error) { if (!control.signal.aborted) originals?.consume();throw error; }
            check(!control.signal.aborted && (!ref || ref===ai.reference) && build().prompt===prompt,'参考或要求已变化，请重新生成。');
        }
        async function verifySource() {
            checkSource();await refs.verifyRef(ref);checkSource();
            if (selected?.items.length) {
                try { await selected.verify(checkSource); }
                catch (error) {
                    if (!control.signal.aborted) originals.consume();
                    throw error;
                }
                checkSource();
            }
        }
        const abort=()=>control.abort();
        refs.begin();originals?.begin();
        signal?.addEventListener('abort',abort,{once:true});
        generate.disabled=true;stop.hidden=false;ui.setPending(control);
        try {
            await verifySource();
            if (!await confirm({title:'本次制图材料',description:budget+'。共 '+prompt.length+' 字符。',preview:prompt,accept:'下一步'})) return;
            await verifySource();
            refs.consumed(ref);
            originals?.consume();
            const raw=await host.generate(prompt,{signal:control.signal,assertActive:checkSource,verify:verifySource});
            await verifySource();
            const next=generateDraft(value,m.id,gate,ai,raw,newId);
            const result=byId(next.value.maps,next.mapId);
            const preview=result.nodes.filter(n=>!byId(m.nodes,n.id)).map(n=>n.name+'（'+n.x+', '+n.y+'） '+n.description);
            for (const e of result.edges.filter(e=>!byId(m.edges,e.id))) preview.push(byId(result.nodes,e.from).name+(e.oneWay?' → ':' ↔ ')+byId(result.nodes,e.to).name+' '+e.name+' '+(e.km===null?'未知':e.km+' km'));
            if (!await confirm({title:'采用“'+result.name+'”草稿？',description:ai.mode==='replace'?'将清除本图所有原地点、路网、地块、区域和本图内的定位。可撤回。':'只更新当前草稿，可以撤回。',preview:preview.join('\n'),accept:'采用草稿',dangerous:ai.mode==='replace'})) return;
            await verifySource();replace(next.value,next.mapId);
        } catch (error) {
            if (active() && !control.signal.aborted && error?.code!=='DECLINED') throw error;
        } finally {
            signal?.removeEventListener('abort',abort);
            if (!control.signal.aborted) ui.setPending(null);
            if (active() && !control.signal.aborted) {generate.disabled=false;stop.hidden=true;refs.finish();originals?.finish();}
        }
    },'primary');
    const stop=button(side,'停止生成','stop',()=>{ui.stop();generate.disabled=false;stop.hidden=true;refs.finish();originals?.finish();});
    stop.hidden=true;
}
