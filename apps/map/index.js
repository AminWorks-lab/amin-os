import { validate, byId, point, road, sheet, search, ancestors, modes, currentLocation,
    summary, visible, adjacent, xy, check, terrains, directions, location, plannedDestination } from './model.js';
import { project, vacancy, arrange, reposition, reverse, insertStop, paint, removeArea } from './geometry.js';
import { readViews, saveView } from './views.js';
import { attachCanvas } from './canvas.js';
import { style } from './style.js';
import { harbor } from './sample.js';
import { diff } from './exchange.js';
import { showTravel, showLibrary, showGeneration } from './panels.js';

export function mountEditor(root, options) {
    const { value, change, signal, confirm, notice, readOnly, newId } = options;
    if (signal?.aborted) return () => {};
    const saved = structuredClone(options.saved ?? value);
    const doc = root.ownerDocument, marked = new Map(), undo = [];
    const {cameras,selections}=readViews(value,readOnly ? null : options.preferences?.read()?.value);
    let mapId = currentLocation(value)?.mapId || value.maps[0]?.id || '';
    let closed = false, revision = 0, drawing, selected = selections.get(mapId) ?? value.current, edge = '', mode = 'places';
    let tool = 'pan', reveal = false, reconnect = false, tile, savedView = false, brush = {terrain:'forest'};
    let side, left, display, m, p, e, camera, route, pending, tx, screen=0, lastInput;
    const ai = { mode:'expand',scale:'城镇', detail:'标准',request:'',roads:true,distance:true,count:'0' };
    const template = { name:'' };
    const travel = {to:'',id:'',minutes:'',reason:'',sceneId:''};
    const editable = () => !readOnly && !savedView;
    const active = () => !closed && !signal?.aborted && root.contains(page) && root.isConnected !== false;
    function el(parent,tag,cls='',text='',id='') {
        const node=doc.createElement(tag);
        if (cls) node.className=cls;
        if (id) node.dataset.testid='map-'+id;
        if (text) node.textContent=text;
        parent.append(node);return node;
    }
    const page=el(root,'div','am-map','','editor');
    el(page,'style','',style);
    const body=el(page,'div','mp-col');
    const row=(parent,cls='')=>el(parent,'div','mp-row '+cls);
    const note=(parent,text)=>el(parent,'p','mp-muted',text);
    const title=(parent,text)=>el(parent,'h3','',text);
    function run(fn) {
        if (!active()) return;
        const fail=err=>{if (active()) notice(err?.message || '操作未完成。',true);};
        try {const promise=fn();promise?.catch?.(fail);} catch(err) {fail(err);}
    }
    function button(parent,text,id,fn,cls='',pressed) {
        const b=el(parent,'button',cls,text,id); b.type='button';
        if (pressed !== undefined) b.setAttribute('aria-pressed',String(pressed));
        b.onclick=()=>{if (page.contains(b) && !b.disabled) run(fn);};
        return b;
    }
    function field(parent,label,id,v,onInput,kind='text') {
        const wrap=el(parent,'label','mp-field mp-flex',label);
        const input=el(wrap,kind==='area'?'textarea':'input','','',id);
        if (kind!=='area') input.type=kind;
        if (kind==='text') input.maxLength=80;
        if (kind==='area') input.maxLength=3000;
        input.value=v??'';
        input.oninput=()=>{if (page.contains(input)) run(()=>onInput(input.value,input));};
        return input;
    }
    function select(parent,label,id,v,items,fn) {
        const wrap=el(parent,'label','mp-field mp-flex',label);
        const node=el(wrap,'select','','',id);
        for (const [key,name] of items) el(node,'option','',name).value=key;
        node.value=v;node.onchange=()=>{if (page.contains(node)) run(()=>fn(node.value));};
        return node;
    }
    function toggle(parent,text,id,state,fn) {
        const label=el(parent,'label','mp-toggle'), box=el(label,'input','','',id);
        box.type='checkbox';box.checked=state;el(label,'span','',text);
        box.onchange=()=>{if (page.contains(box)) run(()=>fn(box.checked));};
        return box;
    }
    const list=items=>items.map(n=>[n.id,n.name]);
    function guard() {
        const epoch=revision, drawId=screen;
        return ()=>check(active() && epoch===revision && drawId===screen && editable(),'地图或画面已变化，请重试。');
    }
    async function ask(title,description,action,preview='',dangerous=true) {
        const verify=guard();
        if (await confirm({title,description,preview,accept:'确认',dangerous})) {verify();action();}
    }
    function remember(snapshot) {
        undo.push(snapshot);
        if (undo.length>15) undo.shift();
    }
    function mutate(fn,after) {
        if (!editable() || !active()) return;
        const before=structuredClone(value);
        try {
            fn();
            validate(value);
        } catch (error) {
            Object.assign(value,before);draw();throw error;
        }
        lastInput=null;revision++;tx=null;
        remember(before);change(value);after?.();draw();
    }
    function bind(parent,label,id,obj,key,kind='text',convert=x=>x) {
        // Keep the live field and caret while typing. Invalid input never replaces
        // the last valid value, even if the host immediately saves the draft.
        const input=field(parent,label,id,obj[key],(text,node)=>{
            if (!editable()) return;
            const had=Object.hasOwn(obj,key),prior=obj[key], before=lastInput===node?null:structuredClone(value);
            try {
                obj[key]=convert(text);validate(value);
            } catch(err) {
                if (had) obj[key]=prior;else delete obj[key];
                node.setCustomValidity(err.message);node.setAttribute('aria-invalid','true');
                notice(err.message+' 当前仍保留上次有效值。',true);return;
            }
            node.setCustomValidity('');node.removeAttribute('aria-invalid');
            if (before) remember(before);
            lastInput=node;revision++;tx=null;change(value);
            const back=body.querySelector('[data-testid="map-undo"]');
            if (back) back.disabled=false;
            const locationLabel=body.querySelector('[data-testid="map-current"]');
            if (locationLabel) locationLabel.textContent=summary(value);
            if (drawing) drawing.refresh();
        },kind);
        input.onblur=()=>{if (input.validationMessage) {input.value=obj[key]??'';input.setCustomValidity('');input.removeAttribute('aria-invalid');}};
        return input;
    }
    function focus(n) {
        const dest=display.maps.find(g=>byId(g.nodes,n.id));
        if (!dest) return;
        const c=cameras.get(dest.id)??{};
        Object.assign(c,project(n,dest.mode),{z:Math.max(c.z||0,72)});cameras.set(dest.id,c);
        mapId=dest.id;selected=n.id;edge='';tile=null;tool='pan';mode='places';marked.clear();draw();
    }
    function navigate(id) {
        mapId=id;selected=selections.get(id)??'';edge='';tile=null;tool='pan';marked.clear();mode='places';draw();
    }
    function replace(next,id) {
        mutate(()=>Object.assign(value,structuredClone(next)),()=>{
            mapId=id??currentLocation(next)?.mapId??next.maps[0]?.id;
            selected=next.current;edge='';mode='places';tool='pan';marked.clear();cameras.clear();selections.clear();tile=null;reveal=false;
        });
    }
    function create(parent='',gate='') {
        const next={...sheet(newId(),'新地图 '+(value.maps.length+1)),parent,gate};
        mutate(()=>value.maps.push(next),()=>{mapId=next.id;selected='';edge='';mode='maps';tool='pan';marked.clear();tile=null;});
    }
    function unique(prefix) {
        let i=m.nodes.length+1;
        while (m.nodes.some(n=>n.name.trim()===prefix+i)) i++;
        return prefix+i;
    }
    function addPoint(place) {
        const n=point(newId(),unique('地点 '),place.x,place.y);
        mutate(()=>m.nodes.push(n),()=>{selected=n.id;edge='';tool='pan';mode='places';tile=null;});
        const node=body.querySelector('[data-testid="map-node-name"]');node?.focus();node?.select();
    }
    function link(to) {
        check(p,'请先选起点。');
        const r=road(newId(),p.id,to);
        mutate(()=>m.edges.push(r),()=>{edge=r.id;tool='pan';mode='places';});
    }
    function planTo(id) {
        Object.assign(travel,{to:id,id:'',minutes:'',reason:'',sceneId:''});
        tx=null;
    }
    function inspect(n) {
        if (tool==='link' && p) return link(n.id);
        selected=n.id;edge='';tile=null;
        if (mode==='travel' && n.id!==display.current) {
            planTo(n.id);
        }
        else if (mode!=='ai') mode='places';
        draw();
    }
    function inspectRoad(r) {edge=r.id;selected=r.from;tile=null;mode='places';tool='pan';draw();}
    function chooseTool(next) {tool=tool===next?'pan':next;draw();}
    function canvasView() {
        const box=el(left,'div','mp-surface');
        const canvas=el(box,'canvas','','','canvas');
        canvas.tabIndex=0;canvas.setAttribute('aria-label',m.name+'，方向键平移，加减键缩放。也可使用下方地点列表。');
        const scale=el(box,'span','mp-scale'), tools=row(box,'mp-zoom');
        button(tools,'−','out',()=>drawing.zoom(.8)).setAttribute('aria-label','缩小');
        button(tools,'＋','in',()=>drawing.zoom(1.25)).setAttribute('aria-label','放大');
        button(tools,'全图','fit',()=>drawing.fit());
        drawing=attachCanvas(canvas,{m,current:display.current,selected,selectedEdge:edge,camera,reveal,tool,route,
            active,onPoint:n=>run(()=>inspect(n)),onRoad:r=>run(()=>inspectRoad(r)),
            onCell:pos=>run(()=>{
                if (tool==='add') return addPoint(pos);
                selected='';edge='';tile=pos;
                if (mode!=='land') mode='places';
                draw();
            }),
            onDrag:(n,pos)=>run(()=>{
                const move=()=>mutate(()=>reposition(m,n.id,pos,reconnect,newId),()=>{selected=n.id;edge='';});
                if (reconnect) return ask('按新位置重新连线？','将移除原有远路，在相邻地点间补上未知距离的道路。',move);
                move();
            }),
            onPaint:positions=>run(()=>{
                if (tool==='multi') {
                    for (const pos of positions) {
                        if (marked.has(xy(pos))) marked.delete(xy(pos));else marked.set(xy(pos),pos);
                    }
                    draw();
                } else mutate(()=>paint(m,positions,tool==='erase'?null:brush));
            }),
            selectCells:marked,paintCells:new Map(),updateScale:z=>{scale.textContent=Math.round(z/74*100)+'% · '+modes[m.mode];},
        });
        if (editable() && mode==='places') {
            const bar=row(left);
            for (const [key,name] of [['pan','浏览'],['add','点图新增'],['drag','移动地点'],['link','连线']]) {
                button(bar,name,'tool-'+key,()=>chooseTool(key),'',tool===key).disabled=key==='link'&&!p;
            }
            if (tool==='drag') toggle(bar,'靠近重连','reconnect',reconnect,v=>{reconnect=v;});
            if (tool==='add') note(left,'点空白处新建地点，自动吸附至最近的空格坐标。');
            if (tool==='link') note(left,'起点为“'+p.name+'”，点另一个地点连接道路。');
            if (tool==='drag') note(left,'拖动未固定的地点。地形与地块说明保留在原地。');
        }
        if (m.nodes.length) {
            const entries=m.nodes.filter(n=>n.found||reveal);
            select(left,'图内定位','jump',selected,[['','选择地点'],...list(entries)],id=>{if (id) focus(byId(m.nodes,id));});
        }
    }

    function places() {
        const edit=editable();
        if (e) {
            title(side,'道路');
            const a=byId(m.nodes,e.from),b=byId(m.nodes,e.to);
            const ends=row(side);
            button(ends,a.name,'from',()=>focus(a));
            el(ends,'span','',e.oneWay?'→':'↔');
            button(ends,b.name,'to',()=>focus(b));
            if (!edit) {
                note(side,[e.name,e.type,e.direction,e.blocked?'封路':'通行',e.km===null?'距离未知':e.km+' km'].filter(Boolean).join(' · '));return;
            }
            bind(side,'路名','edge-name',e,'name');
            bind(side,'道路类型','edge-type',e,'type').placeholder='如山道、航线、铁路';
            bind(side,'距离（km，可留空）','km',e,'km','text',x=>x.trim()?Number(x):null).inputMode='decimal';
            select(side,'排布方向（从起点看）','direction',e.direction,directions.map(d=>[d,d||'自动']),v=>mutate(()=>{e.direction=v;}));
            const opts=row(side);
            toggle(opts,'单向','oneway',e.oneWay,v=>mutate(()=>{e.oneWay=v;}));
            toggle(opts,'封路','blocked',e.blocked,v=>mutate(()=>{e.blocked=v;}));
            button(opts,'反向','reverse',()=>mutate(()=>reverse(e)));
            button(side,'插入途经点 · 路程平分','insert',()=>mutate(()=>{
                const id=insertStop(m,e.id,unique('途经点 '),newId);selected=id;edge='';
            }));
            button(side,'断开道路','cut',()=>ask('断开道路？','仅删除这条路，保留两端地点。',()=>mutate(()=>{
                m.edges=m.edges.filter(n=>n!==e);edge='';
            })),'danger-text');return;
        }
        if (!p) {
            title(side,tile?'地块 '+xy(tile):m.name);
            if (tile) {
                const c=m.cells.find(cell=>xy(cell)===xy(tile));
                if (c) note(side,[terrains[c.terrain],byId(m.regions,c.region)?.name,byId(m.areas??[],c.area)?.name,c.note].filter(Boolean).join(' · '));
            }
            note(side,m.nodes.filter(n=>n.found).length+' 个已发现地点 · 拖动画面平移，滚轮或双指缩放。');
            if (edit) button(side,'新增地点','add-node',()=>addPoint(tile??vacancy(m,drawing.center())),'primary');
            for (const s of display.maps.filter(n=>n.parent===m.id && !n.gate)) button(side,'进入 '+s.name,'child-'+s.id,()=>navigate(s.id));
            return;
        }
        const info=location(display,m,p);
        title(side,p.id===display.current?'当前位置':'查看地点');
        note(side,[info.path,info.region,info.area,info.terrain].filter(Boolean).join(' · '));
        if (edit) {
            const bar=row(side);
            if (p.found && p.id!==display.current) {
                if (m.nodes.some(x=>x.id===display.current)) button(bar,'规划行程','plan',()=>{planTo(p.id);switchTab('travel');},'primary');
                button(bar,'标为当前位置','mark',()=>mutate(()=>{value.current=p.id;}));
            }
            if (p.id===display.current) button(bar,'取消定位','unmark',()=>mutate(()=>{value.current='';}));
            if (bar.children.length) note(side,'标记位置不推进时间。');
            bind(side,'地点名称','node-name',p,'name');
            bind(side,'类型','type',p,'type');
            bind(side,'说明','description',p,'description','area');
            const flags=row(side);
            toggle(flags,'已发现','found',p.found,v=>mutate(()=>{p.found=v;},()=>{if(!v) reveal=true;}));
            toggle(flags,'固定位置','pinned',p.pinned,v=>mutate(()=>{p.pinned=v;}));
            if (!p.pinned) {
                const coords=row(side);
                let x=p.x,y=p.y;
                field(coords,'横坐标','x',x,v=>{x=v;});field(coords,'纵坐标','y',y,v=>{y=v;});
                button(coords,'移至坐标','move',()=>mutate(()=>{
                    check(String(x).trim() && String(y).trim(),'坐标不能为空。');
                    reposition(m,p.id,{x:Number(x),y:Number(y)},false,newId);
                }));
            }
        } else el(side,'p','mp-info',[p.type,p.description].filter(Boolean).join('\n'));
        const tileInfo=m.cells.find(c=>xy(c)===xy(p));
        if (tileInfo?.note) note(side,'地块 · '+tileInfo.note);
        for (const s of display.maps.filter(n=>n.parent===m.id && n.gate===p.id)) button(side,'进入 '+s.name,'child-'+s.id,()=>navigate(s.id));
        title(side,'相邻道路');
        const related=adjacent(m,p.id).filter(r=>r.point.found || reveal);
        if (!related.length) note(side,'暂时没有相邻道路。');
        for (const {point:n,edge:r,allowed} of related) {
            const line=row(side);
            button(line,(r.blocked?'封路 ':r.oneWay?allowed?'可去 → ':'仅来 ← ':'↔ ')+n.name,'near-'+n.id,()=>focus(n));
            if (p.id===display.current && allowed && !r.blocked && n.found) {
                button(line,'规划到此处','plan-near-'+n.id,()=>{planTo(n.id);switchTab('travel');},'quiet');
            }
            button(line,[r.name||'道路',r.type,r.km===null?'未知':r.km+' km'].filter(Boolean).join(' · '),'road-'+r.id,()=>inspectRoad(r),'quiet');
        }
        if (edit) {
            const targets=m.nodes.filter(n=>n!==p && (n.found||reveal) && !related.some(r=>r.point===n));
            if (targets.length) select(side,'连向','connect','',[['','选择终点'],...list(targets)],v=>{if(v) link(v);});
            button(side,'新建入口子图','spawn',()=>create(m.id,p.id));
            button(side,'删除地点','delete-point',()=>{
                check(!display.maps.some(n=>n.gate===p.id),'请先改挂或解绑此入口的子图。');
                return ask('删除“'+p.name+'”？','关联的 '+adjacent(m,p.id).length+' 条路也会删除，原有地块保留。',()=>mutate(()=>{
                    m.nodes=m.nodes.filter(n=>n!==p);m.edges=m.edges.filter(r=>r.from!==p.id&&r.to!==p.id);
                    if (value.current===p.id) value.current='';selected='';tool='pan';
                }));
            },'danger-text');
        }
    }
    function maps() {
        title(side,'图层与入口');
        if (!editable()) return;
        bind(side,'图名','sheet-name',m,'name');
        if (options.preferences) {
            button(side,'记住本图视野','remember-view',async()=>{
                const verify=guard(), stored=options.preferences.read();
                await options.preferences.write(saveView(stored.value,m,camera,selected),stored.version);
                verify();notice('已记住本图的缩放、中心和已发现地点选择。当前位置不变。');
            });
            note(side,'本次浏览自动记住各图视野。手动记住后，下次打开本图也会恢复。');
        }
        select(side,'切换投影','projection',m.mode,Object.entries(modes),v=>mutate(()=>{m.mode=v;},()=>cameras.delete(mapId)));
        toggle(side,'编辑时显示未发现地点','reveal',reveal,v=>{reveal=v;draw();});
        button(side,'按方向自动排布','arrange',()=>mutate(()=>arrange(m),()=>cameras.delete(mapId)));
        const parents=value.maps.filter(n=>!ancestors(value.maps,n).includes(m));
        select(side,'上级地图','parent',m.parent,[['','独立地图'],...list(parents)],v=>mutate(()=>{m.parent=v;m.gate='';}));
        if (m.parent) select(side,'上级入口','gate',m.gate,[['','整张父图'],...list(byId(value.maps,m.parent).nodes)],v=>mutate(()=>{m.gate=v;}));
        button(side,'新建整图下的子图','spawn-map',()=>create(m.id));
        if (m.parent) button(side,'解绑并保留此图','detach',()=>mutate(()=>{m.parent='';m.gate='';}));
        button(side,'删除本图','delete-map',()=>ask('删除“'+m.name+'”？','本图地点与道路将移除，下级地图改为独立地图。',()=>mutate(()=>{
            if (byId(m.nodes,value.current)) value.current='';
            for (const n of value.maps) if (n.parent===m.id) {n.parent='';n.gate='';}
            value.maps=value.maps.filter(n=>n!==m);
        },()=>{mapId='';selected='';mode='places';})),'danger-text');
    }
    function land() {
        title(side,'地块、区域与行政区');
        if (!editable()) return;
        select(side,'投影','land-mode',m.mode,Object.entries(modes),v=>mutate(()=>{m.mode=v;},()=>{tool='pan';cameras.delete(mapId);}));
        if (m.mode==='graph') {note(side,'请切换到方格或六边形再涂绘。地点和道路都会保留。');return;}
        const bar=row(side);
        for (const [k,name] of [['paint','画笔'],['multi','多选'],['erase','擦除']]) button(bar,name,k,()=>chooseTool(k),'',tool===k);
        const keep='*';
        select(side,'地形','terrain',brush.terrain??keep,[[keep,'保留'],['','清除'],...Object.entries(terrains)],v=>{
            if (v===keep) delete brush.terrain;else brush.terrain=v;
        });
        const regionLabel=r=>ancestors(m.regions,r).map(n=>n.name).join(' / ');
        select(side,'行政归属','region',brush.region??keep,[[keep,'保留'],['','清除'],...m.regions.map(r=>[r.id,regionLabel(r)])],v=>{
            if (v===keep) delete brush.region;else brush.region=v;
        });
        select(side,'独立区域','area',brush.area??keep,[[keep,'保留'],['','清除'],...list(m.areas??[])],v=>{
            if (v===keep) delete brush.area;else brush.area=v;
        });
        toggle(side,'同时修改地块说明','brush-note',brush.note!==undefined,v=>{if (v) brush.note='';else delete brush.note;draw();});
        if (brush.note!==undefined) field(side,'地块说明（留空清除）','note',brush.note,v=>{brush.note=v;},'area');
        note(side,'单指拖动涂绘，双指移动或缩放。多选时再次划过可取消选中。');
        if (marked.size) {
            button(side,'应用到 '+marked.size+' 格','apply-cells',()=>mutate(()=>paint(m,marked.values(),brush),()=>marked.clear()),'primary');
            button(side,'取消选择','clear-cells',()=>{marked.clear();draw();});
        }
        button(side,'新增独立区域','new-area',()=>mutate(()=>{
            const areas = m.areas ??= [];
            areas.push({id:newId(),name:'区域 '+(areas.length+1),color:'#8652a4'});
        }));
        note(side,'行政区用地块底色表示，独立区域用色条表示，可跨行政区。只改区域时请把地形设为保留。');
        for (const a of m.areas??[]) {
            const box=el(side,'details','mp-pane');
            el(box,'summary','',a.name);
            const fields=el(box,'div','mp-col');
            bind(fields,'区域名称','area-name-'+a.id,a,'name');
            bind(fields,'色条','area-color-'+a.id,a,'color','color');
            button(fields,'移除独立区域','remove-area-'+a.id,()=>ask('移除独立区域？','清除该区域的标记，保留地形、行政区和说明。',()=>mutate(()=>{
                removeArea(m,a.id);
                if (brush.area===a.id) delete brush.area;
            })),'danger-text');
        }
        button(side,'新增行政区','new-region',()=>mutate(()=>m.regions.push({id:newId(),parent:'',name:'行政区 '+(m.regions.length+1),color:'#5c9278'})));
        for (const r of m.regions) {
            const box=el(side,'details','mp-pane');
            el(box,'summary','',regionLabel(r));
            const fields=el(box,'div','mp-col');
            bind(fields,'名称','region-name-'+r.id,r,'name');
            bind(fields,'颜色','color-'+r.id,r,'color','color');
            select(fields,'上级','region-parent-'+r.id,r.parent,[['','顶级'],...list(m.regions.filter(n=>!ancestors(m.regions,n).includes(r)))],v=>mutate(()=>{r.parent=v;}));
            button(fields,'移除行政区','remove-region-'+r.id,()=>ask('移除行政区？','下级行政区及所属地块将转交上级，独立区域不变。',()=>mutate(()=>{
                for (const c of m.cells) if (c.region===r.id) c.region=r.parent;
                for (const n of m.regions) if (n.parent===r.id) n.parent=r.parent;
                m.regions=m.regions.filter(n=>n!==r);
                if (brush.region===r.id) delete brush.region;
            })),'danger-text');
        }
    }

    function switchTab(name) {
        mode=name;tool='pan';edge='';marked.clear();tx=null;draw();
    }
    // These modes share a live canvas. Keep the tab strip mounted while the
    // canvas redraws, including when a route or a direct link changes modes.
    let nav, layout, selecting=false;
    function mapTabs(hasMap) {
        const tabs = !hasMap ? (editable() ? [['places','起步'],['files','文件']] : []) :
            editable() ? [['places','地点'],['maps','图层'],['land','地块'],['travel','行程'],['ai','制图'],['files','文件']] :
                [['places','地点'],['travel','行程']];
        const next = tabs.map(([key])=>key).join(',');
        if (layout !== next) {
            const initial = layout === undefined;
            nav?.dispose?.();
            layout = next;
            nav = tabs.length ? options.pages?.(page, {
                prefix:'map', label:'地图工具', initial:mode,
                tabs:tabs.map(([key,label])=>({key,label,panel:body})),
                onChange(key) { if (!selecting && active()) switchTab(key); },
            }) : null;
            if (initial && nav && !options.focusId && !options.shortcut) mode=nav.current;
        }
        if (!tabs.some(([key])=>key===mode)) mode='places';
        if (nav) {
            selecting=true;
            try { nav.select(mode); } finally { selecting=false; }
            const current=nav.bar?.querySelector?.('[aria-selected="true"]');
            if (current?.id) body.setAttribute('aria-labelledby',current.id);
        } else if (tabs.length) {
            const bar=row(body,'mp-band');
            bar.dataset.testid='map-tabs';
            for (const [key,label] of tabs) button(bar,label,'tab-'+key,()=>switchTab(key),'',mode===key);
        }
    }
    function draw() {
        if (!active()) return;
        pending?.abort();pending=null;
        screen++;
        drawing?.close();drawing=null;lastInput=null;
        body.replaceChildren();
        display=savedView?saved:value;
        if (!editable()) reveal=false;
        const sheets=display.maps.filter(s=>reveal || visible(display,s));
        mapTabs(sheets.length>0);
        m=byId(sheets,mapId)??sheets[0];mapId=m?.id;
        if (mode==='travel' && display.current) {
            m=display.maps.find(s=>byId(s.nodes,display.current))??m;mapId=m?.id;
        }
        p=byId(m?.nodes??[],selected);
        if (!p || (!reveal && !p.found)) {selected='';p=null;if (tool==='link') tool='pan';}
        if (m && !savedView && mode!=='travel') selections.set(m.id,selected);
        e=byId(m?.edges??[],edge);
        if (e && !reveal && (!byId(m.nodes,e.from).found || !byId(m.nodes,e.to).found)) e=null;
        if (!e) edge='';
        if (brush.region && !byId(m?.regions??[],brush.region)) delete brush.region;
        if (brush.area && !byId(m?.areas??[],brush.area)) delete brush.area;
        const head=row(body,'mp-head'), loc=el(head,'div','mp-flex');
        el(loc,'small','',readOnly?'历史位置':savedView?'已存位置':'当前位置');
        el(loc,'strong','',summary(display),'current');
        const here=currentLocation(display);
        if (here) button(head,'定位','locate',()=>focus(byId(byId(display.maps,here.mapId).nodes,here.id)));
        if (!readOnly) {
            button(head,savedView?'回到草稿':'查看已存','baseline',()=>{savedView=!savedView;mode='places';tool='pan';marked.clear();draw();});
            if (editable()) button(head,'撤回一步','undo',()=>{
                const next=undo.pop();if (!next) return;
                Object.assign(value,next);revision++;tx=null;marked.clear();tool='pan';change(value);draw();
            }).disabled=!undo.length;
        }
        const showCanvas = m && mode!=='files';
        if (showCanvas) {
            const top=row(body);
            select(top,'地图','sheet',m.id,sheets.map(s=>[s.id,'　'.repeat(ancestors(display.maps,s).length-1)+s.name]),navigate);
            const path=ancestors(display.maps,m);
            const crumb=path.length>1?row(body):null;
            if (crumb) for (const s of path) {
                if (s.gate) {
                    const entry=byId(byId(display.maps,s.parent).nodes,s.gate);
                    button(crumb,entry.name,'gate-'+s.id,()=>focus(entry),'quiet');
                }
                button(crumb,s.name,'view-'+s.id,()=>navigate(s.id),'quiet',s===m);
            }
            const results=el(body,'div','mp-results');
            results.hidden=true;
            const query=field(top,'查找已发现地点','search','',q=>{
                results.replaceChildren();
                results.hidden=!q.trim();
                if (!q.trim()) return;
                const hits=search(display,q);
                if (!hits.length) note(results,'没有匹配的已发现地点。');
                for (const hit of hits.slice(0,50)) button(results,hit.path,'hit-'+hit.id,()=>focus(byId(byId(display.maps,hit.mapId).nodes,hit.id)));
                if (hits.length>50) note(results,'请缩小范围，当前显示前 50 项。');
            });
            query.placeholder='地点、地形、行政区、独立区域';
            if (editable()) button(top,'＋ 新图','create',()=>create());
        }
        const grid=el(body,'div',showCanvas?'mp-pair':'mp-col');
        if (showCanvas) left=el(grid,'div','mp-sticky');
        side=el(grid,'div','mp-col mp-pane');
        route=null;
        const context={options,page,side,value:display,m,p,newId,saved,el,button,row,field,select,toggle,note,title,guard,
            ask,draw,mutate,replace,bind,editable,active,travel,ai,template,run,
            setRoute:r=>{route=r;},setTx:v=>{tx=v;},tx,
            setPending:v=>{pending=v;},stop:()=>{pending?.abort();pending=null;}};
        if (showCanvas) {
            camera=cameras.get(m.id)??{};cameras.set(m.id,camera);
            if (mode==='travel') showTravel(context);
            canvasView();
        }
        if (mode==='files' && editable()) showLibrary(context);
        else if (!m) {
            side.classList.add('mp-intro');
            title(side,'从第一个地点开始');
            note(side,editable()?'创建地图，点选空白处添加地点，再把它标为当前位置。也可以从模板或二代文件载入。':'这个进度还没有地图。');
            if (editable()) button(side,'新建并添加起点','start',()=>{
                const start=sheet(newId(),'我的地图'), origin=point(newId(),'起点',0,0);
                start.nodes.push(origin);
                mutate(()=>{value.maps.push(start);value.current=origin.id;},()=>{mapId=start.id;selected=origin.id;mode='places';});
            },'primary');
            if (editable()) button(side,'新建空白地图','create',()=>create());
            if (editable()) button(side,'试用沿海驿路 · 含港区子图','sample',()=>replace(harbor(newId)));
        } else if (mode==='places') places();
        else if (mode==='maps') maps();
        else if (mode==='land') land();
        else if (mode==='ai') showGeneration(context);
        if (editable() && m && mode==='maps') {
            const settings=row(side);
            toggle(settings,'将当前位置加入正文提醒','remind',value.remind,v=>mutate(()=>{value.remind=v;}));
            toggle(settings,'锁定联动位置与路网修改','lock',value.locked,v=>mutate(()=>{value.locked=v;}));
        }
        if (editable() && m && mode!=='files') {
            const info=el(body,'details','');
            el(info,'summary','','草稿变更 · 点选定位');
            info.ontoggle=()=>{
                if (!info.open || !page.contains(info)) return;
                info.querySelector('div')?.remove();
                const items=diff(value,saved), area=el(info,'div','mp-results');
                if (!items.length) note(area,'与已存地图相同。');
                for (const item of items) button(area,item.label,'',()=>{
                    const target=value.maps.find(s=>s.id===item.map || byId(s.nodes,item.nodes));
                    if (!target) return;
                    if (item.nodes && byId(target.nodes,item.nodes)) {
                        reveal=true;return focus(byId(target.nodes,item.nodes));
                    }
                    mapId=target.id;reveal=true;mode=item.regions||item.areas?'land':'places';edge=item.edges||'';selected='';tool='pan';draw();
                }).disabled=!item.map&&!item.nodes;
            };
        }
    }
    function dispose() {
        closed=true;pending?.abort();drawing?.close();nav?.dispose?.();signal?.removeEventListener('abort',dispose);
    }
    signal?.addEventListener('abort',dispose,{once:true});
    if (!readOnly && !options.focusId && options.shortcut?.id === 'travel') {
        options.assertActive?.();
        mode = 'travel';
        if (JSON.stringify(saved) !== JSON.stringify(value)) {
            notice?.('当前地图有未保存修改，请先核对地图，再手动选择目的地。');
        } else {
            travel.to = plannedDestination(value, options.shortcut);
            if (!travel.to) notice?.('未能在当前地图确定唯一目的地，请核对当前位置并手动选择。');
        }
    }
    if (options.focusId && options.focusId !== 'map:overview') {
        let found = false;
        for (const map of value.maps) {
            if (!visible(value, map)) continue;
            const id = options.focusId;
            const road = map.edges.find(r => 'road:' + r.id === id && byId(map.nodes,r.to)?.found);
            const target = map.nodes.find(n => n.found && (road ? n.id === road.from :
                id === 'current' ? n.id === value.current : 'place:' + n.id === id));
            if (!target) continue;
            mapId = map.id;
            selected = target.id;
            edge = road?.id || '';
            cameras.set(mapId, { ...project(target,map.mode), z: Math.max(cameras.get(mapId)?.z || 0,72) });
            found = true;
            break;
        }
        if (!found) notice?.('该条目在当前地图已不可见，已打开地图首页。');
    }
    draw();return dispose;
}
