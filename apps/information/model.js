export const kinds = { person: '人物', thing: '事物', world: '世界' };
export const states = { fact: '已知', unknown: '未知', guess: '待确认推测', invented: '新增设定', manual: '手改' };
export const modes = { retcon: '现实重构', onward: '从现在改变' };
export const empty = () => ({ panels: [] });
const copy = x => structuredClone(x);
const fail = msg => { throw Error(msg); };
function record(obj, keys) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(obj)) ||
        Object.keys(obj).length !== keys.length || !keys.every(k => Object.hasOwn(obj, k))) fail('信息面板结构不完整或含未知字段。');
}
function text(s, max, required = false) {
    if (typeof s !== 'string' || s.length > max || (required && !s.trim())) fail('文字为空或超出 ' + max + ' 字限制。');
}
function unique(s, seen) {
    text(s, 120, true);
    if (/[\s:/]/u.test(s) || seen.has(s)) fail('面板或字段标识无效或重复。');
    seen.add(s);
}
export function validateDoc(doc, draft = false) {
    record(doc, ['name','kind','mode','fields']);
    text(doc.name, 120, !draft);
    text(doc.kind,30,true); text(doc.mode,30,true);
    if (!Object.hasOwn(kinds, doc.kind) || !Object.hasOwn(modes, doc.mode) ||
        !Array.isArray(doc.fields) || doc.fields.length > 120 || (!draft && !doc.fields.length)) fail('请检查面板类型、改写方式和字段数，生效时需 1 至 120 项。');
    const seen = new Set();
    for (const f of doc.fields) {
        record(f, ['id','group','label','state','value','source']);
        unique(f.id, seen);
        text(f.group, 80); text(f.label, 120, !draft); text(f.value, 6000, !draft && f.state !== 'unknown');
        text(f.source, 4000);
        text(f.state,30,true);
        if (!Object.hasOwn(states, f.state) || (f.state === 'unknown' && f.value.trim())) fail('未知项应留空。');
    }
    return true;
}
export function identity(row) {
    const {owner,ref}=row??{};
    text(owner,100,true); text(ref,512,true);
    if(!/^amin\.[a-z][a-z0-9.-]*$/u.test(owner)||/[\u0000-\u001f\u007f]/u.test(ref))
        fail('来源需要有效的应用与对象标识。');
    return {owner,ref};
}
export const matches=(a,b)=>a.owner===b.owner && a.ref===b.ref;
export function validateLinks(links) {
    if(!Array.isArray(links)||links.length>200) fail('最多保存 200 条关联。');
    const ids=new Set(), pairs=new Set();
    for(const link of links) {
        record(link,['id','left','right','note']);
        unique(link.id,ids); text(link.note,1000);
        const keys=[link.left,link.right].map(endpoint=>{
            record(endpoint,['owner','ref']);
            return JSON.stringify(identity(endpoint));
        });
        if(keys[0]===keys[1]) fail('请选择两个不同的来源。');
        const key=JSON.stringify(keys.sort());
        if(pairs.has(key)) fail('这两个来源已有关联，可编辑已有说明。');
        pairs.add(key);
    }
}
export function validate(value) {
    const linked=value!=null && Object.hasOwn(value,'links');
    record(value, linked?['panels','links']:['panels']);
    if(linked) validateLinks(value.links);
    if (!Array.isArray(value.panels) || value.panels.length > 100) fail('最多保存 100 个面板。');
    const seen = new Set();
    for (const p of value.panels) {
        const reset=p!=null&&Object.hasOwn(p,'since');
        record(p, ['id','current','draft','history',...(reset?['since']:[])]);
        unique(p.id, seen);
        if (!Array.isArray(p.history) || p.history.length > 30) fail('单面板超过 30 个历史版本，请先整理。');
        if(reset && (!p.current||!Number.isSafeInteger(p.since)||p.since<0||p.since>p.history.length))
            fail('重置位置超出面板历史。');
        if (p.current !== null) validateDoc(p.current);
        if (p.draft !== null) validateDoc(p.draft, true);
        if (!p.current && !p.draft) fail('空面板需要草稿。');
        for (const old of p.history) validateDoc(old);
    }
    return true;
}
export function blank(id, kind = 'person') {
    return { id, current: null, draft: { name: '', kind, mode:'onward', fields:[] }, history: [] };
}
export function field(id) {
    return { id, group:'', label:'', state:'manual', value:'', source:'' };
}
export function summary({ panels,links }) {
    const live = panels.filter(p => p.current);
    const label=panels.length ? live.length + ' 份生效 · ' + panels.filter(p=>p.draft).length + ' 份草稿' : '暂无信息面板';
    return links?.length ? label+' · '+links.length+' 条关联' : label;
}
export const line = f => (f.group ? f.group + ' / ' : '') + f.label + '（' + states[f.state] + '）' + f.value;
export function render(doc, sources = false) {
    return [doc.name + ' · ' + kinds[doc.kind] + ' · ' + modes[doc.mode],
        ...doc.fields.map(f => line(f) + (sources && f.source ? '\n依据 ' + f.source : ''))].join('\n');
}
export const address=({owner,ref})=>owner+' / '+ref;
export function describe({ panels,links=[] }) {
    const rows=panels.flatMap(p => [
        ...(p.current ? ['已生效\n' + render(p.current,true)] : []),
        ...(p.draft ? ['草稿\n' + render(p.draft,true)] : []),
        ...p.history.map((h,i)=>'历史 ' + (i+1) + '\n' + render(h,true)),
    ]);
    return [...rows,...links.map(l=>'关联 '+address(l.left)+' ↔ '+address(l.right)+'\n'+l.note)].join('\n\n') || '暂无信息面板';
}
export function references({ panels }) {
    return panels.filter(p=>p.current).map(p => ({id:p.id, title:p.current.name, text:render(p.current)}));
}
export function mapText(value, map) {
    const out = copy(value);
    for(const link of out.links??[]) link.note=map(link.note);
    for (const p of out.panels) for (const doc of [p.current,p.draft,...p.history]) {
        if (doc) for (const f of doc.fields) {
            if (f.state !== 'unknown') f.value = map(f.value);
            f.source = map(f.source);
        }
    }
    return out;
}
export function differences(from, to, sources = false) {
    const result = [];
    const show = f => line(f) + (sources && f.source ? '\n依据 ' + f.source : '');
    if (from && (from.name !== to.name || from.kind !== to.kind || from.mode !== to.mode))
        result.push([from.name,kinds[from.kind],modes[from.mode]].join(' · ') + ' → ' + [to.name,kinds[to.kind],modes[to.mode]].join(' · '));
    for (const f of to.fields) {
        const old = from?.fields.find(o => o.id === f.id);
        if (!old) result.push('新增 ' + show(f));
        else if (show(old) !== show(f)) result.push(show(old) + ' → ' + show(f));
    }
    for (const f of from?.fields ?? []) if (!to.fields.some(n => n.id === f.id)) result.push('移除 ' + show(f));
    return result;
}
export function reminders(value, prefs) {
    return value.panels.filter(p=>p.current && Array.isArray(prefs?.remind) && prefs.remind.includes(p.id)).map(p=>{
        const versions = [...p.history.slice(p.since??0),p.current];
        const changes = versions.slice(1).flatMap((v,i)=>{
            const diff = differences(versions[i],v);
            return diff.length ? [modes[v.mode] + (v.mode === 'retcon' ? '（仅使用者记得旧版）' : '（保留过去）'),...diff] : [];
        });
        return {id:p.id,title:p.current.name,text:[...changes,'当前生效',render(p.current),
            p.current.mode==='retcon'?'现实重构，只有使用者记得旧版。':'从现在改变，保留过去。'].join('\n')};
    });
}
function replace(p, doc) {
    validateDoc(doc);
    if (p.current) {
        if (p.history.length >= 30) fail('历史已满 30 版，请明确移除不再需要的旧版。');
        p.history.push(p.current);
    }
    p.current = copy(doc);
}
export function publish(p) {
    const out = copy(p);
    replace(out,out.draft);
    out.draft = null;
    return out;
}
export function resetBranch(panel) {
    const base=panel.since??0;
    if(!panel.current || !panel.history[base]) fail('没有可恢复的早期版本。');
    if(panel.draft)fail('请先处理草稿，再重置本分支。');
    const out=copy(panel);
    replace(out,out.history[base]);
    out.since=out.history.length;
    return out;
}
export function forgetVersion(panel,index) {
    if(!Number.isSafeInteger(index)||index<0||index>=panel.history.length)fail('历史版本不存在。');
    panel.history.splice(index,1);
    if(index<panel.since)panel.since--;
}
export function targets(value,prefs) {
    validate(value);
    const locked = new Set(prefs?.locked??[]);
    return value.panels.filter(p=>p.current && !p.draft).flatMap(p=>p.current.fields
        .filter(f=>!['unknown','guess'].includes(f.state)).map(f=>({
            id:p.id+':'+f.id,title:p.current.name+' · '+(f.group?f.group+' / ':'')+f.label,kind:'text',value:f.value,
        }))).filter(t=>!locked.has(t.id));
}
export function applyTarget(value, edit,prefs) {
    const t = targets(value,prefs).find(t=>t.id===edit?.id);
    if (!t || t.value !== edit.before) fail('信息项已变动、已锁定、待核实或有未处理的草稿。');
    text(edit.after,6000,true);
    if (edit.by != null) text(edit.by,120,true);
    if (edit.reason != null) text(edit.reason,2000);
    const [id,key]=t.id.split(':'), out=copy(value), p=out.panels.find(p=>p.id===id);
    const doc=copy(p.current), f=doc.fields.find(f=>f.id===key);
    Object.assign(f,{value:edit.after,state:'invented',source:['联动建议',edit.by,edit.reason].filter(Boolean).join(' · ')});
    replace(p,doc); validate(out); return out;
}

export function generationSpec() {
    return {
        description:'每份草稿只写一个明确对象。kind 为 person、thing 或 world，name 为该对象名（1 至 120 字）。fields 为 1 至 120 项，每项仅含非空字符串 label（最多 120 字）和 value（最多 6000 字）。卡内多人分开，不能把所有属性归给用户或卡名。无可整理内容时跳过该对象，不照抄示例。',
        example:{kind:'thing',name:'灯塔',fields:[{label:'位置',value:'码头'}]},
    };
}
export function applyGeneration(value,data,{id,source,mode='add'}={}) {
    validate(value);
    if(mode!=='add') fail('联合初始化只支持新增。');
    record(data,Object.keys(generationSpec().example));
    text(data.kind,30,true); text(data.name,120,true);
    const entries=value.panels;
    if(entries.some(e=>[e.draft,e.current].some(doc=>doc?.kind===data.kind && doc.name.trim()===data.name.trim()))) fail('已有同类同名资料。');
    const origin=['联合初始化',...(source??[]).slice(0,20).map(s=>[s.floor,s.candidate,s.revision].map(x=>x??'—').join('/'))].join(' · ');
    const item=blank(id,data.kind);
    if(!Array.isArray(data.fields)||!data.fields.length||data.fields.length>120) fail('需 1 至 120 项信息。');
    item.draft.name=data.name.trim();
    item.draft.fields=data.fields.map((f,i)=>{
        record(f,['label','value']);
        return {...field('initial-'+i),label:f.label,value:f.value,state:'guess',source:origin};
    });
    validateDoc(item.draft);
    const out=copy(value);
    out.panels.push(item);
    validate(out); return out;
}
