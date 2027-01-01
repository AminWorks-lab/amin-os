import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, prefs } from './characters-dom.mjs';
import { catalog } from '../catalog.js';
import { mountEditor as characters } from '../apps/characters/index.js';
import { person, shortcutSource as characterSource } from '../apps/characters/model.js';
import { mountEditor as scene } from '../apps/scene/index.js';
import { empty as places, place, shortcutSource as sceneSource } from '../apps/scene/model.js';
import { mountEditor as inventory } from '../apps/inventory/index.js';
import { empty as bag } from '../apps/inventory/model.js';
import { mountEditor as relationships } from '../apps/relationships/index.js';
import { empty as graph } from '../apps/relationships/model.js';
import { mountEditor as journal } from '../apps/journal/index.js';
import { empty as records } from '../apps/journal/model.js';
import { mountEditor as map } from '../apps/map/index.js';
import { harbor } from '../apps/map/sample.js';
import { destinations, plannedDestination } from '../apps/map/model.js';

const name = '温岚';
const locations = () => ({...places(),places:[place('s','小镇'),place('h','港口')],current:'s'});
const options = id => ({shortcut:{id,name},preferences:prefs(),host:{}});
test('新建操作交给能接收的应用，姓名和地点投影不含私人字段',()=>{
    for(const [id, app] of Object.entries({plan:'scene',memory:'journal',relationship:'relationships',item:'inventory',account:'inventory',travel:'map'})){
        const targets=catalog.filter(({manifest:m})=>m.shortcutTargets?.includes(id));
        assert.deepEqual(targets.map(t=>t.manifest.id),['amin.'+app]);
    }
    assert.deepEqual(characterSource({people:[{...person('p',name),identity:'秘密'}]},'p'),{name});
    const v=locations();
    Object.assign(v.places[0],{description:'私人笔记',nodeId:'x',mapId:'y'});
    assert.deepEqual(sceneSource(v,'s'),{name:'小镇',nodeId:'x',mapId:'y'});
    assert.equal(sceneSource(v,'missing'),null);
});

test('人物卡和场景只展示可用入口，改名或切换后旧入口失效',async()=>{
    const calls=[];
    const shortcuts={
        list:kind=>[{id:kind==='person'?'plan':'travel',label:'新建'}],
        open:(id,source,check)=>calls.push({id,source,check}),
    };
    const people={people:[person('p',name),person('q','甲')]};
    const ui=fixture('characters',characters,people,{shortcuts,preferences:prefs()});
    assert.equal(ui.find('shortcut-memory'),undefined);
    await ui.click('shortcut-plan');
    assert.equal(calls[0].source,'p');
    ui.fill('select','q');
    assert.throws(calls[0].check);
    ui.fill('name','改名');
    await ui.click('shortcut-plan');
    assert.equal(calls.length,1);
    const s=fixture('scene',scene,locations(),{shortcuts});
    await s.click('shortcut-travel');
    assert.equal(calls[1].source,'s');
    s.fill('place','h');
    assert.throws(calls[1].check);
    assert.equal(s.changes.length,0);
    assert.equal(fixture('scene',scene,locations(),{shortcuts,readOnly:true}).find('shortcut-travel'),undefined);
});

test('关系、物品、账户只填表，保留已有草稿且可取消',async()=>{
    const rel=fixture('relationships',relationships,graph(),options('relationship'));
    assert.equal(rel.get('from').value,name);
    assert.equal(rel.value.nodes.length,0);
    assert.equal(rel.changes.length,0);
    for(const id of ['account','item']){
        const value={...bag(),accounts:[{id:'a',owner:'甲',name:'备用',balance:0,unit:'元',locked:false}]};
        const before=structuredClone(value);
        const ui=fixture('inventory',inventory,value,{...options(id),saved:bag()});
        assert.equal(ui.get(id==='item'?'owner':'account-owner').value,name);
        if(id==='item')await ui.click('create-cancel');
        else assert.equal(ui.get('add-account').parentNode.open,true);
        assert.deepEqual(ui.value,before);
        assert.equal(ui.changes.length,0);
    }
});

test('记忆和日程须在目标页点新增，预填只用一次，查阅历史不预填',async()=>{
    for(const [key,mount,value,id,add] of [
        ['scene',scene,locations(),'plan','plan-add'],['journal',journal,records(),'memory','add-memory'],
    ]){
        const ui=fixture(key,mount,value,options(id));
        assert.ok(ui.get(add).textContent.includes(name));
        assert.equal(ui.changes.length,0);
        await ui.click(add);
        assert.equal((value.plans??value.records)[0].person,name);
        assert.equal(ui.get(add).textContent.includes(name),false);
        const history=fixture(key,mount,key==='scene'?locations():records(),{...options(id),readOnly:true});
        assert.ok(!history.root.textContent.includes(name));
    }
});

test('有绑定按地图与节点定位，失效不回退同名，未绑定只接受唯一已发现的同图目的地',()=>{
    let index=0;
    const value=harbor(()=>String(++index)), [a,b]=destinations(value);
    const target={name:b.name,nodeId:a.id,mapId:a.mapId};
    assert.equal(plannedDestination(value,target),a.id);
    assert.equal(plannedDestination(value,{...target,mapId:'missing'}),'');
    assert.equal(plannedDestination(value,{name:b.name}),b.id);
    const nodes=value.maps.find(m=>m.id===a.mapId).nodes;
    nodes.find(n=>n.id===a.id).name=b.name;
    assert.equal(plannedDestination(value,{name:b.name}),'');
    nodes.find(n=>n.id===a.id).found=false;
    assert.equal(plannedDestination(value,target),'');
});

test('规划行程直接打开地图行程页，不改变位置或提交旅行',()=>{
    let index=0;
    const value=harbor(()=>String(++index)), [a]=destinations(value), before=structuredClone(value);
    const ui=fixture('map',(root,options)=>{
        const doc=root.ownerDocument,create=doc.createElement.bind(doc);
        doc.defaultView={requestAnimationFrame:()=>1,cancelAnimationFrame(){}};
        doc.createElement=tag=>Object.assign(create(tag),{getContext:()=>({})});
        return map(root,options);
    },value,{shortcut:{id:'travel',name:a.name,mapId:a.mapId,nodeId:a.id}});
    assert.equal(ui.get('destination').value,a.id);
    assert.equal(ui.changes.length,0);
    assert.deepEqual(value,before);
    ui.dispose();
});
