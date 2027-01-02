const need = (ok, message) => { if (!ok) throw Error(message); };
const int = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const text = (s, max = 8000) => typeof s === 'string' && s.length <= max;
const label = s => text(s, 120) && !!s.trim() && !/[\r\n]/u.test(s);
function shape(v, keys) {
    const fields = keys.split(' ');
    need(v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === fields.length &&
        fields.every(k => Object.hasOwn(v, k)), '场景数据字段不完整或含未知字段。');
}
export function empty() {
    return {
        clock: null, calendar: { name: '公历', months: [], weekdays: ['一','二','三','四','五','六','日'], offset: 0 },
        periods: [{ start: 0, name: '夜晚' }, { start: 360, name: '早晨' }, { start: 720, name: '午后' }, { start: 1080, name: '傍晚' }],
        activities: [{ name: '对话', cost: 10 }, { name: '短休', cost: 60 }, { name: '长休', cost: 480 }],
        places: [], current: '', plans: [], events: [], log: [], shareClock: false,
    };
}
export function shortcutSource(value, sourceId) {
    const p = value.places.find(place => place.id === sourceId);
    return p?.name.trim() ? { name:p.name.trim(), mapId:p.mapId, nodeId:p.nodeId } : null;
}
export function place(id, name = '新场景') {
    return { id, name, description: '', people: '', weather: '', objects: '', mapId: '', nodeId: '', share: false, left: null };
}
function monthDays(c, year) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return c.months.length ? c.months : [31, leap ? 29 : 28,31,30,31,30,31,31,30,31,30,31];
}
const sum = a => a.reduce((s,n) => s+n, 0);
function beforeYear(c, year) {
    const n = year - 1;
    return c.months.length ? n*sum(c.months) : n*365 + Math.floor(n/4) - Math.floor(n/100) + Math.floor(n/400);
}
export function toMinutes(c, date) {
    const [y,m,d,h,n] = date;
    need(date.length === 5 && int(y,1,99999) && int(m,1,monthDays(c,y).length) && int(d,1,monthDays(c,y)[m-1])
        && int(h,0,23) && int(n,0,59), '日期或时间超出当前历法的范围。');
    return (beforeYear(c,y) + sum(monthDays(c,y).slice(0,m-1)) + d-1)*1440 + h*60+n;
}
export function dateAt(c, minute) {
    need(int(minute, 0, beforeYear(c,100000)*1440-1), '时间必须在第 1 到 99999 年之间。');
    let days = Math.floor(minute/1440), lo = 1, hi = 100000;
    while (hi-lo > 1) {
        const mid = Math.floor((lo+hi)/2);
        if (days >= beforeYear(c,mid)) lo = mid; else hi = mid;
    }
    days -= beforeYear(c,lo);
    const lengths = monthDays(c,lo);
    let m = 0;
    while (days >= lengths[m]) days -= lengths[m++];
    return [lo,m+1,days+1,Math.floor(minute/60)%24,minute%60];
}
const pad = n => String(n).padStart(2,'0');
export const timeText = m => pad(Math.floor(m/60)) + ':' + pad(m%60);
export const minutes = v => v.clock;
const weekday = (c, t) => (Math.floor(t/1440)+c.offset)%c.weekdays.length;
export function stamp(v, t = v.clock) {
    if (t === null) return '未设置时钟';
    const [y,m,d] = dateAt(v.calendar,t);
    const p = v.periods.findLast(x => x.start <= t%1440);
    return [v.calendar.name, y+'年'+m+'月'+d+'日', '星期'+v.calendar.weekdays[weekday(v.calendar,t)], timeText(t%1440), p?.name].join(' ');
}
export function validate(v) {
    shape(v, 'clock calendar periods activities places current plans events log shareClock');
    const c = v.calendar;
    shape(c,'name months weekdays offset');
    need(label(c.name) && Array.isArray(c.months) && c.months.length <= 24 && c.months.every(n=>int(n,1,366))
        && Array.isArray(c.weekdays) && int(c.weekdays.length,1,14) && c.weekdays.every(label)
        && new Set(c.weekdays).size === c.weekdays.length && int(c.offset,0,c.weekdays.length-1), '检查历法名称、月长（1–366 天）、星期名称与起始日。');
    if (v.clock !== null) dateAt(c, v.clock);
    for (const key of ['places','plans','events','activities','periods','log'])
        need(Array.isArray(v[key]) && v[key].length <= (key === 'log' ? 3000 : 500), '场景记录格式或数量超限。');
    const ids = new Set();
    const register = id => {
        need(label(id) && !ids.has(id), '标识无效或重复。');
        ids.add(id);
    };
    need(typeof v.shareClock === 'boolean' && v.periods[0]?.start === 0, '首个时段应从 00:00 开始。');
    for (const [i,p] of v.periods.entries()) {
        shape(p,'start name');
        need(label(p.name) && int(p.start,0,1439) && (!i || p.start > v.periods[i-1].start), '时段应命名并按开始时间递增。');
    }
    for (const a of v.activities) {
        shape(a,'name cost');
        need(label(a.name) && int(a.cost,1,525600), '活动需填写名称及正整数分钟。');
    }
    for (const p of v.places) {
        shape(p,'id name description people weather objects mapId nodeId share left');
        register(p.id);
        need(label(p.name) && [p.description,p.people,p.weather,p.objects,p.mapId,p.nodeId].every(s=>text(s))
            && !!p.nodeId === !!p.mapId && typeof p.share === 'boolean', '请检查场景名称、内容和地图引用。');
        if (p.left !== null) dateAt(c,p.left);
    }
    const exists = id => v.places.some(p=>p.id === id);
    need(v.current === '' || exists(v.current), '当前场景不存在。');
    for (const p of v.plans) {
        shape(p,'id person place start end days enabled');
        register(p.id);
        need(label(p.person) && exists(p.place) && int(p.start,0,1439) && int(p.end,0,1439) && p.start !== p.end
            && Array.isArray(p.days) && p.days.every(d=>int(d,0,c.weekdays.length-1)) && new Set(p.days).size === p.days.length &&
            typeof p.enabled === 'boolean', '日程需填写人物、场景和不相同的起止时间，星期须符合当前历法。');
    }
    for (const e of v.events) {
        shape(e,'id place delay note enabled');
        register(e.id);
        need(exists(e.place) && int(e.delay,1,52560000) && text(e.note) && e.note.trim() && typeof e.enabled === 'boolean', '请检查离场事件、时长和地点。');
    }
    for (const row of v.log) {
        shape(row, 'at note');
        need(text(row.at,500) && text(row.note,10000), '场景记录无效。');
    }
    return true;
}
export function log(v,note) {
    v.log.unshift({ at: stamp(v), note });
    if (v.log.length > 3000) v.log.pop();
    validate(v);
    return v;
}
export function advance(value, amount, reason='推进时间') {
    validate(value);
    need(value.clock !== null,'请先设置剧情时钟。');
    need(int(amount,1,52560000) && text(reason,500), '请填写正整数分钟和简短原因。');
    const next = structuredClone(value);
    next.clock += amount;
    return log(next, reason + ' · +' + amount + ' 分钟');
}
export function enter(value,id) {
    validate(value);
    const next = structuredClone(value);
    const from = next.places.find(x=>x.id === value.current), to = next.places.find(x=>x.id === id);
    need(id === '' || to,'未找到目的场景。');
    if (id === next.current) return next;
    if (from) from.left = next.clock;
    next.current = id;
    if (to) to.left = null;
    return log(next, (from ? '离开 '+from.name : '') + (to ? ' 进入 '+to.name : ''));
}
export function sceneChoices(v,to) {
    return v.places.filter(p=>!p.nodeId || (p.nodeId === to.id && p.mapId === to.mapId)).map(({id,name})=>({id,name}));
}
export function travel(value,{to,sceneId,minutes:amount,route,reason=''}) {
    validate(value);
    need(label(to?.id) && label(to.mapId) && label(to.name), '目的地无效。');
    need(int(amount,0,52560000) && text(reason,500), '请输入有效的旅行分钟数和简短原因。');
    let next = structuredClone(value);
    const matches = next.places.filter(p=>p.nodeId === to.id && p.mapId === to.mapId);
    if (!sceneId && matches.length > 1) throw Error('同一地点有多个场景，请选择一个。');
    let dest = sceneId ? next.places.find(p=>p.id === sceneId) : matches[0];
    if (sceneId) need(dest && sceneChoices(value,to).some(p=>p.id===sceneId),'目的场景不匹配。');
    if (!dest) {
        let n = 1;
        const used = new Set([...next.places,...next.plans,...next.events].map(x=>x.id));
        while (used.has('arrival-'+n)) n++;
        dest = place('arrival-'+n,to.name);
        next.places.push(dest);
    }
    dest.mapId = to.mapId; dest.nodeId = to.id;
    next = enter(next,'');
    if (amount) next = advance(next,amount,'旅行至 '+to.name);
    next = enter(next,dest.id);
    return log(next, '抵达 '+to.name + (route?.names?.length ? ' · '+route.names.join(' → ') : '') + (reason?' · '+reason:''));
}
export function forecasts(v) {
    const length = v.calendar.weekdays.length, week = length*1440;
    const now = v.clock === null ? null : (v.clock + v.calendar.offset*1440)%week;
    const spans = v.plans.map(p => {
        const days = p.days.length ? p.days : Array.from({length},(_,i)=>i);
        const duration = (p.end-p.start+1440)%1440;
        return p.enabled ? days.flatMap(day=>[-week,0,week].map(offset=> {
            const a=day*1440+p.start+offset;
            return [a,a+duration];
        })) : [];
    });
    return v.plans.map((p,i)=>({
        id:p.id, active: now !== null && spans[i].some(([s,e])=>s<=now && now<e),
        wait: now===null ? null : Math.min(...spans[i].filter(([s])=>s>=now).map(([s])=>s-now)),
        conflict:v.plans.some((x,j)=>i!==j && x.person.trim()===p.person.trim() &&
            spans[i].some(([a,b])=>a>=0 && a<week && spans[j].some(([s,e])=>a<e && b>s)))
    }));
}
export function due(v) {
    if (v.clock===null) return [];
    return v.events.filter(e=>{
        const p=v.places.find(x=>x.id===e.place);
        return e.enabled && p?.left!=null && v.clock-p.left>=e.delay;
    });
}
export function acceptEvent(value,id) {
    const next=structuredClone(value), event=due(next).find(e=>e.id===id);
    need(event,'离场事件尚未到期或已处理。');
    event.enabled=false;
    const p=next.places.find(x=>x.id===event.place);
    p.description = [p.description,event.note].filter(Boolean).join('\n');
    return log(next,p.name+' · '+event.note);
}
function reference(p) {
    return {id:'place:'+p.id,title:p.name,text:[p.description,p.people && '已在场 '+p.people,p.weather,p.objects].filter(Boolean).join('\n')||p.name};
}
export function references(v) {
    return [...(v.clock===null?[]:[{id:'clock',title:'剧情时间',text:stamp(v)}]),...v.places.map(reference)];
}
export function reminders(v) {
    const p=v.places.find(x=>x.id===v.current);
    return [...(v.clock!==null && v.shareClock?[{id:'clock',title:'剧情时间',text:stamp(v)}]:[]),...(p?.share?[reference(p)]:[])];
}

export function personOverview(v, personId, prefs) {
    validate(v);
    const visible = new Map(v.places.filter(p => p.share).map(p => [p.id,p]));
    const current = visible.get(v.current), rows = [];
    if (current) rows.push({
        ref: 'place:' + current.id, kind: 'scene', title: current.name, subject: current.people,
        text: [reference(current).text,v.shareClock && v.clock!==null && stamp(v)]
            .filter(Boolean).join('\n') || current.name,
    });
    const schedule = forecasts(v);
    for (const [i,plan] of v.plans.entries()) {
        const place = visible.get(plan.place);
        if (!plan.enabled || !place) continue;
        const status = !v.shareClock || v.clock===null ? '计划' : schedule[i].active ? '计划时段内' : '计划时段外';
        const days = plan.days.length ? plan.days.map(d => '星期'+v.calendar.weekdays[d]).join('、') : '每天';
        rows.push({ ref:'plan:'+plan.id, kind:'plan', title:plan.person+' · '+place.name, subject:plan.person,
            text:[days, timeText(plan.start)+' – '+timeText(plan.end), status].join(' · ') });
    }
    return rows;
}
export function summary(v) {return [v.places.find(p=>p.id===v.current)?.name || '未进入场景',stamp(v)].join(' · ');}
export function restoreNote(before,after) {
    const pending=due(after);
    if(!pending.length)return '';
    return ['有 '+pending.length+' 件离场事件到期，需到场景中核对。尚未写入剧情。',
        ...pending.map(e=>after.places.find(p=>p.id===e.place).name+' · '+e.note)].join('\n');
}
export function describe(v) {return [summary(v),...v.places.map(p=>p.name+' · '+reference(p).text),...v.log.slice(0,5).map(r=>r.at+' '+r.note)].join('\n');}
export function mapText(v,map) {
    const r=structuredClone(v);
    for (const p of r.places) for (const key of ['name','description','people','weather','objects']) p[key]=map(p[key]);
    for (const e of r.events) e.note=map(e.note);
    for (const p of r.plans) p.person=map(p.person);
    return r;
}
const labels = {description:'描述',people:'确认在场',weather:'天气',objects:'场景物件'};
export function targets(v,prefs) {
    validate(v);
    const locked=new Set(prefs?.locked??[]);
    const result=v.places.filter(p=>p.id===v.current && !locked.has(p.id)).flatMap(p=>Object.entries(labels).map(([key,title])=>({
        id:p.id+':'+key,title:p.name+' · '+title,kind:'text',value:p[key]
    })));
    const current=v.places.find(p=>p.id===v.current);
    const choices=v.places.filter(p=>!locked.has(p.id) && v.places.filter(q=>q.name.trim()===p.name.trim()).length===1)
        .map(p=>p.name);
    if (!locked.has('scene:enter') && (!current || choices.includes(current.name)) && choices.some(name=>name!==current?.name))
        result.push({id:'scene:enter',title:'切换场景',kind:'choice',value:current?.name??'',choices,manualOnly:true,
            hint:'仅在确实抵达时填写可选的场景原名，例如“候车室”。只切换场景，不移动地图，需手动确认。'});
    if (v.clock!==null && !locked.has('scene:advance')) result.push({
        id:'scene:advance',title:'本轮推进分钟',kind:'text',value:'0',manualOnly:true,
        hint:'当前时间 '+stamp(v)+'。仅填写本轮新增的正整数分钟，例如 10。不要写绝对时间。需手动确认。',
    });
    return result;
}
export function applyTarget(v,edit,prefs) {
    const t=targets(v,prefs).find(x=>x.id===edit?.id);
    need(t && t.value===edit.before && text(edit.after),'场景已变化、锁定或建议格式不正确。');
    if (t.manualOnly) need(!edit.auto && !edit.background,'时钟与场景切换需要手动确认。');
    if (edit.id==='scene:advance') {
        need(/^[1-9]\d{0,7}$/.test(edit.after),'推进时间须为正整数分钟。');
        return advance(v,Number(edit.after),'本轮手动核对');
    }
    if (edit.id==='scene:enter') {
        need(t.choices.includes(edit.after) && edit.after!==edit.before,'目的场景不可用、重名或已经在此。');
        const place=v.places.find(p=>p.name===edit.after);
        need(!due(v).some(e=>e.place===place.id),'目标场景仍有到期的离场变化，请先到场景面板核对。');
        return enter(v,place.id);
    }
    const next=structuredClone(v);
    next.places.find(x=>x.id===next.current)[edit.id.split(':').at(-1)]=edit.after;
    validate(next);
    return next;
}

// Shared with the explicit multi-app generation flow. A place draft cannot
// edit the clock, enter the new place, change a map link or enable reminders.
export function generationSpec() {
    return {
        description:'一个场景对应一个地点和时点。name 必填，为不超过 120 字的单行名称。description 写地点描述，people 仅列明示在场的人物，weather 写环境，objects 写现场物件。各字段为字符串，未知留空。一张卡可能有多人，按正文辨认，不把发言人、被提及者或已离开的人自动算作在场。',
        example:{name:'示例地点',description:'',people:'',weather:'示例天气',objects:''}
    };
}
export function applyGeneration(value,data,{id,source,mode='add',targetId}={}) {
    validate(value);
    need(['add','fill','update'].includes(mode),'不支持此场景生成方式。');
    need(data && typeof data==='object' && !Array.isArray(data) &&
        Object.keys(data).length && Object.entries(data).every(([k,s])=>Object.hasOwn(generationSpec().example,k)&&text(s)),'生成结果只允许场景资料文本。');
    const next=structuredClone(value);
    const p=mode==='add'?place(id,''):next.places.find(x=>x.id===targetId);
    need(p,'目标场景不存在。');
    for(const [key,s] of Object.entries(data)){
        if(!s.trim() || (mode==='fill' && p[key].trim()))continue;
        p[key]=s.trim();
    }
    if(mode==='add')next.places.push(p);
    need(JSON.stringify(value)!==JSON.stringify(next),'没有可采用的场景变化。');
    validate(next);
    return next;
}
