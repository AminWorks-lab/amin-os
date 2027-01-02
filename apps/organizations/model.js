export const kinds = { organization:'组织', alliance:'联盟', region:'地区' };
export const relations = { member:'加入联盟', control:'控制地区', operate:'在当地经营' };
export const types = { number:'数值', range:'范围', text:'文字', unknown:'未知' };
export const empty = () => ({ entries:[] });
export const blank = id => ({id,name:'',kind:'organization',situation:'',date:'',source:'',parent:'',links:[],metrics:[],assessment:null});
export const metric = id => ({id,name:'',unit:'',type:'unknown',value:''});
const die = msg => { throw Error(msg); };
const copy = x => structuredClone(x);
function shape(v,fields) {
    if(!v||typeof v!=='object'||Array.isArray(v)||![null,Object.prototype].includes(Object.getPrototypeOf(v))||
        Object.keys(v).length!==fields.length||!fields.every(k=>Object.hasOwn(v,k))) die('势力资料格式无效或含未知字段。');
}
function text(s,max=120,required=false) {
    if(typeof s!=='string'||s.length>max||(required&&!s.trim())) die('文字为空或超过 '+max+' 字。');
}
function register(s,ids) {
    text(s,120,true);
    if(ids.has(s)||/[\s:/]/u.test(s)) die('势力或指标标识重复或无效。');
    ids.add(s);
}
function decimal(s) {
    if(!/^[+-]?\d{1,40}(?:\.\d{1,20})?$/u.test(s)) die('数值请填整数或小数，整数最多 40 位，小数最多 20 位。');
    const [integer,fraction='']=s.split('.');
    return BigInt(integer+fraction.padEnd(20,'0'));
}
export function validateMetric(m) {
    text(m.type,30,true);
    text(m.name,80,true); text(m.unit,40); text(m.value,1000,m.type!=='unknown');
    if(!Object.hasOwn(types,m.type)) die('指标类型无效。');
    if(m.type==='unknown'&&m.value!=='') die('未知指标不能含数值。');
    if(m.type==='number') decimal(m.value);
    if(m.type==='range') {
        const pair=m.value.split('~');
        if(pair.length!==2||decimal(pair[0])>decimal(pair[1])) die('范围请按下限~上限填写。');
    }
}
export function validate(value) {
    shape(value,['entries']);
    if(!Array.isArray(value.entries)||value.entries.length>300) die('最多登记 300 条势力资料。');
    const ids=new Set(), index=new Map();
    for(const item of value.entries) {
        shape(item,Object.keys(blank('')));
        register(item.id,ids);index.set(item.id,item);
        text(item.kind,30,true);
        text(item.name,120,true); text(item.date); text(item.situation,8000); text(item.source,4000); text(item.parent);
        if(!Object.hasOwn(kinds,item.kind)) die('对象类型无效。');
        if(!Array.isArray(item.links)||item.links.length>300||!Array.isArray(item.metrics)||item.metrics.length>80)
            die('每项最多 300 条关联和 80 个指标。');
        if(item.assessment!==null) {
            shape(item.assessment,['text','basis']);
            text(item.assessment.text,8000,true);text(item.assessment.basis,200000);
        }
        const seen=new Set();
        for(const m of item.metrics) {
            shape(m,Object.keys(metric('')));register(m.id,ids);validateMetric(m);
            const key=JSON.stringify([m.name.trim(),m.unit.trim()]);
            if(seen.has(key))die('同一对象的指标名称与单位不能重复。');
            seen.add(key);
        }
    }
    for(const item of value.entries) {
        const visited=new Set();
        for(let n=item;n.parent;) {
            if(visited.has(n.id)) die('上级不能指向自己或下级。');
            visited.add(n.id);
            n=index.get(n.parent);
            if(!n)die('找不到上级。');
            if((n.kind==='region')!==(item.kind==='region'))die('地区只能从属于地区，组织与联盟不能从属于地区。');
        }
        const keys=new Set();
        for(const link of item.links) {
            shape(link,['type','to']);
            text(link.type,30,true);
            const target=index.get(link.to);
            if(!target||target===item||item.kind==='region'||!Object.hasOwn(relations,link.type)||
                target.kind!==(link.type==='member'?'alliance':'region')) die('成员需指向其他联盟，控制和经营需指向地区。');
            const key=link.type+':'+link.to;
            if(keys.has(key))die('已存在相同关联。');
            keys.add(key);
        }
    }
    return true;
}
const nameOf=(value,id)=>value.entries.find(e=>e.id===id)?.name || '待核对';
export function incoming(value,id) {
    return value.entries.flatMap(e=>[
        ...(e.parent===id ? [{from:e.id,title:e.name+' · 下级'}] : []),
        ...e.links.filter(l=>l.to===id).map(l=>({from:e.id,title:e.name+' · '+relations[l.type]})),
    ]);
}
export function remove(value,id) {
    const out=copy(value);
    out.entries=out.entries.filter(e=>e.id!==id);
    for(const e of out.entries) {
        if(e.parent===id)e.parent='';
        e.links=e.links.filter(l=>l.to!==id);
    }
    validate(out);return out;
}

export function generationSpec() {
    return {
        description:'新增一个组织、联盟或地区。仅含四个字符串，kind 为 organization、alliance 或 region，name 为对象名（1 至 120 字），date 最多 120 字、未知填空字符串，situation 为有依据的局势（1 至 8000 字）。不要把卡名、人物或用户直接当作组织。资料不足跳过，不照抄示例。',
        example:{kind:'organization',name:'船行',date:'',situation:'正在修船'},
    };
}
export function applyGeneration(value,data,{id,source,mode='add'}={}) {
    validate(value);
    if(mode!=='add') die('联合初始化只支持新增。');
    shape(data,Object.keys(generationSpec().example));
    text(data.kind,30,true); text(data.name,120,true);
    const entries=value.entries;
    if(entries.some(e=>e.kind===data.kind && e.name.trim()===data.name.trim())) die('已有同类同名资料。');
    const origin=['联合初始化',...(source??[]).slice(0,20).map(s=>[s.floor,s.candidate,s.revision].map(x=>x??'—').join('/'))].join(' · ');
    text(data.situation,8000,true);
    const item={...blank(id),name:data.name.trim(),kind:data.kind,date:data.date,situation:data.situation,source:origin};
    const out={entries:[...copy(entries),item]};
    validate(out); return out;
}
export function rank(value,label,unit) {
    const rows=[], excluded=[];
    for(const e of value.entries) {
        const all=e.metrics.filter(m=>m.name.trim()===label.trim()),m=all.find(m=>m.unit.trim()===unit.trim());
        if(!m||m.type!=='number') {
            excluded.push({id:e.id,name:e.name,reason:!all.length?'无此指标':!m?'单位不同':types[m.type]+'不参与精确排序'});
        } else rows.push({id:e.id,name:e.name,value:m.value});
    }
    rows.sort((a,b)=>decimal(b.value)>decimal(a.value)?1:decimal(b.value)<decimal(a.value)?-1:0);
    for(const [i,r] of rows.entries())r.place=i&&decimal(rows[i-1].value)===decimal(r.value)?rows[i-1].place:i+1;
    return {rows,excluded};
}
export function describeEntry(value,e) {
    return [kinds[e.kind]+' · '+e.name,e.date,e.situation,e.parent?'上级 '+nameOf(value,e.parent):'',
        ...e.links.map(l=>relations[l.type]+' '+nameOf(value,l.to)),
        ...incoming(value,e.id).map(r=>'关联 '+r.title),
        ...e.metrics.map(m=>m.name+' · '+(m.type==='unknown'?'未知':m.value)+(m.unit?' '+m.unit:'')),
    ].filter(Boolean).join('\n');
}
export function basis(value,e) {
    const {assessment,...details}=e;
    return JSON.stringify([details,describeEntry(value,e),incoming(value,e.id)]);
}
export const stale = (value,e) => !!e.assessment && basis(value,e)!==e.assessment.basis;
export function summary({entries}) {
    return entries.length ? Object.entries(kinds).map(([id,label])=>label+' '+entries.filter(e=>e.kind===id).length).join(' · ') : '暂无势力资料';
}
export function describe(value) {
    return value.entries.map(e=>[describeEntry(value,e),e.source?'来源 '+e.source:'',
        e.assessment?(stale(value,e)?'私人评估（过期）':'私人评估')+'\n'+e.assessment.text:''].filter(Boolean).join('\n')).join('\n\n')||'暂无势力资料';
}
export function references(value) {
    return value.entries.map(e=>({id:e.id,title:e.name,text:describeEntry(value,e)}));
}
export function reminders(value,prefs) {
    return references(value).filter(r=>Array.isArray(prefs?.remind) && prefs.remind.includes(r.id));
}
export function mapText(value,map) {
    const out=copy(value);
    for(const e of out.entries) {
        e.situation=map(e.situation);e.source=map(e.source);
        if(e.assessment) {
            e.assessment.text=map(e.assessment.text);
            e.assessment.basis=map(e.assessment.basis);
        }
        for(const m of e.metrics) if(m.type==='text')m.value=map(m.value);
    }
    return out;
}
export const targetId = (e,key) => e.id+':'+key;
export function targets(value,prefs) {
    validate(value);
    const locks=new Set(prefs?.locked??[]);
    return value.entries.flatMap(e=>[
        ...[['situation','局势'],['date','资料时间']].map(([key,label])=>({
            id:targetId(e,key),title:e.name+' · '+label,value:e[key],kind:'text',
        })),
        ...e.metrics.filter(m=>m.type!=='unknown').map(m=>({
            id:targetId(e,'metric:'+m.id),title:e.name+' · '+m.name+(m.unit?'（'+m.unit+'）':''),
            value:m.value,kind:m.type==='number'?'number':'text',...(m.type==='range'?{hint:'下限~上限'}:{}),
        })),
    ]).filter(t=>!locks.has(t.id));
}
export function applyTarget(value,edit,prefs) {
    const t=targets(value,prefs).find(t=>t.id===edit?.id);
    if(!t)die('目标不存在、已锁定或不允许联动。');
    if(t.value!==edit.before)die('原值已变化，请重新预览。');
    if(edit.by!=null)text(edit.by,120,true);
    if(edit.reason!=null)text(edit.reason,2000);
    text(edit.after,8000);
    const [id,key,metricId]=t.id.split(':'), out=copy(value), e=out.entries.find(e=>e.id===id);
    if(metricId)e.metrics.find(m=>m.id===metricId).value=edit.after;
    else e[key]=edit.after;
    validate(out);return out;
}
