export const kinds={task:'任务',clue:'线索',fact:'事实',memory:'人物记忆',hook:'伏笔',chronicle:'编年史',prior:'前作背景'};
export const statuses={open:'进行中',done:'已完成',failed:'失败'};
export const knowledge={known:'知情',rumor:'传闻',forgotten:'已遗忘'};
export const linkKinds=Object.freeze({person:'人物',place:'地点',item:'物品'});
const need=(ok,msg)=>{if(!ok) throw Error(msg);};
const integer=(x,min,max)=>Number.isSafeInteger(x) && x>=min && x<=max;
const text=(s,n=12000)=>typeof s==='string' && s.length<=n;
const label=(s,n=160)=>text(s,n) && !!s.trim() && !/[\n\r]/u.test(s);
const shape=(v,keys)=>need(v && typeof v==='object' && !Array.isArray(v) &&
    keys.length===Object.keys(v).length && keys.every(k=>Object.hasOwn(v,k)),'档案字段不完整或含不支持的字段。');
export function empty(){return {records:[],every:10,start:1,ignored:[]};}
export function validateLinks(links) {
    need(Array.isArray(links) && links.length<=96,'档案关联列表无效。');
    const ids=new Map();
    for(const link of links) {
        shape(link,['kind','id','label']);
        const valid=(s,max)=>label(s,max) && !/[\p{Cc}\u2028\u2029]/u.test(s);
        need(typeof link.kind==='string' && Object.hasOwn(linkKinds,link.kind) &&
            valid(link.id,160) && valid(link.label,320),'关联资料类型、编号或名称无效。');
        if(!ids.has(link.kind))ids.set(link.kind,new Set());
        const group=ids.get(link.kind);
        need(!group.has(link.id),'同一资料不能重复关联。');
        group.add(link.id);
        need(group.size<=32,'人物、地点和物品各最多关联 32 项。');
    }
}
export function journalLinks(value,recordId) {
    return value.records.filter(r=>!r.draft && (recordId===undefined || r.id===recordId)).flatMap(r=>r.links??[]);
}
function linkSummary(r) {
    return (r.links??[]).map(link=>linkKinds[link.kind]+' · '+link.label).join('、');
}
export function record(id,kind,title) {
    need(Object.hasOwn(kinds,kind),'未知档案类型。');
    const extra={
        task:{progress:0,status:'open',deadline:'',reward:'',receipt:''},
        clue:{origin:'',confidence:100,taskId:''},
        fact:{verified:false},
        memory:{person:'',factId:'',knowledge:'known',learnedFrom:'',learnedAt:'',confidence:100},
        hook:{at:0,resolved:false},
        chronicle:{draft:false},
        prior:{work:''}
    };
    return {id,kind,title:title??('新'+kinds[kind]),body:'',time:'',source:[],share:false,tool:false,analysis:false,...extra[kind]};
}
function sourceCheck(list){
    need(Array.isArray(list) && list.length<=20,'来源上限为 20 条。');
    let last=0;
    for(const r of list) {
        shape(r,['floor','candidate','revision']);
        need(integer(r.floor,last+1,10000000) && label(r.candidate,300) && label(r.revision,512),'档案来源楼层或候选无效。');
        last=r.floor;
    }
}
export function validate(v) {
    shape(v,['records','every','start','ignored']);
    need(integer(v.every,1,20) && integer(v.start,1,10000000),'整理间隔为 1 至 20 楼，起始楼层至少为 1。');
    need(Array.isArray(v.records) && v.records.length<=2000 && Array.isArray(v.ignored) && v.ignored.length<=1000,'档案或忽略记录数量超限。');
    for(const a of v.ignored){sourceCheck(a);need(a.length,'忽略范围不可为空。');}
    const all=new Map();
    for(const r of v.records) {
        // Early v2 records only have share. Reading a save must not grant additional uses.
        const complete={tool:false,analysis:false,...r};
        const keys=Object.keys(record(r?.id,r?.kind));
        if(Object.hasOwn(complete,'links')){
            need(!r.draft,'请先审核编年史，再关联资料。');
            validateLinks(r.links);
            keys.push('links');
        }
        shape(complete,keys);
        need(typeof complete.tool==='boolean' && typeof complete.analysis==='boolean' &&
            !(r.draft && (complete.tool || complete.analysis)),'请检查工具和分析取材范围。');
        need(label(r.id) && !all.has(r.id),'档案标识无效或重复。');
        all.set(r.id,r);
        need(label(r.title) && text(r.body) && text(r.time,160) && typeof r.share==='boolean','请检查标题、时间与正文。');
        sourceCheck(r.source);
        switch(r.kind){
            case 'task':
                need(integer(r.progress,0,100) && Object.hasOwn(statuses,r.status) && text(r.deadline,160) && text(r.reward,2000) &&
                    text(r.receipt,512) && (!r.receipt || (r.status==='done' && label(r.receipt,512))),'任务进度应在 0–100，已领奖任务不能改为未完成。');break;
            case 'clue':need(text(r.origin,1000) && integer(r.confidence,0,100),'请检查线索来源和可信程度。');break;
            case 'fact':need(typeof r.verified==='boolean','请检查事实状态。');break;
            case 'memory':
                need(label(r.person) && Object.hasOwn(knowledge,r.knowledge) && text(r.learnedFrom,500) && text(r.learnedAt,160) &&
                    integer(r.confidence,0,100),'请填写知情人并核对认知状态、来源和可信程度。');break;
            case 'hook':need(integer(r.at,0,10000000) && typeof r.resolved==='boolean','请检查伏笔提醒楼层。');break;
            case 'chronicle':need(typeof r.draft==='boolean' && !(r.draft && r.share),'草稿不能用于正文。');break;
            case 'prior':need(label(r.work) && !r.source.length,'前作须注明作品来源，不能绑定本聊天楼层。');break;
        }
    }
    for(const r of v.records){
        if(r.kind==='memory')need(r.factId===''||all.get(r.factId)?.kind==='fact','人物记忆所关联的事实不存在。');
        if(r.kind==='clue')need(r.taskId===''||all.get(r.taskId)?.kind==='task','线索所关联的任务不存在。');
    }
    return true;
}
export function tasks(v) {
    validate(v);
    return v.records.filter(r=>r.kind==='task').map(({id,title,progress,status,reward,receipt})=>({id,title,progress,status,reward,rewardClaimed:!!receipt}));
}
export function settleTask(v,{id,progress,status,claim=false,receipt}) {
    validate(v);
    const next=structuredClone(v), task=next.records.find(r=>r.id===id && r.kind==='task');
    need(task && !task.receipt,'任务不存在或已领取奖励。');
    need(typeof claim==='boolean','领取选项无效。');
    if(progress!==undefined)task.progress=progress;
    if(status!==undefined)task.status=status;
    if(claim){
        need(task.status==='done' && label(receipt,512) && !v.records.some(r=>r.receipt===receipt),'请先完成任务并提供未使用的领取凭据。');
        task.receipt=receipt;
    }
    validate(next);
    return next;
}
export function sourceOf(rows) {
    const refs=rows.map(({floor,candidate,revision})=>({floor,candidate:String(candidate??''),revision:String(revision??'')}));
    sourceCheck(refs);
    return refs;
}
export function sameSource(a,b) {
    return a.length===b.length && a.every((s,i)=>s.floor===b[i].floor && s.candidate===b[i].candidate && s.revision===b[i].revision);
}
export function stillCurrent(source,rows) {
    const selected=new Map(rows.map(r=>[r.floor,r]));
    return source.every(s=>selected.has(s.floor) && sameSource([s],sourceOf([selected.get(s.floor)])));
}
export function nextRange(v,rows,{start:origin,every}=v) {
    const last=rows.at(-1)?.floor || 0;
    const done=new Set([...v.ignored,...v.records.filter(r=>r.kind==='chronicle').map(r=>r.source)]
        .map(s=>JSON.stringify(s.map(x=>[x.floor,x.candidate,x.revision]))));
    const intervals=new Map();
    for(const row of rows) {
        if(row.floor<origin)continue;
        const start=origin+Math.floor((row.floor-origin)/every)*every;
        if(start+every-1>last)continue;
        if(!intervals.has(start))intervals.set(start,[]);
        intervals.get(start).push(row);
    }
    for(const entries of intervals.values()){
        const src=sourceOf(entries);
        if(!done.has(JSON.stringify(src.map(x=>[x.floor,x.candidate,x.revision]))))return entries;
    }
    return [];
}
const active=r=>!r.draft && !r.resolved && r.knowledge!=='forgotten';
function reference(r) {
    const info={
        task:[statuses[r.status],r.progress+'%',r.deadline && '期限 '+r.deadline,r.reward && '奖励说明 '+r.reward],
        clue:[r.origin,'可信度 '+r.confidence+'%'],
        fact:[r.verified?'已确认':'未证实'],
        memory:[r.person,knowledge[r.knowledge],r.learnedFrom && '来自 '+r.learnedFrom,r.learnedAt,'可信度 '+r.confidence+'%'],
        hook:[],chronicle:[],prior:['仅作前作背景',r.work],
    };
    return {id:r.id,title:kinds[r.kind]+' · '+r.title,text:[r.time,...info[r.kind],r.body].filter(Boolean).join(' · ') || r.title};
}
export function references(v,prefs,purpose='tool') {
    if(purpose!=='tool' && purpose!=='analysis')return [];
    return v.records.filter(r=>active(r) && r[purpose]===true).map(reference);
}
export function personOverview(v,personId,prefs) {
    const people=new Map(v.records.filter(r=>r.kind==='memory').map(r=>[r.id,r.person]));
    return references(v,prefs,'tool').filter(row=>people.has(row.id)).map(({id,title,text})=>({
        ref:id,kind:'memory',title:people.get(id)+' · '+title,text,subject:people.get(id)
    }));
}
// Hook thresholds are one-based chat floors, independent of elapsed scene time.
export function hookDue(r,floor) {
    return r.kind==='hook' && !r.resolved && Number.isSafeInteger(floor) && r.at>0 && r.at<=floor;
}
export function reminders(v,prefs,nowMinutes,floor) {
    return v.records.filter(r=>active(r) && r.share && (r.kind!=='hook' || hookDue(r,floor))).map(reference);
}
export function summary(v) {return v.records.length+' 条档案 · '+v.records.filter(r=>r.kind==='task' && r.status==='open').length+' 项进行中';}
function uses(r) {
    return [r?.share&&'正文',r?.tool&&'工具',r?.analysis&&'分析'].filter(Boolean).join('、')||'关闭';
}
export function restoreNote(before,after) {
    const old=new Map(before.records.map(r=>[r.id,r]));
    const notes=[];
    for(const r of after.records) {
        const previous=old.get(r.id);
        if(!previous && !r.tool)notes.push('新增 · '+reference(r).title+' · 取材 '+uses(r));
        else if(previous && uses(previous)!==uses(r))notes.push('取材变化 · '+
            reference(r).title+' · '+uses(previous)+' → '+uses(r));
        if(JSON.stringify(previous?.links??[])!==JSON.stringify(r.links??[]))
            notes.push('关联变化 · '+reference(r).title+' · '+(previous?.links?.length??0)+' → '+(r.links?.length??0)+' 项');
    }
    if(notes.length>6)return [...notes.slice(0,6),'另有 '+(notes.length-6)+' 项，展开查看详情。'].join('\n');
    return notes.join('\n');
}
export function describe(v) {return [summary(v),...v.records.map(r=>[reference(r).title,r.draft?'待审核':'取材 '+uses(r),reference(r).text,linkSummary(r)].filter(Boolean).join(' · '))].join('\n');}
export function mapText(v,map) {
    const next=structuredClone(v);
    for(const r of next.records) for(const k of ['title','body','time','work','person','origin','learnedAt','learnedFrom','reward','deadline'])
        if(Object.hasOwn(r,k))r[k]=map(r[k]);
    for(const link of journalLinks(next))link.label=map(link.label);
    return next;
}
export function targets(v,prefs){
    validate(v);
    const locked=new Set(prefs?.locked??[]);
    const fieldsForEdit=v.records.filter(r=>active(r) && r.analysis===true && !locked.has(r.id) && !r.receipt && r.kind!=='prior').flatMap(r=>{
        const fields=[{id:r.id+':body',title:kinds[r.kind]+' · '+r.title,value:r.body,kind:'text'}];
        if(r.kind==='task')fields.push({id:r.id+':progress',title:r.title+' · 进度',value:String(r.progress),kind:'number',hint:'0–100 的整数，不自动发奖。'});
        return fields;
    });
    const additions=['clue','task'].map(kind=>({
        id:'add-'+kind,title:'新增'+kinds[kind],kind:'text',value:'',manualOnly:true,
        hint:'仅根据本楼明确出现的新'+kinds[kind]+'填写 entry，形如 {"field":"F1","entry":{"title":"单行标题","body":"内容"}}。使用实际字段号，已有内容不要重复。需要手动确认。'
    }));
    return fieldsForEdit.concat(additions.filter(t=>!locked.has(t.id) && v.records.length<2000));
}
export function appendJournal(v,arg){
    validate(v);
    shape(arg,['id','kind','title','body','source']);
    const {id,kind,title,body,source}=arg;
    need(['clue','task'].includes(kind) && label(title) && text(body) && body.trim(),'仅支持有标题和正文的线索或任务。');
    need(Array.isArray(source)&&source.length===1,'新增档案需提供当前一楼的依据。');
    const refs=sourceOf(source);
    need(!v.records.some(r=>r.kind===kind && r.title.trim()===title.trim() &&
        (r.body.trim()===body.trim()||sameSource(r.source,refs))),'这条档案已经记录，请勿重复添加。');
    const next=structuredClone(v);
    next.records.unshift({...record(id,kind,title.trim()),body:body.trim(),source:refs});
    validate(next);
    return next;
}
export function applyTarget(v,edit,prefs){
    const field=targets(v,prefs).find(t=>!t.manualOnly && t.id===edit?.id);
    need(field && edit.before===field.value && text(edit.after),'档案已修改、锁定或建议格式无效。');
    const next=structuredClone(v), i=field.id.lastIndexOf(':'), r=next.records.find(x=>x.id===field.id.slice(0,i));
    if(field.kind==='number'){
        need(/^\d{1,3}$/u.test(edit.after),'进度应为 0–100 的整数。');
        r.progress=Number(edit.after);
    } else r.body=edit.after;
    validate(next);
    return next;
}
export function exportFile(v) {
    validate(v);
    // Export portable notes only. Never import another candidate's claim or source proof.
    const records=structuredClone(v.records.filter(r=>!r.draft));
    for(const r of records){r.source=[];delete r.links;r.share=false;r.tool=false;r.analysis=false;if(r.kind==='task')r.receipt='';}
    return JSON.stringify({format:'amin.journal.v2',records},null,2);
}
export function readExcerpt(raw) {
    need(text(raw,2000000),'档案文件过大。');
    let file;
    try{file=JSON.parse(raw);}catch{throw Error('无法解析 JSON。');}
    shape(file,['format','records']);
    need(file.format==='amin.journal.v2','只接受二代剧情档案。');
    const imported={...empty(),records:file.records};
    validate(imported);
    for(const r of imported.records)
        need(!r.draft && !r.source.length && !r.share && !r.tool && !r.analysis && !r.receipt && !r.links,
            '导入文件不能携带草稿、授权、来源楼层、资料关联或领取记录。');
    return imported.records;
}
export function importFile(v,raw,newId) {
    const records=readExcerpt(raw);
    const ids=new Map(records.map(r=>[r.id,newId()]));
    const next=structuredClone(v);
    for(const r of records){
        r.id=ids.get(r.id);
        if(r.taskId)r.taskId=ids.get(r.taskId);
        if(r.factId)r.factId=ids.get(r.factId);
        next.records.push(r);
    }
    validate(next);
    return next;
}

export function generationSpec(){
    return {
        description:'仅按选定剧情新增一条档案。kind 取 task（明确任务）、clue（线索）、fact（事实）、hook（伏笔）或 chronicle（已发生事件的编年史待审稿）。title 为 160 字内的非空单行标题，body 为 12000 字内的非空正文，time 为 160 字内的剧情时间，未知写空字符串。区分同卡多人和消息署名，传闻、计划与猜测不得当成既成事实。不返回来源、奖励、进度、权限或确认状态。',
        example:{kind:'chronicle',title:'示例标题',body:'示例事件正文',time:''}
    };
}
export function applyGeneration(value,data,{id,source,mode='add',targetId}={}){
    validate(value);
    need(['add','fill','update'].includes(mode),'不支持此档案生成方式。');
    need(data && typeof data==='object' && !Array.isArray(data) &&
        Object.entries(data).every(([k,s])=>Object.hasOwn(generationSpec().example,k)&&text(s)) &&
        ['task','clue','fact','hook','chronicle'].includes(data.kind),'只允许生成任务、线索、事实、伏笔或编年史的标题、内容和时间。');
    need(Array.isArray(source) && source.length,'生成档案需要明确的来源楼层。');
    const next=structuredClone(value);
    const r=mode==='add'?record(id,data.kind,''):next.records.find(x=>x.id===targetId && x.kind===data.kind);
    need(r && !r.receipt && !r.draft && !(mode!=='add' && r.kind==='chronicle'),'请新增编年史草稿或选择尚未领奖的同类档案。');
    const old=JSON.stringify(r);
    for(const key of ['title','body','time']){
        const s=data[key];
        if(!s?.trim() || (mode==='fill' && r[key].trim()))continue;
        r[key]=s.trim();
    }
    need(old!==JSON.stringify(r) && r.body.trim(),'没有可采用的档案内容。');
    r.source=sourceOf(source);
    if(r.kind==='chronicle'){
        need(![...next.ignored,...next.records.filter(x=>x.kind==='chronicle').map(x=>x.source)].some(s=>sameSource(s,r.source)),'这组消息已整理或忽略。');
        r.draft=true;
    }
    if(mode==='add')next.records.unshift(r);
    validate(next);
    return next;
}
