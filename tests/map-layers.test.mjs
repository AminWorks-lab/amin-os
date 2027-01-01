import test from 'node:test';
import assert from 'node:assert/strict';
import * as map from '../apps/map/model.js';
import { harbor } from '../apps/map/sample.js';
import { readViews, saveView } from '../apps/map/views.js';
import { parse,serialize,diff,promptFor } from '../apps/map/exchange.js';
import { insertStop,paint,removeArea } from '../apps/map/geometry.js';

function fixture() {
    let n=0;
    const id=()=>String(++n), atlas=harbor(id);
    // Keep the v1 file shape exactly as it was before optional types and areas.
    for (const sheet of atlas.maps) {
        delete sheet.areas;
        for (const edge of sheet.edges) delete edge.type;
        for (const c of sheet.cells) delete c.area;
    }
    return {id,atlas,m:atlas.maps[0],child:atlas.maps[1]};
}

test('地图 · 旧格式原样往返，新增道路类型在插点、导出和制图时保留，隐藏路名不泄露',()=>{
    const {atlas,m,id}=fixture(), baseline=structuredClone(atlas);
    assert.deepEqual(parse(serialize(atlas)),baseline);
    const e=m.edges[0];
    e.type='轻轨线';
    const stop=insertStop(m,e.id,'中途站',id);
    const tracks=m.edges.filter(edge=>[edge.from,edge.to].includes(stop));
    assert.equal(tracks.length,2);
    assert.ok(tracks.every(edge=>edge.type==='轻轨线'));
    assert.match(map.describe(atlas),/轻轨线/);
    assert.deepEqual(parse(serialize(atlas)),atlas);
    assert.ok(diff(atlas,baseline).some(x=>x.edges===e.id));
    m.nodes.find(p=>p.id===stop).found=false;
    assert.doesNotMatch(map.describe(atlas),/轻轨线/);
    const settings={mode:'expand',request:'新增',scale:'城镇',detail:'标准',roads:true,distance:true};
    assert.doesNotMatch(promptFor(m,settings,'',[],[]).prompt,/轻轨线/);
    for (const bad of [null,42,'A\nB','字'.repeat(81)]) {
        e.type=bad;
        assert.throws(()=>map.validate(atlas),/类型/);
    }
});

test('地图 · 独立区域横跨行政区，地块单独着色、搜索、清除、导入和归属校验',()=>{
    const {atlas,m}=fixture(), original=structuredClone(atlas);
    const town=m.nodes[0], forest=m.nodes[1], region=map.currentLocation(atlas).region;
    m.areas=[{id:'a',name:'潮间带',color:'#ffaa66'}];
    paint(m,[town,forest],{area:'a'});
    assert.equal(map.validate(atlas),true);
    assert.equal(map.currentLocation(atlas).region,region);
    assert.equal(map.currentLocation(atlas).area,'潮间带');
    assert.equal(map.search(atlas,'潮间带').length,2);
    assert.notEqual(map.search(atlas,'潮间带')[0].region,map.search(atlas,'潮间带')[1].region);
    assert.equal(diff(atlas,original).filter(x=>x.areas==='a').length,1);
    assert.deepEqual(parse(serialize(atlas)),atlas);
    paint(m,[forest],{area:''});
    assert.equal(map.search(atlas,'潮间带').length,1);
    paint(m,[{x:55,y:55}],{area:'a'});
    assert.equal(m.cells.length,original.maps[0].cells.length+1);
    const x=structuredClone(atlas);
    x.maps[0].areas[0].id=m.regions[0].id;
    assert.throws(()=>map.validate(x),/重复/);
    x.maps[0].areas=[];
    assert.throws(()=>map.validate(x),/归属/);
    removeArea(m,'a');
    assert.equal(m.cells.length,original.maps[0].cells.length);
    assert.equal(map.currentLocation(atlas).area,'');
    assert.equal(map.currentLocation(atlas).region,region);
    assert.equal(map.validate(atlas),true);
});

test('地图 · 分图视野和选点只保存在偏好，不新增定位，隐藏入口或投影变化跳过旧视野',()=>{
    const {atlas,m,child}=fixture(), original=structuredClone(atlas);
    const parentView={x:1,y:2,z:40},childView={x:-1,y:-2,z:60};
    let prefs=saveView({templates:[{name:'模板'}]},m,parentView,m.nodes[3].id);
    prefs=saveView(prefs,child,childView,child.nodes[1].id);
    assert.equal(prefs.templates[0].name,'模板');
    const {cameras,selections}=readViews(atlas,prefs);
    assert.deepEqual(cameras.get(m.id),parentView);
    assert.deepEqual(cameras.get(child.id),childView);
    assert.equal(selections.get(m.id),m.nodes[3].id);
    assert.equal(selections.get(child.id),child.nodes[1].id);
    assert.deepEqual(atlas,original);
    assert.equal(atlas.current,m.nodes[0].id);
    assert.throws(()=>saveView(prefs,m,{...parentView,z:NaN},''),/视野/);
    m.nodes[3].found=false;
    assert.equal(readViews(atlas,prefs).cameras.has(child.id),false);
    assert.equal(readViews(atlas,prefs).selections.get(m.id),'');
    m.mode='graph';
    assert.equal(readViews(atlas,prefs).cameras.size,0);
});
