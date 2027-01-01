import test from 'node:test';
import * as model from '../apps/scene/model.js';
import {emptyGraph,locate,content,encode,decode,apply} from '../services/progress/model.js';

test('场景首个长文本占用第 0 槽，切换候选重新解码仍可完整读取',()=>{
    const key='旅途',owner='amin.scene',models=new Map([[owner,{...model,schema:1}]]);
    let graph=emptyGraph(key);
    const branches=['a','b'].map((mark,i)=>{
        const path=[mark.repeat(64)],text=mark.repeat(256+i);
        const value=sample();
        value.places[0].description=text;
        graph=apply(graph,path,owner,models,{type:'edit',value,head:locate(graph,path).head});
        return {value,path};
    });
    assert.equal(graph.values[0].value.places[0].description,0);
    const {raw,meta}=encode(graph,key,models);
    const restored=decode(key,meta,raw,models);
    for(const {path,value} of branches)
        assert.deepEqual(content(restored,locate(restored,path).head,owner,model),value);
});
import assert from 'node:assert/strict';
import {mount} from './scene-harness.mjs';
import {mountEditor,extracted} from '../apps/scene/index.js';
import {generationSpec,applyGeneration} from '../apps/scene/model.js';
import {empty,place,validate,advance,enter,forecasts,stamp,toMinutes,dateAt,due,acceptEvent,travel,sceneChoices,
    references,reminders,targets,applyTarget,mapText} from '../apps/scene/model.js';
const view=(options={})=>mount('scene',mountEditor,empty(),options);
const sample=()=>({...empty(),clock:0,places:[place('p1','东门'),place('p2','车站')],current:'p1'});

test('场景生成仅处理场景文本，补缺不覆盖或移动，未批准的建议丢弃',async()=>{
    const before=sample();
    const data=generationSpec().example;
    const next=applyGeneration(before,data,{mode:'fill',targetId:'p1'});
    assert.equal(next.places[0].name,'东门');assert.equal(next.places[0].weather,data.weather);
    assert.equal(before.places[0].weather,'');
    assert.throws(()=>applyGeneration(before,{...data,share:true},{id:'p3'}));
    const d=view();
    d.host.generate=async()=>JSON.stringify(data);
    await d.click('generate');assert.equal(d.value.places[0].name,data.name);
    assert.equal(d.value.current,'');assert.equal(d.value.clock,null);assert.equal(d.questions.length,1);
    const declined=view({confirm:async()=>false});declined.host.generate=d.host.generate;
    await declined.click('generate');assert.equal(declined.changes.length,0);
});

test('公历世纪闰日、跨年、自定义月长与星期、上下限往返',()=>{
    const v=sample();
    for(const date of [[1,1,1,0,0],[2000,2,29,23,59],[1900,3,1,0,3],[99999,12,31,23,59]]){
        assert.deepEqual(dateAt(v.calendar,toMinutes(v.calendar,date)),date);
    }
    assert.throws(()=>toMinutes(v.calendar,[1900,2,29,0,0]));
    v.clock=toMinutes(v.calendar,[2000,12,31,23,56]);
    assert.match(stamp(advance(v,4)),/2001年1月1日 星期一 00:00/);
    v.calendar={months:[3,2],weekdays:['星','月'],offset:1,name:'星历'};
    v.clock=toMinutes(v.calendar,[1,2,2,23,59]);
    assert.match(stamp(advance(v,1)),/2年1月1日 星期星/);
    assert.throws(()=>advance({...v,clock:null},10),/先设置/);
    assert.throws(()=>advance(v,0));
    assert.throws(()=>validate({...v,extra:true}));
    assert.throws(()=>validate({...v,current:'lost'}));
});
test('跨周日程冲突、跨午夜持续、相邻不算重叠，日程不出现在正文',()=>{
    const v=sample();
    const first={id:'s1',person:'小梅',place:'p1',start:1380,end:120,days:[6],enabled:true};
    v.plans=[first,{...first,id:'s2',place:'p2',days:[0],start:60,end:180}];
    validate(v);
    assert.deepEqual(forecasts(v).map(s=>[s.conflict,s.active]),[[true,true],[true,false]]);
    assert.equal(forecasts(v)[1].wait,60);
    v.plans[1].start=120;
    assert.equal(forecasts(v)[0].conflict,false);
    v.places[0].share=true;
    assert.doesNotMatch(JSON.stringify(reminders(v)),/小梅/);
});
test('旅行记录地图引用和离场时刻、到期确认只写一次、回访保留原场景',()=>{
    const v=sample(),to={id:'n',mapId:'m',name:'车站'};
    v.events=[{id:'e',place:'p1',delay:30,note:'闸门已开',enabled:true}];
    const arrived=travel(v,{to,sceneId:'p2',minutes:30,route:{names:['东门','车站']},reason:'乘车'});
    assert.equal(arrived.current,'p2');assert.equal(arrived.places[0].left,0);assert.equal(v.clock,0);assert.equal(arrived.clock,30);
    assert.match(arrived.log[0].note,/乘车/);
    assert.equal(due(arrived).length,1);
    assert.ok(model.restoreNote(null,arrived).includes(due(arrived)[0].note));
    assert.equal(arrived.places[0].description,'');
    const accepted=acceptEvent(arrived,'e');
    assert.throws(()=>acceptEvent(accepted,'e'));
    assert.equal(enter(accepted,'p1').places[0].description,'闸门已开');
    assert.equal(travel(enter(accepted,'p1'),{to,minutes:1}).places.length,2);
    assert.equal(sceneChoices(arrived,{...to,id:'x'}).some(x=>x.id==='p2'),false);
    assert.throws(()=>travel(arrived,{to:{...to,id:'x'},sceneId:'p2',minutes:3}));
    const start=travel(empty(),{to,minutes:0});
    assert.equal(start.clock,null);assert.equal(start.places.length,1);
});
test('仅当前场景可建议修改，锁定、原值和提醒单独核对',()=>{
    const v=sample();
    assert.equal(reminders(v).length,0);assert.equal(references(v).length,3);
    v.shareClock=v.places[0].share=v.places[1].share=true;
    assert.equal(reminders(v).length,2);
    const t=targets(v).find(r=>r.id==='p1:weather'), edit={id:t.id,before:t.value,after:'下雨'};
    assert.equal(applyTarget(v,edit).places[0].weather,'下雨');
    assert.throws(()=>applyTarget(v,edit,{locked:['p1']}));
    assert.throws(()=>applyTarget(enter(v,'p2'),edit));
    assert.throws(()=>applyTarget(v,{...edit,before:'有风'}));
    assert.equal(mapText(v,s=>s+'!').places[0].id,'p1');
});
test('场景编辑、离开重访、推进撤销、历法预览和只读拦截',async()=>{
    const d=view();await d.click('add');d.fill('name','营地');d.fill('people','甲');d.fill('share',true);
    await d.click('enter');assert.equal(d.value.current,'');
    await d.click('enter');assert.equal(d.value.current,'scene1');
    await d.click('tab-clock');d.fill('date','2024-2-29 23:55');await d.click('set');
    const now=d.value.clock;await d.click('advance');assert.equal(d.value.clock,now+10);
    await d.click('undo');assert.equal(d.value.clock,now);
    await d.click('tab-settings');d.fill('months','31,30');d.fill('calendar','星历');await d.click('calendar-apply');
    assert.equal(d.value.calendar.name,'星历');assert.equal(d.questions.length,2);
    await d.click('tab-plans');await d.click('plan-add');d.fill('person-0','测试');d.fill('day-0-2',true);
    await d.click('tab-events');await d.click('event-add');d.fill('event-note-0','天色转暗');validate(d.value);
    const ro=view({readOnly:true});await ro.click('add');assert.equal(ro.changes.length,0);
    const old=d.el('event-add');d.dispose();await old.onclick();assert.equal(d.value.events.length,1);
});
test('手改和换候选使模型结果失效，正常提取只填表不推进',async()=>{
    const d=view(), result='{"date":[2027,1,1,0,15],"evidence":"元旦刚过零点十五分"}';
    assert.throws(()=>extracted('{"date":null,"evidence":"只知道晚上"}',d.value.calendar),/晚上/);
    await d.click('tab-clock');
    d.host.generate=async()=>result;await d.click('generate');assert.equal(d.value.clock,null);assert.match(d.el('date').value,/00:15/);
    for(const mode of ['edit','swipe','abort']){
        const gate=Promise.withResolvers();d.host.generate=()=>gate.promise;
        const waiting=d.click('generate');
        if(mode==='edit')d.fill('date','1-1-1 01:02');
        if(mode==='swipe')d.rows.at(-1).candidate='other';
        if(mode==='abort')d.controller.abort();
        gate.resolve(result);await waiting;
        if(mode!=='abort')assert.equal(d.el('date').value,'1-1-1 01:02');
        assert.equal(d.changes.length,0);
    }
});
