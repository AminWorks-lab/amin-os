import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/map/index.js';
import { harbor } from '../apps/map/sample.js';
import { validate,currentLocation } from '../apps/map/model.js';

function surface() {
    const ctx=new Proxy({measureText:s=>({width:s.length*12})},{get:(obj,k)=>obj[k]??(()=>{})});
    const frames=new Map();
    let n=0;
    const doc={
        defaultView:{ requestAnimationFrame(fn){ frames.set(++n,fn); return n; }, cancelAnimationFrame(id){ frames.delete(id); } },
        createElement(tag) {
            return {
                tag,ownerDocument:doc,dataset:{},children:[],clientWidth:360,clientHeight:300,
                setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},setCustomValidity(v){this.validationMessage=v;},
                append(el){this.children.push(el);},replaceChildren(){this.children=[];},
                contains(el){return this===el || this.children.some(c=>c.contains(el));},
                querySelector(query){
                    if (query==='[data-testid="'+this.dataset.testid+'"]') return this;
                    for (const child of this.children) { const hit=child.querySelector(query); if (hit) return hit; }
                },
                getContext(){return ctx;},setPointerCapture(){},getBoundingClientRect(){return {left:0,top:0};},
            };
        },
    };
    const root=doc.createElement('root');
    function get(id){
        const el=root.querySelector('[data-testid="map-'+id+'"]');
        assert.ok(el,id);
        return el;
    }
    function draw(){const jobs=[...frames.values()];frames.clear();for(const fn of jobs)fn();}
    return {root,get,draw,click:id=>get(id).onclick(),input(id,next){
        const node=get(id);
        node.value=next;
        (node.onchange??node.oninput)();
    }};
}

test('地图编辑器 · 选择另一张图再返回保留视野和选点，编辑道路与区域不移动位置',async()=>{
    const {root,draw,get,click,input}=surface();
    let uid=0,prefs={},version=0,writes=0;
    const newId=()=>String(++uid), value=harbor(newId), [m,child]=value.maps, messages=[];
    const initial=value.current;
    for(const s of value.maps) {
        delete s.areas;
        for(const road of s.edges) delete road.type;
    }
    const options={newId,value,change:data=>{validate(data);writes++;},confirm:async()=>true,
        notice:(message,error)=>{if(error)messages.push(message);},preferences:{
            read:()=>({value:prefs,version}),async write(v,old){assert.equal(old,version);prefs=v;return {version:++version};}
        }};
    const stop=mountEditor(root,options);
    draw();
    input('jump',m.nodes[1].id);
    click('in');
    input('sheet',child.id);
    input('jump',child.nodes[1].id);
    input('sheet',m.id);
    assert.equal(get('jump').value,m.nodes[1].id);
    click('tab-maps');
    click('remember-view');
    await Promise.resolve();
    assert.equal(prefs.views[0].selected,m.nodes[1].id);
    assert.equal(writes,0);
    stop();
    root.replaceChildren();
    const close=mountEditor(root,options);
    assert.equal(get('jump').value,m.nodes[1].id);
    click('road-'+m.edges[0].id);
    input('edge-type','沿海铁路');
    assert.equal(m.edges[0].type,'沿海铁路');
    input('jump',initial);
    click('tab-land');
    click('new-area');
    const key=m.areas[0].id;
    input('area-name-'+key,'潮间带');
    input('terrain','*');
    input('area',key);
    click('paint');
    const canvas=get('canvas'), e={button:0,pointerId:1,clientX:180,clientY:150};
    canvas.onpointerdown(e);canvas.onpointerup(e);
    draw();
    const here=currentLocation(value);
    assert.equal(here.id,initial);
    assert.equal(here.area,'潮间带');
    assert.equal(here.terrain,'城镇');
    assert.match(here.region,/松湾镇/);
    click('remove-area-'+key);
    await Promise.resolve();
    assert.equal(currentLocation(value).area,'');
    assert.equal(currentLocation(value).region,here.region);
    assert.deepEqual(messages,[]);
    assert.equal(value.current,initial);
    close();
});

test('桌面定位已发现地点和道路，不切实际位置、不揭开隐藏子图',()=>{
    let n=0;
    const value=harbor(()=>String(++n)), [main,child]=value.maps;
    const current=value.current;
    function open(focusId) {
        const page=surface(), notices=[];
        const close=mountEditor(page.root,{value,focusId,change:()=>assert.fail('定位不应修改草稿'),
            notice:text=>notices.push(text),newId:()=>String(++n)});
        return {...page,notices,close};
    }
    const place=open('place:'+child.nodes[0].id);
    assert.equal(place.get('jump').value,child.nodes[0].id);
    assert.equal(place.get('sheet').value,child.id);
    place.close();
    const road=open('road:'+main.edges[0].id);
    assert.equal(road.get('edge-name').value,main.edges[0].name);
    road.close();
    main.nodes.find(p=>p.id===child.gate).found=false;
    const stale=open('place:'+child.nodes[0].id);
    assert.equal(stale.get('sheet').value,main.id);
    assert.match(stale.notices[0],/不可见/);
    assert.equal(value.current,current);
    stale.close();
});
