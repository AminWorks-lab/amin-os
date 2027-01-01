import { byId, xy, check, road, point, directions } from './model.js';

// Axial coordinates are shared across projections; land always stays on its cell.
export function project(p,mode) {
    if (mode === 'hex') return { x:p.x + p.y / 2, y:p.y * Math.sqrt(3)/2 };
    return { x:p.x, y:p.y };
}
export function snap(p,mode) {
    if (mode !== 'hex') return { x:Math.round(p.x), y:Math.round(p.y) };
    const r = p.y * 2 / Math.sqrt(3), q = p.x - r / 2, s = -q - r;
    let x = Math.round(q), y = Math.round(r);
    const z = Math.round(s), dx = Math.abs(x-q), dy = Math.abs(y-r), dz = Math.abs(z-s);
    if (dx > dy && dx > dz) x = -z-y;
    else if (dy > dz) y = -z-x;
    return { x,y };
}
export function vacancy(m,center,except) {
    const occupied = new Set(m.nodes.filter(n => n.id !== except).map(xy));
    const inside = (x,y) => Math.abs(x)<=999 && Math.abs(y)<=999 && !occupied.has(x + ',' + y);
    const x = Math.max(-999, Math.min(999, Math.round(center.x))), y = Math.max(-999,Math.min(999,Math.round(center.y)));
    for (let i=0; i<50; i++) for (let j=-i; j<=i; j++) {
        for (const [dx,dy] of [[i,j],[-i,j],[j,i],[j,-i]]) {
            if (inside(x+dx,y+dy)) return {x:x+dx,y:y+dy};
        }
    }
    throw Error('附近没有空格。');
}
const opposite = d => d ? directions[(directions.indexOf(d)+3)%8 + 1] : '';
export function reverse(e) {
    [e.from,e.to] = [e.to,e.from];
    e.direction = opposite(e.direction);
}
export function insertStop(m,id,name,newId) {
    const e = byId(m.edges,id), a = byId(m.nodes,e.from), b = byId(m.nodes,e.to);
    const c = vacancy(m,{ x:(a.x+b.x)/2, y:(a.y+b.y)/2 });
    const stop = point(newId(),name,c.x,c.y), second = { ...e,id:newId(),from:stop.id };
    if (e.km !== null) {
        e.km /= 2;
        second.km -= e.km;
    }
    e.to = stop.id;
    m.nodes.push(stop); m.edges.push(second);
    return stop.id;
}
export function reposition(m,id,pos,reconnect,newId) {
    const p = byId(m.nodes,id);
    check(!p.pinned,'请先取消固定地点。');
    check(!m.nodes.some(n => n.id !== id && xy(pos) === xy(n)), '这里已有地点，请移至空格。');
    p.x = pos.x; p.y = pos.y;
    if (reconnect) {
        const c = project(p,m.mode);
        const nearby = m.nodes.filter(n => {
            const q = project(n,m.mode);
            return n !== p && n.found && Math.hypot(q.x-c.x,q.y-c.y) <= 1.42;
        });
        m.edges = m.edges.filter(e => ![e.from,e.to].includes(id) || nearby.some(n => [e.from,e.to].includes(n.id)));
        for (const n of nearby) if (!m.edges.some(e => [e.from,e.to].includes(id) && [e.from,e.to].includes(n.id))) {
            m.edges.push(road(newId(),id,n.id));
        }
    }
}
export function arrange(m) {
    const fixed = m.nodes.filter(n => n.pinned), placed = new Set(fixed.map(n => n.id));
    const queue = [...fixed], points = new Map(m.nodes.map(p => [p.id,p]));
    function put(p,pos) {
        Object.assign(p,vacancy({nodes:fixed},pos));
        fixed.push(p); queue.push(p); placed.add(p.id);
    }
    while (placed.size < m.nodes.length) {
        if (!queue.length) put(m.nodes.find(n => !placed.has(n.id)),{x:0,y:0});
        const p = queue.shift();
        let slot=0;
        for (const e of m.edges) {
            if (e.from !== p.id && e.to !== p.id) continue;
            const forward = e.from === p.id, next = points.get(forward ? e.to : e.from);
            if (placed.has(next.id)) continue;
            const direction = forward ? e.direction : opposite(e.direction);
            const index = direction ? directions.indexOf(direction)-1 : (2 + slot++ * 3)%8;
            const theta = Math.PI * index/4;
            put(next,snap({x:project(p,m.mode).x + 2*Math.sin(theta), y:project(p,m.mode).y - 2*Math.cos(theta)},m.mode));
        }
    }
}
export function paint(m,positions,brush) {
    const cells = new Map(m.cells.map(c => [xy(c),c]));
    for (const {x,y} of positions) {
        const key = xy({x,y});
        if (brush === null) cells.delete(key);
        else {
            const next = {x,y,terrain:'',region:'',note:'',...cells.get(key),...brush};
            if (next.terrain || next.region || next.area || next.note) cells.set(key,next);
            else cells.delete(key);
        }
    }
    m.cells = [...cells.values()];
}

export function removeArea(m,id) {
    check(byId(m.areas??[],id),'区域已移除。');
    m.areas=m.areas.filter(a=>a.id!==id);
    m.cells=m.cells.filter(c=>{
        if (c.area!==id) return true;
        delete c.area;
        return c.terrain || c.note || c.region;
    });
}
