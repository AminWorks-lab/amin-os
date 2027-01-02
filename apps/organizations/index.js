import { controls } from './controls.js';
import {
    kinds, types, relations, blank, metric, validate, rank, incoming, remove,
    stale, basis, describeEntry, applyTarget, targetId,
} from './model.js';
import { tasks, generate } from './analysis.js';
import { generation } from './generation.js';

const filters=new WeakMap();
// Separate instances share the controls API, never the selected material.
function pickerControls(ui,bulk) {
    const key=id=>{
        if(!id)return id;
        const material=id.startsWith('bulk-');
        if(bulk)return material?id:'bulk-'+id;
        return material?'single-'+id.slice(5):id;
    };
    return {...ui,el:(parent,tag,text,css,id)=>ui.el(parent,tag,text,css,key(id)),
        input:(parent,id,...rest)=>ui.input(parent,key(id),...rest),
        button:(parent,id,...rest)=>ui.button(parent,key(id),...rest)};
}

const dictionary = list => Object.fromEntries(list.map((e,i)=>[e.id,(i+1)+' · '+(e.name||'未命名')+'（'+kinds[e.kind]+'）']));

export function mountEditor(root,options) {
    if(options.signal?.aborted)return ()=>{};
    const { value, readOnly, newId, preferences, signal, host, notice }=options;
    const jump=options.focusId;
    if(jump) options.assertActive?.();
    const hit=jump && (options.saved??value).entries.some(e=>e.id===jump) && value.entries.find(e=>e.id===jump);
    const ui=controls(root,options,renderPage);
    const { page,el,section,row,note,body,button,input,ask,writePrefs,prefs,draw,changed,stop,fresh }=ui;
    let nav;
    let chosen=jump?hit?.id:value.entries[0]?.id, comparison='', relation='member', other='', selection=null;
    let locating=!!jump, focusBox;
    let mode='update', instruction='', pending=null, privateText='', privateBasis='';
    let assessmentSource=null;
    const books=options.sourcePicker?.(pickerControls(ui,false),()=>{pending=null;});
    const material=books?.materials?.(options,()=>{pending=null;});
    const bulkBooks=options.sourcePicker?.(pickerControls(ui,true),()=>bulk.invalidate());
    const bulk=generation(options,ui,bulkBooks,id=>{select(id);changed();nav?.select('view');});
    const notes=new Map();
    let query='', category='';
    const prior=filters.get(root);
    if(!readOnly&&!jump&&prior?.signal===signal&&signal&&prior.key===options.draftScope?.key){
        query=prior.query;category=prior.category;
        if(value.entries.some(e=>e.id===prior.chosen))chosen=prior.chosen;
    }
    const locked=(e,key)=>prefs().locked?.includes(targetId(e,key));
    function select(id) {
        if(id===chosen)return;
        if(chosen&&value.entries.some(e=>e.id===chosen))
            notes.set(chosen,{instruction,mode,privateText,privateBasis,assessmentSource,selection});
        bulk.reset();
        books?.reset();material?.reset();assessmentSource=null;
        locating=false;
        chosen=id;relation='member';other='';selection=null;instruction='';pending=null;
        privateText='';privateBasis='';mode='update';
        if(notes.has(id))({instruction,mode,privateText,privateBasis,assessmentSource,selection}=notes.get(id));
    }
    function update(redraw=true) {
        pending=null;
        changed(redraw);
        if(!redraw) {
            const current=value.entries.find(v=>v.id===chosen);
            const badge=page.querySelector?.('[data-testid="organizations-assessment-status"]');
            if(badge&&current?.assessment)badge.textContent=stale(value,current)?'依据已变动 · 待复核':'依据一致';
        }
    }
    function setEntry(e,key,v) {
        const next=structuredClone(value);
        next.entries.find(x=>x.id===e.id)[key]=v;
        try { validate(next); } catch(err) { draw();throw err; }
        e[key]=v;update();
    }
    function toggle(to,e,key,label='') {
        if(!preferences||readOnly)return;
        const id=targetId(e,key);
        button(to,'lock-'+key,(locked(e,key)?'解除锁定':'锁定')+label,async()=>{
            await writePrefs(d=>{
                const keys=new Set(d.locked??[]);
                if(keys.has(id))keys.delete(id);else keys.add(id);
                d.locked=[...keys];
            });
        });
    }
    function basic(to,settings,e,k,label,multi=false) {
        const box=input(to,k,label,e[k],s=>{
            if(locked(e,k))throw Error('此项已锁定。');
            if(k==='source')selection=null;
            e[k]=s;update(false);
        },multi);
        if(locked(e,k))box.disabled=true;
        toggle(settings,e,k,label);
    }
    function visit(id){
        select(id);draw();nav?.select('view');
    }
    function connections(e,parent) {
        const group=section(parent), available=value.entries.filter(x=>x.id!==e.id);
        el(group,'h3','从属与往来');
        const parents=available.filter(x=>(x.kind==='region')===(e.kind==='region'));
        input(group,'parent','上级',e.parent,v=>setEntry(e,'parent',v),{'':'无上级',...dictionary(parents)});
        if(e.parent)button(group,'go-parent','查看上级',()=>visit(e.parent),'',true);
        const all=dictionary(value.entries);
        for(const [i,l] of e.links.entries()) {
            const line=row(group);
            el(line,'p',relations[l.type]+' · '+all[l.to]);
            button(line,'go-'+i,'查看关联对象',()=>visit(l.to),'',true);
            button(line,'unlink-'+i,'解除',()=>{e.links.splice(i,1);update();});
        }
        for(const [i,r] of incoming(value,e.id).entries())
            button(group,'from-'+i,'查看 '+r.title,()=>visit(r.from),'',true);
        if(readOnly||e.kind==='region')return;
        input(group,'relation','新增关系',relation,v=>{other='';relation=v;draw();},relations);
        const choices=available.filter(x=>x.kind===(relation==='member'?'alliance':'region'));
        if(!choices.length){ note(group,relation==='member'?'请先创建其他联盟。':'请先创建地区。');return; }
        if(!choices.some(x=>x.id===other))other=choices[0].id;
        input(group,'other','关联对象',other,v=>{other=v;},dictionary(choices));
        button(group,'link','建立关联',()=>setEntry(e,'links',[...e.links,{type:relation,to:other}]));
    }
    function metrics(e,parent) {
        const group=section(parent);
        el(group,'h3','分项指标');
        note(group,'数值精确排行。范围按 10~20 填写，未知值保持空白。');
        for(const m of e.metrics) {
            const key='metric:'+m.id;
            const part=section(group,'stack');
            function bind(k,label,choices=false) {
                const box=input(part,k+'-'+m.id,label,m[k],s=>{
                    if(locked(e,key))throw Error('该指标已锁定。');
                    if(k==='type'&&s==='unknown'&&m.value) { draw();throw Error('请先清空值再标为未知。'); }
                    m[k]=s; update(k==='type');
                },choices);
                if(locked(e,key))box.disabled=true;
            }
            bind('name','指标');bind('unit','单位');bind('type','形式',types);
            if(m.type!=='unknown')bind('value','数值或说明',m.type==='text');
            const actions=row(part);
            toggle(actions,e,key);
            if(!locked(e,key))button(actions,'remove-'+m.id,'移除指标',async()=>{
                if(await ask('移除指标',m.name+' '+m.value+' '+m.unit,'移除',true)&&!locked(e,key)){
                    e.metrics.splice(e.metrics.indexOf(m),1);update();
                }
            });
        }
        button(group,'metric','添加指标',()=>{
            if(e.metrics.length>=80)throw Error('每个对象最多 80 个指标。');
            e.metrics.push({...metric(newId()),name:'新指标 '+(e.metrics.length+1)});update();
        });
    }
    function ranking(parent) {
        const choices=new Map();
        for(const m of value.entries.flatMap(e=>e.metrics)) {
            const name=m.name.trim(),unit=m.unit.trim();
            if(name)choices.set(JSON.stringify([name,unit]),name+' · '+(unit||'无单位'));
        }
        if(!choices.size)return;
        const box=section(parent);
        el(box,'h3','同单位排行');
        if(!choices.has(comparison))comparison=choices.keys().next().value;
        input(box,'ranking','指标与单位',comparison,v=>{comparison=v;draw();},Object.fromEntries(choices),true);
        try {
            const [name,unit]=JSON.parse(comparison), result=rank(value,name,unit);
            for(const [i,r] of result.rows.entries())
                button(box,'rank-'+i,r.place+'　'+r.name+'　'+r.value+' '+unit,()=>visit(r.id),'',true);
            for(const r of result.excluded)note(box,r.name+' · '+r.reason);
        } catch { note(box,'请先核对数值格式。'); }
        button(box,'rerank','按最新输入刷新',draw,'',true);
    }

    function evaluation(e,parent) {
        const box=section(parent);
        el(box,'h3','私人评估');
        note(box,'不提供给正文、引用或联动。编辑公开资料后需重新核对。');
        if(e.assessment) {
            el(box,'span',stale(value,e)?'依据已变动 · 待复核':'依据一致','badge','assessment-status');
            body(box,e.assessment.text);
            button(box,'clear-assessment','清除评估',async()=>{
                if(await ask('清除私人评估',e.assessment.text,'清除',true)){e.assessment=null;update();}
            });
        }
        if(readOnly)return;
        input(box,'private','新的评估',privateText,v=>{privateText=v;privateBasis=basis(value,e);if(!v)assessmentSource=null;},true);
        button(box,'assess','核对并采用评估',async()=>{
            if(!privateText.trim()||privateText.length>8000)throw Error('请填写 1 至 8000 字评估。');
            if(privateBasis!==basis(value,e))throw Error('来源或资料已改变，请重新核对后编辑评估。');
            if(await ask('保存独立评估',describeEntry(value,e)+'\n依据 '+e.source+'\n\n'+privateText,'采用')) {
                const check=fresh();
                await assessmentSource?.verify?.(check);assessmentSource?.assertActive?.();check();
                assessmentSource=null;
                e.assessment={text:privateText,basis:privateBasis};privateText='';update();
            }
        });
    }
    function assistance(e,parent) {
        if(readOnly)return;
        const box=section(parent);
        el(box,'h3','资料依据与建议');
        if(options.references?.pick)button(box,'pick','选取本地资料',async()=>{
            const check=fresh(), picked=await options.references.pick({floor:options.floor,signal});
            if(!picked)return;
            await picked.verify?.(); picked.assertActive?.();check();
            const source=picked.items.map(m=>'《'+m.title+'》'+m.text).join('\n');
            if(source.length>4000)throw Error('所选摘录超过 4000 字，请减少范围。未替换原依据。');
            if(!await ask('替换本条资料依据',source,'采用摘录',!!e.source))return;
            await picked.verify?.();picked.assertActive?.();check();
            if(locked(e,'source'))throw Error('资料依据已锁定。');
            selection=picked;e.source=source;update();
        });
        if(!host?.generate||host.canGenerate?.()===false){note(box,'未启用模型，可手填依据与评估。');return;}
        if(books)note(box,'以下取材仅用于当前对象的建议或评估，与批量补齐的选择分开。');
        material?.render(box);
        books?.render(box);
        input(box,'mode','任务',mode,s=>{mode=s;pending=null;draw();},tasks);
        input(box,'instruction','补充要求',instruction,s=>{instruction=s;pending=null;},true);
        note(box,'模型只建议修改已有内容。未知数值请先手动选择形式。');
        button(box,'generate','生成建议',async()=>{
            const guard=fresh(), prefVersion=preferences?.read()?.version;
            const check=()=>{
                guard();
                if(prefVersion!==preferences?.read()?.version)throw Error('锁定策略发生变化，旧建议已作废。');
            };
            const extras=material?.capture(selection);
            const sources=books?.capture(extras??selection)??extras??selection;
            const result=await generate({mode,instruction,entry:e,value,prefs:prefs(),selection:sources,
                extras:extras?.items,host,signal,check});
            check();
            if(result.assessment) {
                privateText=result.assessment;privateBasis=basis(value,e);pending=null;assessmentSource=sources;
            } else pending={rows:result.rows,before:JSON.stringify(value),prefVersion,sources};
            draw();notice?.(mode==='assess'?'已填入评估草稿，请核对。':'请核对每项建议。');
        });
        if(!pending)return;
        if(!pending.rows.length)note(box,'没有待采用的建议。');
        for(const r of pending.rows) {
            const group=section(box,'stack');
            body(group,r.title+'\n'+r.before+' → '+r.after+'\n依据 '+r.reason);
            button(group,'take-'+r.id,'采用此项',async()=>{
                const check=fresh();
                const sources=pending?.sources;
                await sources?.verify?.(check);sources?.assertActive?.();check();
                if(!pending||pending.before!==JSON.stringify(value)||pending.prefVersion!==preferences?.read()?.version)
                    throw Error('资料或偏好已变化，请重新生成。');
                value.entries=applyTarget(value,r,prefs()).entries;
                pending.rows=pending.rows.filter(v=>v.id!==r.id);
                pending.before=JSON.stringify(value);
                changed();
            });
        }
    }
    function catalog(page){
        const box=el(page,'details','','stack');
        box.open=!!(query||category);
        el(box,'summary','查找势力 · '+value.entries.length);
        input(box,'filter-kind','分类',category,v=>{category=v;list();},{'':'全部类型',...kinds},true);
        input(box,'filter-name','查找名称、局势、指标或所属组织',query,v=>{query=v;list();},null,true);
        const results=section(box,'stack');
        function list(){
            results.replaceChildren();
            const names=new Map(value.entries.map(e=>[e.id,e.name]));
            const term=query.trim().toLowerCase();
            let count=0;
            for(const [i,e] of value.entries.entries()){
                if(category&&category!==e.kind)continue;
                const related=[names.get(e.parent),...e.links.map(l=>names.get(l.to))].filter(Boolean);
                const text=[e.name,kinds[e.kind],e.situation,...related,...e.metrics.map(m=>m.name+' '+m.value+' '+m.unit)].join(' ');
                if(!text.toLowerCase().includes(term))continue;
                count++;
                button(results,'found-'+i,(i+1)+' · '+e.name+' · '+kinds[e.kind]+(related.length?' · '+related.join('、'):''),
                    ()=>{select(e.id);draw();},'',true);
            }
            if(!count)note(results,'没有匹配的对象。');
        }
        list();
    }
    function renderPage() {
        const e=value.entries.find(x=>x.id===chosen);
        if(locating&&!e) el(page,'p','当前候选中找不到这条势力资料，请重新选择。','notice','missing-focus');
        if(value.entries.length) {
            const choices=dictionary(value.entries);
            if(!e) choices['']='请选择对象';
            input(page,'select','当前对象',e?.id??'',id=>{select(id);draw();},choices,true);
        }
        const view=section(page,'stack'), links=section(page,'stack'), stats=section(page,'stack');
        const advice=section(page,'stack'), batch=section(page,'stack');
        function tabs(){
            const tabs=[{key:'view',label:'资料',panel:view},{key:'links',label:'从属',panel:links},
                {key:'metrics',label:'指标',panel:stats},{key:'advice',label:'评估',panel:advice},
                {key:'bulk',label:'补齐',panel:batch}];
            for(const tab of tabs)if(!tab.panel.children.length)tab.panel.hidden=true;
            nav=options.pages?.(page,{prefix:'organizations',label:'势力',initial:'view',tabs:tabs.filter(t=>!t.panel.hidden)});
        }
        if(value.entries.length)catalog(view);
        const add=readOnly?null:row(view);
        for(const [kind,label] of Object.entries(kinds)) button(add,'new-'+kind,'新建'+label,()=>{
            if(value.entries.length>=300)throw Error('最多 300 条记录。');
            const item={...blank(newId()),kind,name:'新'+label+' '+(value.entries.length+1)};
            value.entries.push(item);select(item.id);changed();
        });
        bulk.render(batch);
        if(!e){
            if(!value.entries.length)note(view,readOnly?'当前没有势力资料。':'先建立组织、联盟或地区。');
            tabs();return;
        }
        const box=section(view);
        if(locating)focusBox=el(box,'span','已定位 · '+e.name,'badge','focus');
        const settings=readOnly?null:el(view,'details');
        if(settings)el(settings,'summary','锁定与管理');
        const locks=settings&&row(settings);
        const identity=section(box,'pair');
        basic(identity,locks,e,'name','名称');basic(identity,locks,e,'date','资料时间');
        basic(box,locks,e,'situation','局势',true);basic(box,locks,e,'source','资料依据或摘录',true);
        if(preferences&&!readOnly) {
            const on=prefs().remind?.includes(e.id);
            button(settings,'remind',on?'停止正文提醒':'启用正文提醒',async()=>{
                if(!on&&!await ask('正文提供公开资料',describeEntry(value,e),'启用',false,'本聊天各候选共用偏好。只提供已保存的公开资料，另需正文授权。')) return;
                await writePrefs(d=>{d.remind=(d.remind??[]).filter(id=>id!==e.id);if(!on)d.remind.push(e.id);});
            });
        }
        connections(e,links);metrics(e,stats);ranking(stats);evaluation(e,advice);assistance(e,advice);
        button(settings,'delete','删除当前对象',async()=>{
            const keys=['name','source','date','situation',...e.metrics.map(m=>'metric:'+m.id)];
            if(keys.some(key=>locked(e,key)))throw Error('请先解除本条的所有锁定。');
            if(await ask('删除对象及其关联',describeEntry(value,e),'删除',true,'将解除上级、联盟、控制和经营关联，保留其他对象。')) {
                if(keys.some(key=>locked(e,key)))throw Error('锁定已改变，请重新核对。');
                value.entries=remove(value,e.id).entries;
                select(value.entries[0]?.id);changed();
            }
        },'danger-text');
        tabs();
    }
    draw();
    if(jump)nav?.select('view');
    focusBox?.scrollIntoView?.({block:'center'});
    return ()=>{
        if(!readOnly&&signal&&!signal.aborted)
            filters.set(root,{signal,key:options.draftScope?.key,chosen,query,category});
        else filters.delete(root);
        stop();
    };
}
