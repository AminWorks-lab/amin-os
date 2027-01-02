import { changeMap, changeTargets } from './changes.js';

export const modes = { graph: '连线', square: '方格', hex: '六边形' };
export const terrains = { plain: '平原', forest: '林地', water: '水域', mountain: '山地', sand: '荒漠', city: '城镇', snow: '雪地' };
export const units = { 'km/h': 1, 'm/s': 3.6, '里/时': 0.5 };
export const directions = ['', '北','东北','东','东南','南','西南','西','西北'];
export const empty = () => ({ maps: [], current: '', travel: { mode: '步行', speed: 5, unit: 'km/h' }, remind: false, locked: false });
export const sheet = (id, name) => ({ id, name, mode: 'graph', parent: '', gate: '', nodes: [], edges: [], cells: [], regions: [], areas: [] });
export const point = (id, name, x, y) => ({ id, name, x, y, type: '地点', description: '', found: true, pinned: false });
export const road = (id, from, to) => ({ id, from, to, name: '', type: '', direction: '', oneWay: false, blocked: false, km: null });
export function check(ok, message) { if (!ok) throw Error(message); }
export function shape(obj, keys) {
    return obj && typeof obj === 'object' && !Array.isArray(obj) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(obj)) &&
        Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj,k));
}
export function named(s) { return typeof s === 'string' && s.trim().length && s.length <= 80 && !/[\n\r\0]/u.test(s); }
export const xy = p => p.x + ',' + p.y;
export const byId = (list,id) => list.find(item => item.id === id);
const coord = n => Number.isInteger(n) && Math.abs(n) <= 999;
const text = s => typeof s === 'string' && !s.includes('\0') && s.length <= 3000;
const list = (values,n) => Array.isArray(values) && values.length <= n;
const bool = b => typeof b === 'boolean';
const number = n => Number.isFinite(n) && n > 0 && n <= 1e7;
export function ancestors(list, item) {
    const chain = [];
    while (item) {
        check(!chain.includes(item), '上级不能指向自身或下级。');
        chain.unshift(item);
        if (!item.parent) break;
        item = byId(list,item.parent);
        check(item, '上级不存在。');
    }
    return chain;
}

export function validate(value) {
    check(shape(value,Object.keys(empty())) && list(value.maps,64) && bool(value.remind) && bool(value.locked) &&
        typeof value.current === 'string', '地图格式不正确，最多支持 64 张图。');
    const t = value.travel;
    check(shape(t,['mode','speed','unit']) && named(t.mode) && number(t.speed) && t.speed >= .001 &&
        typeof t.unit === 'string' && Object.hasOwn(units,t.unit), '请填写移动方式和有效速度（至少 0.001）。');
    const ids = new Set();
    function identify(item,keys) {
        check(shape(item,keys) && typeof item.id === 'string' && /^[A-Za-z0-9_-]{1,120}$/u.test(item.id) && !ids.has(item.id),
            '记录字段不完整，或标识缺失、重复。');
        ids.add(item.id);
    }
    for (const m of value.maps) {
        identify(m,Object.keys(sheet()).filter(k => k !== 'areas' || Object.hasOwn(m ?? {}, k)));
        check(!Object.hasOwn(m,'areas') || list(m.areas,200),'每张图最多 200 个独立区域。');
        check(named(m.name) && typeof m.mode === 'string' && Object.hasOwn(modes,m.mode) &&
            typeof m.parent === 'string' && typeof m.gate === 'string','图名或图层设置无效。');
        check(list(m.nodes,500) && list(m.edges,1500) && list(m.regions,200) && list(m.cells,5000),
            '单图上限为 500 个地点、1500 条路、200 个区域和 5000 格地块。');
        const occupied = new Set(), pairs = new Set(), tiles = new Set(), names = new Set();
        for (const p of m.nodes) {
            identify(p,Object.keys(point()));
            check(named(p.name) && named(p.type) && text(p.description) && bool(p.found) && bool(p.pinned), '请检查地点名称、类型或说明。');
            check(!names.has(p.name.trim()), '同图地点不能重名。');
            names.add(p.name.trim());
            check(coord(p.x) && coord(p.y) && !occupied.has(xy(p)), '地点重叠或坐标超出 ±999 的整数范围。');
            occupied.add(xy(p));
        }
        for (const e of m.edges) {
            identify(e,Object.keys(road()).filter(k => k !== 'type' || Object.hasOwn(e ?? {}, k)));
            check(!Object.hasOwn(e,'type') || e.type === '' || named(e.type),'道路类型请填写不超过 80 字的单行文字或留空。');
            const pair = [e.from,e.to].sort().join('/');
            check(byId(m.nodes,e.from) && byId(m.nodes,e.to) && e.from !== e.to && !pairs.has(pair),
                '道路须连接两个不同地点，不能重复连线。');
            pairs.add(pair);
            check((e.name === '' || named(e.name)) && directions.includes(e.direction) && bool(e.oneWay) && bool(e.blocked) &&
                (e.km === null || number(e.km)), '道路距离应为正数或留空，方向须有效。');
        }
        for (const r of m.regions) {
            identify(r,['id','name','parent','color']);
            check(named(r.name) && typeof r.parent === 'string' && typeof r.color === 'string' &&
                /^#[0-9a-f]{6}$/iu.test(r.color), '区域名称或颜色无效。');
        }
        for (const r of m.regions) ancestors(m.regions,r);
        for (const area of m.areas ?? []) {
            identify(area,['id','name','color']);
            check(named(area.name) && typeof area.color === 'string' && /^#[0-9a-f]{6}$/iu.test(area.color),
                '独立区域名称或颜色无效。');
        }
        for (const c of m.cells) {
            const area = Object.hasOwn(c ?? {},'area');
            check(shape(c,area ? ['x','y','terrain','region','note','area'] : ['x','y','terrain','region','note']) &&
                (!area || c.area === '' || byId(m.areas ?? [],c.area)) &&
                coord(c.x) && coord(c.y) && !tiles.has(xy(c)) &&
                (c.region === '' || byId(m.regions,c.region)) && (c.terrain === '' || typeof c.terrain === 'string' &&
                Object.hasOwn(terrains,c.terrain)) && text(c.note), '地块有重叠、无效归属或格式错误。');
            tiles.add(xy(c));
        }
    }
    for (const m of value.maps) {
        ancestors(value.maps,m);
        check(!m.gate || byId(byId(value.maps,m.parent)?.nodes ?? [],m.gate), '子图入口必须位于父图。');
    }
    check(!value.current || currentLocation(value), '当前位置必须是已发现的地点，请先更改或清除定位。');
    check(JSON.stringify(value).length <= 1000000, '整套地图过大，请精简到 100 万字符以内。');
    return true;
}

export function visible(value,m) {
    return ancestors(value.maps,m).every(a => !a.gate || byId(byId(value.maps,a.parent).nodes,a.gate).found);
}
export function location(value,m,p) {
    const path = [];
    for (const entry of ancestors(value.maps,m)) {
        if (entry.gate) path.push(byId(byId(value.maps,entry.parent).nodes,entry.gate).name);
        path.push(entry.name);
    }
    path.push(p.name);
    const tile = m.cells.find(c => xy(c) === xy(p));
    const region = ancestors(m.regions,byId(m.regions,tile?.region)).map(r => r.name).join(' / ');
    return { id:p.id, mapId:m.id, name:p.name, path:path.join(' / '), description:p.description,
        region, area:byId(m.areas ?? [],tile?.area)?.name ?? '', terrain:terrains[tile?.terrain] || '' };
}
export function currentLocation(value) {
    if (!value.current) return null;
    for (const m of value.maps) {
        const p = byId(m.nodes,value.current);
        if (p?.found && visible(value,m)) return location(value,m,p);
    }
    return null;
}
export function search(value,query = '') {
    const needle = query.trim().toLocaleLowerCase();
    return value.maps.filter(m => visible(value,m)).flatMap(m => m.nodes.filter(p => p.found).map(p => location(value,m,p)))
        .filter(p => [p.path,p.region,p.area,p.terrain,p.description].join(' ').toLocaleLowerCase().includes(needle));
}
export function summary(value) {
    return currentLocation(value)?.path ?? (value.maps.length ? '未标记当前位置' : '暂无地图');
}
function visibleRows(value) {
    const points = [], roads = [];
    for (const m of value.maps.filter(s => visible(value,s))) {
        const names = new Map();
        for (const node of m.nodes) {
            if (!node.found) continue;
            const p = location(value,m,node);
            names.set(node.id, node.name);
            points.push({ id: 'place:' + node.id, title: p.path,
                text: [node.type,p.region,p.area,p.terrain,p.description].filter(Boolean).join(' · ') });
        }
        for (const e of m.edges) if (names.has(e.from) && names.has(e.to)) {
            roads.push({ id: 'road:' + e.id, title: m.name + ' / ' + names.get(e.from) + (e.oneWay?' → ':' ↔ ') + names.get(e.to),
                text: [e.name,e.type,e.direction,e.km===null?'距离未知':e.km+' km',e.blocked?'封路':'通行'].filter(Boolean).join(' · ') });
        }
    }
    return { points, roads };
}
export function searchEntries(value) {
    const { points, roads } = visibleRows(value);
    return [...references(value), ...points, ...roads];
}
export function tiles(value) {
    const { points, roads } = visibleRows(value);
    return [...references(value), { id:'map:overview', title:'已探索区域',
        text: points.length + ' 个地点 · ' + roads.length + ' 条道路' }, ...points, ...roads];
}
export function describe(value) {
    const { points, roads } = visibleRows(value);
    return [summary(value), value.travel.mode+' · '+value.travel.speed+' '+value.travel.unit,
        ...[...points,...roads].map(row => row.title + ' · ' + row.text)].join('\n');
}
export function restoreNote(before,after) {
    const prior = visibleRows(before), next = visibleRows(after);
    const lines = ['位置 '+summary(before)+' → '+summary(after)];
    for (const [kind, label] of [['points','地点'],['roads','道路']]) {
        const old = new Map(prior[kind].map(row => [row.id, row]));
        for (const row of next[kind]) {
            const previous = old.get(row.id);
            if (!previous) lines.push('新增可见' + label + ' · ' + row.title);
            else if (previous.title !== row.title || previous.text !== row.text) {
                lines.push('调整' + label + ' · ' + previous.title + (row.title === previous.title ? '' : ' → ' + row.title));
            }
            old.delete(row.id);
        }
        for (const row of old.values()) lines.push('移出可见' + label + ' · ' + row.title);
    }
    if (lines.length > 31) lines.splice(31, lines.length, '另有 ' + (lines.length - 31) + ' 项，请展开核对。');
    lines.push('整套地图随进度保存，未探索内容不在预览中显示。');
    return lines.join('\n');
}
export function references(value) {
    const p = currentLocation(value);
    if (!p) return [];
    return [{ id:'current', title:'当前位置', text:[p.path,p.region,p.area,p.terrain,p.description].filter(Boolean).join('\n') }];
}
export function reminders(value) { return value.remind ? references(value) : []; }
export function mapText(value,map) {
    const copy = structuredClone(value);
    for (const m of copy.maps) {
        // Packed long text can reference slot zero. Always visit both shapes.
        for (const p of m.nodes) p.description = map(p.description);
        for (const c of m.cells) c.note = map(c.note);
    }
    return copy;
}
export function destinations(value) {
    const current = currentLocation(value);
    if (!current) return [];
    const m = byId(value.maps,current.mapId);
    return m.nodes.filter(p => p.found && p.id !== current.id).map(p => location(value,m,p));
}
// A broken binding must never silently fall back to another place of the same name.
export function plannedDestination(value, {mapId, nodeId, name}) {
    const current = currentLocation(value);
    if (!current) return '';
    const choices = destinations(value);
    if (mapId || nodeId)
        return choices.find(p => p.mapId === mapId && p.id === nodeId)?.id || '';
    const matches = [current,...choices].filter(p => p.name.trim() === name);
    return matches.length === 1 && matches[0] !== current ? matches[0].id : '';
}
export function speedKmh(t) { return t.speed * units[t.unit]; }
export function estimate(route,speed) {
    if (route.km == null) return null;
    check(Number.isFinite(speed) && speed > 0,'移动速度无效。');
    const minutes=route.km * 60 / speed;
    return Math.max(1,Math.ceil(Number(minutes.toPrecision(14))));
}
export function adjacent(m,id) {
    return m.edges.filter(e => e.from === id || e.to === id).map(e => ({
        edge:e, point:byId(m.nodes,e.from === id ? e.to : e.from),
        allowed:!e.blocked && (!e.oneWay || e.from === id),
    }));
}

// Find a shortest path even on dense graphs. For alternatives, branch by excluding
// a used edge; never enumerate the exponential set of all simple walks.
export function routes(value,toId) {
    const here = currentLocation(value);
    if (!here || here.id === toId) return [];
    const m = byId(value.maps,here.mapId);
    if (!byId(m.nodes,toId)?.found) return [];
    const graph = new Map(m.nodes.filter(p => p.found).map(p => [p.id,[]]));
    for (const e of m.edges) {
        if (e.blocked || !graph.has(e.from) || !graph.has(e.to)) continue;
        graph.get(e.from).push([e,e.to]);
        if (!e.oneWay) graph.get(e.to).push([e,e.from]);
    }
    function shortest(avoid) {
        const pending = new Set([here.id]), done = new Set(), distances = new Map([[here.id,0]]), parent = new Map();
        while (pending.size) {
            let id;
            for (const key of pending) if (id === undefined || distances.get(key) < distances.get(id)) id = key;
            if (id === toId) break;
            pending.delete(id); done.add(id);
            for (const [edge,next] of graph.get(id)) {
                if (done.has(next) || avoid.has(edge.id)) continue;
                const cost = distances.get(id) + (edge.km ?? 1e11);
                if (cost >= (distances.get(next) ?? Infinity)) continue;
                distances.set(next,cost); parent.set(next,[edge,id]); pending.add(next);
            }
        }
        if (!parent.has(toId)) return null;
        const edges = [], names = [];
        let km = 0, target = toId;
        while (target !== here.id) {
            names.unshift(byId(m.nodes,target).name);
            const [edge,prior] = parent.get(target);
            edges.unshift(edge.id);
            km = edge.km === null || km === null ? null : km + edge.km;
            target = prior;
        }
        names.unshift(here.name);
        return { id:edges.join('/'), from:here.id, to:toId, names, edges, km };
    }
    const options = new Map(), queue = [new Set()];
    for (let i = 0; i < queue.length && i < 80 && options.size < 8; i++) {
        const avoid = queue[i], option = shortest(avoid);
        if (!option || options.has(option.id)) continue;
        options.set(option.id,option);
        for (const edge of option.edges) if (queue.length < 80) queue.push(new Set([...avoid,edge]));
    }
    return [...options.values()].sort((a,b) => (a.km ?? Infinity) - (b.km ?? Infinity));
}
export function move(value,route) {
    validate(value);
    const found = routes(value,route.to).find(r => r.id === route.id);
    check(found && found.from === route.from && found.km === route.km &&
        JSON.stringify(found.edges) === JSON.stringify(route.edges) &&
        JSON.stringify(found.names) === JSON.stringify(route.names),'道路或位置已经改变，请重新选择路线。');
    return { ...structuredClone(value), current:route.to };
}
function choices(value) {
    const rows = search(value), counts = new Map();
    for (const p of rows) counts.set(p.path, (counts.get(p.path) ?? 0) + 1);
    return rows.filter(p=>counts.get(p.path)===1);
}
export function targets(value) {
    if (value.locked) return [];
    const items = choices(value), current = currentLocation(value);
    const edits = changeTargets(value);
    if (items.length && (!current || byId(items,current.id))) edits.unshift({
        id:'current',title:'当前位置',kind:'choice',value:current?.path ?? '',
        choices:items.map(p => p.path),hint:'仅标记位置，不结算行程或时间。' });
    return edits;
}
export function applyTarget(value,edit) {
    validate(value);
    if (edit?.id !== 'current') return changeMap(value, edit);
    const t = targets(value).find(t => t.id === 'current');
    check(t && t.id === edit.id && t.value === edit.before && t.value !== edit.after, '位置已变化、未变化或已锁定，请重新核对。');
    const hits = search(value).filter(p => p.path === edit.after);
    check(hits.length === 1,'地点未发现或路径不唯一。');
    return { ...structuredClone(value),current:hits[0].id };
}

export function generationSpec(value=empty()) {
    return {
        description:'只新增独立地图，不改已有地图或当前位置。图名不能与已有地图重名。区分人物和地点、不同场景和同名地点。默认只提取有依据的地理事实；用户明确要求创作时仅在指定范围内补写。没有可画的地点就跳过地图。' +
            '按示例填写 name、nodes、edges，不加编号。地点 1 至 12 个，图名、地点名、类型均为 1 至 80 字符单行文字，地点名图内唯一，description 为字符串，不详用空字符串。x 向东、y 向南，取 −999 到 999 且不重叠的整数坐标。' +
            '道路最多 40 条，from 和 to 逐字引用本图不同地点名，每对地点限一条，oneWay 为布尔值，km 为正数或 null，路名和类型未知用空字符串，没有明确道路时 edges 留空数组。',
        example:{name:'小镇',nodes:[
            {name:'车站',type:'建筑',x:0,y:0,description:'站台'},
            {name:'渡口',type:'港口',x:2,y:0,description:'码头'},
        ],edges:[{from:'车站',to:'渡口',name:'河堤路',type:'步道',oneWay:false,km:null}]},
        summary:value.maps.filter(m=>visible(value,m)).map(m=>m.name).join('、'),
    };
}
export function applyGeneration(value,data,{id,mode='add'}={}) {
    validate(value);
    check(mode==='add' && typeof id==='string' && /^[A-Za-z0-9_-]{1,100}$/u.test(id),'只支持新增独立地图，请检查标识。');
    check(shape(data,['name','nodes','edges']) && named(data.name) && list(data.nodes,12) && data.nodes.length &&
        list(data.edges,40),'独立地图需要图名、1 至 12 个地点和至多 40 条路。');
    check(!value.maps.some(m=>m.name.trim()===data.name.trim()),'已有同名地图，请核对后重试。');
    const m=sheet(id,data.name);
    for (const [i,p] of data.nodes.entries()) {
        check(shape(p,['name','type','x','y','description']),'生成地点只允许名称、类型、坐标和说明。');
        m.nodes.push({...point(id+'-p'+i,p.name,p.x,p.y),type:p.type,description:p.description});
    }
    const index=new Map(m.nodes.map(n=>[n.name,n.id]));
    for (const [i,e] of data.edges.entries()) {
        check(shape(e,['from','to','name','km','oneWay']) || shape(e,['from','to','name','type','km','oneWay']),'生成道路字段不符合要求。');
        m.edges.push({...road(id+'-e'+i,index.get(e.from),index.get(e.to)),name:e.name,type:e.type??'',km:e.km,oneWay:e.oneWay});
    }
    const next=structuredClone(value);next.maps.push(m);
    validate(next);return next;
}
