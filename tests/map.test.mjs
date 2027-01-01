import test from 'node:test';
import assert from 'node:assert/strict';
import * as map from '../apps/map/model.js';
import { project,snap,insertStop,arrange,reposition,paint,reverse } from '../apps/map/geometry.js';
import { parse,serialize,addTemplate,generateDraft,promptFor,diff } from '../apps/map/exchange.js';
import { travelCommands } from '../apps/map/panels.js';
import { fit } from '../apps/map/canvas.js';

function data() {
    let i=0;
    const value=map.empty(),m=map.sheet('map','小镇'),newId=()=>'test-'+(++i);
    value.maps.push(m);value.current='A';
    m.nodes.push(map.point('A','车站',0,0),map.point('B','广场',2,0),map.point('C','码头',2,2));
    for (const [from,to,km] of [['A','B',1.5],['B','C',2],['A','C',5]]) m.edges.push({...map.road(from+to,from,to),km});
    return {value,m,newId};
}
test('地图 · 联合生成只新增独立图，不借生成移动或覆盖地点',()=>{
    const {value}=data(), example=map.generationSpec(value).example;
    assert.throws(()=>map.applyGeneration(value,example,{id:'new'}),/同名/);
    example.name='东村';
    const next=map.applyGeneration(value,example,{id:'new'});
    assert.equal(next.current,'A');assert.deepEqual(next.maps[0],value.maps[0]);assert.equal(next.maps.length,2);
    assert.throws(()=>map.applyGeneration(value,example,{id:'new',mode:'update'}));
    example.nodes[0].id='override';assert.throws(()=>map.applyGeneration(value,example,{id:'new'}));
});
test('地图 · 空白、唯一标识、导入校验和有界数据',()=>{
    assert.equal(map.validate(map.empty()),true);
    const {value,m}=data();
    assert.deepEqual(parse(serialize(value)),value);
    assert.throws(()=>parse('{}'));
    assert.throws(()=>parse('{"format":"amin.map.v2","version":1,"value":{"maps":[]}}'));
    for (const alter of [
        a=>a.nodes.push(map.point('A','重复',1,0)),a=>a.nodes[0].x=2,a=>a.nodes[0].x=3.1,
        a=>a.edges.push(map.road('A0','A','A')),a=>a.edges.push(map.road('BA','B','A')),
        a=>a.edges[0].km=0,a=>a.edges[0].km=Infinity,a=>a.abc=4,a=>a.mode='__proto__',
        a=>a.nodes[1].name=a.nodes[0].name,a=>a.nodes[0].found=false,
        a=>a.edges[0].to='unknown',a=>a.nodes[2].description='a'.repeat(3001),
    ]) {
        const n=structuredClone(m);alter(n);assert.throws(()=>map.validate({...value,maps:[n]}));
    }
});
test('地图 · 搜索、位置、上下级入口和提醒不暴露隐藏地点',()=>{
    const {value,m}=data(), child={...map.sheet('child','秘密花园'),parent:m.id,gate:'B'};
    child.nodes.push(map.point('D','花房',1,1));value.maps.push(child);
    m.nodes[1].found=false;
    assert.deepEqual(map.search(value).map(n=>n.id),['A','C']);
    assert.deepEqual(map.search(value,'广场'),[]);
    assert.ok(!JSON.stringify([map.references(value),map.targets(value),map.describe(value)]).includes('花房'));
    assert.deepEqual(map.reminders(value),[]);
    value.remind=true;assert.deepEqual(map.reminders(value),map.references(value));
    m.nodes[1].found=true;
    assert.equal(map.search(value,'花房')[0].path,'小镇 / 广场 / 秘密花园 / 花房');
    assert.equal(map.validate(value),true);
    m.parent='child';assert.throws(()=>map.validate(value),/下级/);
    m.parent='';m.nodes.splice(1,1);m.edges=[];assert.throws(()=>map.validate(value),/入口/);
    child.parent='';child.gate='';assert.equal(map.validate(value),true);
});
test('地图 · 规划、单向、封路、未知距离、旧路线拒绝、联合命令',()=>{
    const {value,m}=data();
    const [best,alternate]=map.routes(value,'C');
    assert.deepEqual(best.names,['车站','广场','码头']);assert.equal(alternate.km,5);
    assert.equal(map.estimate(best,map.speedKmh(value.travel)),42);
    assert.equal(map.speedKmh({unit:'里/时',speed:6}),3);
    const dest=map.destinations(value)[1];
    assert.throws(()=>travelCommands(value,best,dest,'',44,''),/原因/);
    const commands=travelCommands(value,best,dest,'',44,'停留两分钟');
    assert.equal(commands[1].arg.minutes,44);assert.equal(commands[1].arg.to.id,'C');
    assert.equal(map.move(value,best).current,'C');assert.equal(value.current,'A');
    m.edges[0].oneWay=true;reverse(m.edges[0]);assert.equal(map.routes(value,'C').length,1);
    assert.throws(()=>map.move(value,best),/改变/);
    m.edges[2].blocked=true;assert.equal(map.routes(value,'C').length,0);
    reverse(m.edges[0]);m.edges[0].km=null;
    assert.equal(map.estimate(map.routes(value,'C')[0],5),null);
    m.nodes[1].found=false;assert.deepEqual(map.routes(value,'C'),[]);
});
test('地图 · 地形、行政区和投影与地点移动独立，固定与方向约束有效',()=>{
    const {m,value,newId}=data();
    m.regions.push({id:'P',name:'北境',parent:'',color:'#ffee00'},{id:'S',name:'南镇',parent:'P',color:'#abcdef'});
    const pos=[{x:0,y:0},{x:3,y:1}];paint(m,pos,{terrain:'forest',region:'S',note:'石碑'});
    paint(m,[pos[0]],{terrain:'plain'});
    assert.equal(map.currentLocation(value).region,'北境 / 南镇');
    assert.ok(map.references(value)[0].text.includes('平原'));
    const old=structuredClone(m.cells);
    for (const mode of Object.keys(map.modes)) {
        m.mode=mode;
        for (const p of pos) assert.deepEqual(snap(project(p,mode),mode),p);
        assert.ok(fit(m,m.nodes,320,220).z>0);
    }
    reposition(m,'A',{x:4,y:1},false,newId);assert.equal(m.edges.length,3);
    assert.deepEqual(m.cells,old);assert.equal(map.currentLocation(value).terrain,'');
    assert.throws(()=>reposition(m,'A',{x:2,y:0},false,newId));
    m.nodes[0].pinned=true;m.edges[0].direction='北';
    assert.throws(()=>reposition(m,'A',{x:3,y:2},true,newId));
    arrange(m);assert.equal(m.nodes[0].x,4);assert.ok(m.nodes[1].y<m.nodes[0].y);
    assert.deepEqual(m.cells,old);assert.equal(map.validate(value),true);
    m.regions[0].parent='S';assert.throws(()=>map.validate(value),/下级/);
});
test('地图 · 插入途经点保持路程和通行条件',()=>{
    for (const km of [null,1.1]) {
        const {value,m,newId}=data();
        Object.assign(m.edges[0],{km,oneWay:true,blocked:true});
        const stop=insertStop(m,'AB','桥头',newId);
        const parts=m.edges.filter(e=>[e.from,e.to].includes(stop));
        assert.ok(parts.every(e=>e.oneWay && e.blocked));
        if (km===null) assert.ok(parts.every(e=>e.km===null));
        else assert.equal(parts[0].km+parts[1].km,km);
        assert.equal(map.validate(value),true);
    }
});
test('地图 · 模板不覆盖、差异定位和联动拒绝过期目标',()=>{
    const {value,m}=data(), prefs=addTemplate({},'镇',value);
    assert.throws(()=>addTemplate(prefs,'镇 ',value));
    const edit={id:'current',before:'小镇 / 车站',after:'小镇 / 码头'};
    const next=map.applyTarget(value,edit);assert.equal(next.current,'C');
    assert.throws(()=>map.applyTarget(next,edit));
    value.locked=true;assert.throws(()=>map.applyTarget(value,edit));
    m.nodes[0].description='西门';
    assert.equal(map.mapText(value,t=>t+'外').maps[0].nodes[0].description,'西门外');
    assert.equal(m.nodes[0].description,'西门');assert.equal(prefs.templates[0].value.locked,false);
    assert.ok(diff(value,prefs.templates[0].value).some(row=>row.nodes==='A'));
    const stored=map.mapText(value,text=>text ? 0 : text);
    assert.deepEqual(map.mapText(stored,slot=>slot===0?'西门':slot),value);
});
test('地图 · AI 扩建不改原图，隐藏点不进请求，可替换或挂子图',()=>{
    const {value,m,newId}=data();m.nodes[1].found=false;
    const settings={mode:'expand',request:'沿江生成',scale:'城镇',detail:'标准',roads:true,distance:true};
    const prompt=promptFor(m,settings,'A',[{title:'来源',text:'江水'}],[{name:'旅人',text:'渡口'}]);
    assert.ok(!prompt.prompt.includes('广场'));assert.ok(prompt.prompt.includes('江水'));assert.ok(prompt.prompt.includes('渡口'));
    const raw={name:'港口',nodes:[{name:'桥',x:0,y:0}],edges:[{from:'车站',to:'桥',km:3}]};
    const next=generateDraft(value,m.id,'',settings,JSON.stringify(raw),newId);
    assert.equal(next.value.maps[0].nodes.length,4);assert.equal(m.nodes.length,3);
    raw.edges=[];assert.throws(()=>generateDraft(value,m.id,'',settings,JSON.stringify(raw),newId),/接上/);
    settings.mode='child';
    const child=generateDraft(value,m.id,'A',settings,JSON.stringify(raw),newId);
    assert.equal(child.value.maps[1].gate,'A');assert.equal(child.value.current,'A');
    settings.mode='replace';
    const replaced=generateDraft(value,m.id,'',settings,JSON.stringify(raw),newId);
    assert.equal(replaced.value.current,'');assert.equal(replaced.value.maps[0].nodes.length,1);
    assert.throws(()=>generateDraft(value,m.id,'',settings,'bad',newId));
    assert.equal(value.current,'A');
});
