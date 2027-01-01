import test from 'node:test';
import assert from 'node:assert/strict';
import * as effects from '../apps/effects/model.js';
import { definition } from '../apps/effects/library.js';
import * as scene from '../apps/scene/model.js';
import * as map from '../apps/map/model.js';
import { harbor } from '../apps/map/sample.js';
import { travelExpiry, travelCommands, showTravel } from '../apps/map/panels.js';
import { transaction } from '../services/progress/batch.js';

function fixture() {
    const initial = effects.advance(effects.empty(),0);
    let value = initial;
    for (const [id,minutes] of [['arrival',20],['past',9],['start',10],['later',21],['paused',15],['ended',16],['during',11],['forever',null]]) {
        const skill = { ...definition(id), name:id, original:'不可见原文', scope:'不可见范围',
            rule:'不可见规则', duration:minutes ? String(minutes) : '' };
        const use = { ...effects.activation(skill), user:'不可见使用者', target:'不可见目标', locked:false };
        value = effects.launch(value,skill,use,id+'-secret',{interval:2,delta:'-5',scale:false,app:'amin.status',target:'secret'});
    }
    value = effects.maintain(value,'paused-secret','pause');
    value = effects.maintain(value,'ended-secret','end');
    let i=0;
    const atlas=harbor(()=>String(++i)), clock={...scene.empty(),clock:10};
    const entries=new Map([['amin.effects',{value,model:effects}],['amin.scene',{value:clock,model:scene}],['amin.map',{value:atlas,model:map}]]);
    let submitted;
    const tx=transaction({source:'amin.map',frame:{entries,check(){},verify(){},submit(task){submitted=task;return true;}},
        list:[...entries.keys()].map(id=>({id,name:id})),assertActive(){}});
    return {value,atlas,tx,clock,getSubmitted:()=>submitted};
}

test('地图 · 旅程到期投影只包含在途生效记录的名称与分钟，拒绝越界查询',async()=>{
    const {value,atlas,tx,getSubmitted}=fixture();
    const original=structuredClone(value);
    assert.deepEqual(effects.expiring(value,{from:10,to:20}),[{name:'during',until:11},{name:'arrival',until:20}]);
    assert.deepEqual(travelExpiry(tx,10),[{name:'during',after:1},{name:'arrival',after:10}]);
    assert.ok(tx.owners.every(o=>!o.targets.length));
    assert.throws(()=>tx.query('amin.effects','pending',20),{code:'DENIED'});
    for (const arg of [{from:5,to:10},{from:10,to:10},{from:10,to:52560011},{from:10,to:10.1}])
        assert.throws(()=>tx.query('amin.effects','expiring',arg),{code:'TRAVEL'});
    assert.throws(()=>effects.expiring(effects.advance(value,11),{from:10,to:20}),/时钟/);
    assert.equal(getSubmitted(),undefined);
    const to=map.destinations(atlas).find(p=>p.name==='东港');
    const route=map.routes(atlas,to.id)[0];
    await tx.commit(travelCommands(atlas,route,to,'',10,''),'测试旅行');
    const task=getSubmitted();
    assert.deepEqual(Object.keys(task.values).sort(),['amin.map','amin.scene']);
    assert.equal(task.values['amin.scene'].clock,20);
    assert.deepEqual(value,original);
    assert.ok(effects.pending(value,20).length);
    assert.throws(()=>travelExpiry(tx,10),{code:'EXPIRED'});
});

test('地图 · 未装能力不查询，未知时钟不推算，改时长清掉旧预览',()=>{
    const {tx,atlas,clock}=fixture();
    assert.equal(travelExpiry({assertActive(){},owners:[],query(){assert.fail();}},20),null);
    clock.clock=null;
    assert.throws(()=>travelExpiry(tx,10),/时钟/);
    clock.clock=10;
    const to=map.destinations(atlas).find(p=>p.name==='东港');
    const route=map.routes(atlas,to.id)[0], buttons={},fields={}, messages=[];
    let reads=0;
    const next={...tx,query(...args){reads++; return tx.query(...args);}};
    const ui={side:{},value:atlas,saved:structuredClone(atlas),options:{batch:{}},
        travel:{to:to.id,id:route.id,minutes:'',reason:''},tx:{next,scenes:[],to:to.id,route:route.id},
        title(){},note(parent,text){if(parent!==this?.side && parent.expiry) messages.push(text);},
        row(){},el(){return {expiry:true,replaceChildren(){messages.length=0;},setAttribute(){}};},
        select(){},field(_,label,key,value,oninput){return fields[key]={value,oninput};},bind(){return {};},
        button(_,label,key,fn){buttons[key]=fn;},editable(){return true;},setRoute(){}};
    showTravel(ui);
    assert.equal(reads,0);
    buttons.expiry();
    assert.equal(reads,2);
    assert.match(messages.join(' '),/arrival/);
    fields.duration.value='5';fields.duration.oninput('5');
    assert.deepEqual(messages,[]);
    buttons.expiry();
    assert.doesNotMatch(messages.join(' '),/arrival|secret|不可见/);
    assert.match(messages.join(' '),/during/);
});
