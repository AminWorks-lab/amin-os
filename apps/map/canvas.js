import { byId, xy } from './model.js';
import { project, snap } from './geometry.js';

const terrain = { plain:'#dce5b9', forest:'#9fc7a7', water:'#acd6df', mountain:'#cabda9',
    city:'#ecc4a6', sand:'#e9d39c', snow:'#ecf3f8' };
const clamp = z => Math.min(215, Math.max(.06,z));
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
function roadDistance(p,a,b) {
    const x = b.x-a.x, y = b.y-a.y;
    const t = Math.max(0,Math.min(1,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y || 1)));
    return distance(p,{x:a.x+x*t,y:a.y+y*t});
}
export function fit(m,items,width,height) {
    if (!items.length) return {x:0,y:0,z:74};
    const ps = items.map(p => project(p,m.mode)), xs = ps.map(p => p.x), ys = ps.map(p => p.y);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
    return { x:(left+right)/2,y:(top+bottom)/2,z:clamp(Math.min(96,(width-56)/(right-left+1),(height-68)/(bottom-top+1))) };
}
export function attachCanvas(canvas,{ m, current, selected, selectedEdge, camera, reveal, tool, route,
    active, onPoint, onRoad, onCell, onDrag, onPaint, selectCells, updateScale, paintCells }) {
    const w = canvas.ownerDocument.defaultView;
    const ctx = canvas.getContext('2d'), pointers = new Map();
    const nodes = m.nodes.filter(p => p.found || reveal), ids = new Set(nodes.map(p => p.id));
    const roads = m.edges.filter(e => ids.has(e.from) && ids.has(e.to));
    const cells = new Map(m.cells.map(c => [xy(c),c]));
    const regions = new Map(m.regions.map(r => [r.id,r]));
    const areas = new Map((m.areas??[]).map(a => [a.id,a]));
    let width,height,gesture,closed=false,frame,initialized=!!camera.z;
    const toScreen = p => ({x:(p.x-camera.x)*camera.z+width/2,y:(p.y-camera.y)*camera.z+height/2});
    const toWorld = p => ({x:(p.x-width/2)/camera.z+camera.x,y:(p.y-height/2)/camera.z+camera.y});
    const pos = p => toScreen(project(p,m.mode));
    const cell = p => snap(toWorld(p),m.mode);
    const eventPoint = e => { const box=canvas.getBoundingClientRect(); return {x:e.clientX-box.left,y:e.clientY-box.top}; };
    function zoom(factor,anchor={x:width/2,y:height/2}) {
        const before=toWorld(anchor);
        camera.z=clamp(camera.z*factor);
        const after=toWorld(anchor);
        camera.x+=before.x-after.x; camera.y+=before.y-after.y;
        request();
    }
    function request() {
        if (!frame && !closed) frame=w.requestAnimationFrame(() => {frame=0;if (!closed && active()) draw();});
    }
    function resize() {
        width = Math.max(100,canvas.clientWidth); height = Math.max(100,canvas.clientHeight);
        if (!initialized && canvas.clientWidth) {
            initialized=true;
            Object.assign(camera,fit(m,[...nodes,...m.cells],width,height));
        }
        if (!camera.z) return;
        const ratio=Math.min(2,w.devicePixelRatio||1);
        canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
        ctx.setTransform(ratio,0,0,ratio,0,0);request();
    }
    function line(x,y,a,b) {
        ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(a,b);ctx.stroke();
    }
    function circle(x,y,r,fill,stroke,size=1) {
        ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);
        if (fill) { ctx.fillStyle=fill;ctx.fill(); }
        if (stroke) {ctx.strokeStyle=stroke;ctx.lineWidth=size;ctx.stroke();}
    }
    function tile({x,y},data,highlight) {
        const z=camera.z;
        if (x<-z || y<-z || x>width+z || y>height+z) return;
        const color=regions.get(data?.region)?.color;
        ctx.beginPath();
        if (m.mode==='hex') {
            for (let i=0;i<6;i++) {
                const angle=(i+.5)*Math.PI/3;
                const a=x+z/Math.sqrt(3)*Math.cos(angle), b=y+z/Math.sqrt(3)*Math.sin(angle);
                if (i) ctx.lineTo(a,b);else ctx.moveTo(a,b);
            }
            ctx.closePath();
        } else ctx.rect(x-z/2,y-z/2,z,z);
        if (data?.terrain) {ctx.fillStyle=terrain[data.terrain];ctx.fill();}
        if (color) {ctx.fillStyle=color+'44';ctx.fill();}
        if (highlight) {ctx.fillStyle='#00866e30';ctx.fill();}
        ctx.strokeStyle=highlight?'#006b5d':color || '#51665328';ctx.lineWidth=highlight?2.5:color?1.5:.8;ctx.stroke();
        const stripe=areas.get(data?.area)?.color;
        if (stripe) {
            ctx.fillStyle=stripe;
            ctx.fillRect(x-z*.26,y+z*.26,z*.52,Math.min(7,z*.12));
        }
        if (z>48 && data?.terrain) {
            ctx.font='14px sans-serif';ctx.fillStyle='#37574799';ctx.textAlign='center';
            const mark={ water:'≈',mountain:'△',forest:'♠',city:'▥',plain:'⸙',snow:'❄',sand:'∴' };
            ctx.fillText(mark[data.terrain],x-z*.23,y-z*.17);
        }
        if (z>32 && data?.note) circle(x+z*.23,y-z*.22,3,'#946124');
    }
    function draw() {
        const z=camera.z;
        updateScale(z);
        ctx.fillStyle='#f4f2e6';ctx.fillRect(0,0,width,height);
        const selectedCells=new Set([...selectCells.keys(),...paintCells.keys()]);
        if (m.mode==='graph') {
            const stride=z * Math.max(1,Math.ceil(25/z)), zero=toScreen({x:0,y:0});
            ctx.fillStyle='#344c442c';
            for (let x=zero.x%stride;x<width;x+=stride) for (let y=zero.y%stride;y<height;y+=stride) ctx.fillRect(x-1,y-1,2,2);
        } else if (z>=14) {
            const center=snap(camera,m.mode);
            const rows=Math.ceil(height/z*.59)+2, cols=Math.ceil(width/z*.5)+2;
            for (let r=-rows;r<=rows;r++) for (let q=-cols;q<=cols;q++) {
                const p={x:center.x+q-(m.mode==='hex'?Math.round(r/2):0),y:center.y+r}, key=xy(p);
                tile(pos(p),cells.get(key),selectedCells.has(key));
            }
        } else for (const c of m.cells) tile(pos(c),c,selectedCells.has(xy(c)));
        const points=new Map(nodes.map(p => [p.id, gesture?.drag===p && gesture.moved ? pos(cell(gesture.last)) : pos(p)]));
        const labels=[], occupied=[];
        for (const e of roads) {
            const a=points.get(e.from),b=points.get(e.to), chosen=e.id===selectedEdge || route?.edges.includes(e.id);
            const color=e.blocked?'#ad4132':chosen?'#bd6815':'#597a70';
            ctx.strokeStyle='#fdfbf1';ctx.lineWidth=chosen?8:6;line(a.x,a.y,b.x,b.y);
            ctx.strokeStyle=color;ctx.lineWidth=chosen?4:2.5;
            if (e.blocked) ctx.setLineDash([5,5]);
            line(a.x,a.y,b.x,b.y);ctx.setLineDash([]);
            const x=(a.x+b.x)/2,y=(a.y+b.y)/2;
            if (e.oneWay || e.blocked) {
                ctx.save();ctx.translate(x,y);ctx.rotate(Math.atan2(b.y-a.y,b.x-a.x));
                ctx.lineWidth=3;line(-4,-5,3,0);line(-4,5,3,0);
                if (e.blocked) {line(-5,-5,5,5);line(-5,5,5,-5);}
                ctx.restore();
            }
            if (z>30 && distance(a,b)>76) labels.push({x,y,text:[e.name,e.type,e.km!==null?e.km+' km':''].filter(Boolean).join(' '),color});
        }
        const radius=Math.max(3,Math.min(10,z*.21));
        const ordered=[...nodes].sort((a,b) => Number(a.id===selected || a.id===current)-Number(b.id===selected || b.id===current));
        for (const p of ordered) {
            const {x,y}=points.get(p.id);
            const here=p.id===current, focus=p.id===selected;
            if (here) circle(x,y,radius+9,'#ce6f1930','#b35d17',1.7);
            if (focus) circle(x,y,radius+5,'#fffdf8','#08695e',2);
            circle(x,y,radius,p.found ? here?'#ba5513':'#185e55':'#858987','#fffef6',2);
            if (p.pinned) {ctx.fillStyle='white';ctx.fillRect(x-2,y-2,4,4);}
            else circle(x,y,2,'#fff');
            occupied.push([x-radius-2,y-radius-2,x+radius+2,y+radius+2]);
        }
        function label(x,y,raw,color,place,important) {
            if (!raw || x<-20 || x>width+20 || y<-20 || y>height+20) return;
            const text=Array.from(raw).length>13 ? Array.from(raw).slice(0,12).join('')+'…':raw;
            ctx.font=place?'600 13px sans-serif':'11px sans-serif';
            const half=ctx.measureText(text).width/2+5,h=place?10:8;
            const choices=place?[[0,radius+15],[0,-radius-15],[radius+half+5,0],[-radius-half-5,0]]:[[0,-13],[0,14]];
            for (let i=0;i<choices.length;i++) {
                const cx=Math.min(width-half,Math.max(half,x+choices[i][0])),cy=y+choices[i][1];
                if (cy<h || cy>height-h) continue;
                if (occupied.some(([l,t,r,b]) => cx+half>l && cx-half<r && cy+h>t && cy-h<b) && !(important && i===choices.length-1)) continue;
                occupied.push([cx-half,cy-h,cx+half,cy+h]);
                ctx.fillStyle=place?'#fffef5ef':'#f8f6edde';ctx.fillRect(cx-half,cy-h,2*half,2*h);
                ctx.textAlign='center';ctx.fillStyle=color;ctx.fillText(text,cx,cy+4);break;
            }
        }
        for (const p of ordered.reverse()) {
            const a=points.get(p.id),important=p.id===current || p.id===selected;
            if (z>=20 || important) label(a.x,a.y,p.name,p.id===current?'#99460d':'#153f38',true,important);
        }
        for (const l of labels) label(l.x,l.y,l.text,l.color,false,false);
        ctx.fillStyle='#25453c';ctx.font='bold 11px sans-serif';ctx.textAlign='center';ctx.fillText('N',width-20,20);
        ctx.beginPath();ctx.moveTo(width-20,24);ctx.lineTo(width-25,40);ctx.lineTo(width-20,36);ctx.lineTo(width-15,40);ctx.fill();
    }
    function hit(p) {
        let best, score=Math.min(21,Math.max(7,camera.z*.45));
        for (const n of nodes) {
            const d=distance(p,pos(n));
            if (d<score) {score=d;best=n;}
        }
        return best;
    }
    function pinch() {
        const [a,b]=pointers.values();
        return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,distance(a,b))};
    }
    function sample(p) {
        const target=cell(p);
        if (paintCells.size < 500) paintCells.set(xy(target),target);
    }
    canvas.onpointerdown=e => {
        if (!active() || e.button !== 0 || pointers.size>=2) return;
        canvas.setPointerCapture(e.pointerId);
        const p=eventPoint(e);pointers.set(e.pointerId,p);
        if (pointers.size===2) {paintCells.clear();gesture={pinch:pinch()};return;}
        const n=hit(p);
        gesture={start:p,last:p,node:n,drag:tool==='drag' && !n?.pinned ? n:null,paint:['paint','multi','erase'].includes(tool)};
        if (gesture.paint) {sample(p);request();}
    };
    canvas.onpointermove=e => {
        if (!pointers.has(e.pointerId) || !active()) return;
        const p=eventPoint(e);pointers.set(e.pointerId,p);
        if (gesture.pinch) {
            if (pointers.size<2) return;
            const old=gesture.pinch,next=pinch();
            zoom(next.d/old.d,old);
            camera.x+=(old.x-next.x)/camera.z;camera.y+=(old.y-next.y)/camera.z;
            gesture.pinch=next;
        } else {
            if (distance(p,gesture.start)>4) gesture.moved=true;
            if (gesture.paint) {
                const steps=Math.min(200,Math.ceil(distance(p,gesture.last)/camera.z*2));
                for (let i=1;i<=steps;i++) sample({x:gesture.last.x+(p.x-gesture.last.x)*i/steps,y:gesture.last.y+(p.y-gesture.last.y)*i/steps});
            } else if (gesture.moved && !gesture.drag) {
                camera.x+=(gesture.last.x-p.x)/camera.z;camera.y+=(gesture.last.y-p.y)/camera.z;
            }
            gesture.last=p;
        }
        request();
    };
    canvas.onpointerup=e => {
        if (!pointers.delete(e.pointerId) || !active()) return;
        const g=gesture,p=eventPoint(e);
        if (!pointers.size) gesture=null;
        if (g.pinch) {request();return;}
        if (g.paint) {const entries=[...paintCells.values()];paintCells.clear();onPaint(entries);}
        else if (g.drag && g.moved) onDrag(g.drag,cell(p));
        else if (!g.moved) {
            if (g.node) onPoint(g.node);
            else {
                const edge=roads.find(e => roadDistance(p,pos(byId(nodes,e.from)),pos(byId(nodes,e.to)))<8);
                if (edge && tool!=='add') onRoad(edge);else onCell(cell(p));
            }
        }
        request();
    };
    canvas.onpointercancel=() => { pointers.clear();paintCells.clear();gesture=null;request(); };
    canvas.onwheel=e => {e.preventDefault();zoom(Math.exp(-Math.sign(e.deltaY)*.18),eventPoint(e));};
    canvas.onkeydown=e => {
        const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
        if (delta) {camera.x+=delta[0]*40/camera.z; camera.y+=delta[1]*40/camera.z;request();}
        else if (e.key==='+' || e.key==='=') zoom(1.25);else if (e.key==='-') zoom(.8);else return;
        e.preventDefault();
    };
    const observer = w.ResizeObserver && new w.ResizeObserver(resize);
    observer?.observe(canvas);resize();
    return {zoom,refresh:request,center:() => snap(camera,m.mode),fit:() => {Object.assign(camera,fit(m,[...nodes,...m.cells],width,height));request();},
        close() {closed=true;observer?.disconnect();if (frame) w.cancelAnimationFrame(frame);paintCells.clear();}};
}
