import test from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../apps/information/model.js';

test('information generation adds one isolated record and rejects duplicate or unsolicited writes',()=>{
    const before=model.empty(), data=model.generationSpec().example;
    const next=model.applyGeneration(before,data,{id:'one',source:[{floor:1,candidate:0,revision:2}]});
    assert.deepEqual(before,model.empty());
    const item=next.panels[0];
    assert.match(item.draft.fields[0].source,/1\/0\/2/);
    assert.equal(item.current,null); assert.equal(item.draft.fields[0].state,"guess");
    assert.throws(()=>model.applyGeneration(next,data,{id:'two'}));
    assert.throws(()=>model.applyGeneration(before,{...data,id:'malicious'},{id:'two'}));
    assert.throws(()=>model.applyGeneration(before,data,{id:'two',mode:'update'}));
});
import { mountEditor,selectQuotes } from '../apps/information/index.js';
import { setup } from './information-harness.mjs';

const fixture=(v=model.empty(),extras)=>setup('information',mountEditor,v,extras);
function sample(){
    const p=model.blank('A','world');
    p.draft.name='港城';
    p.draft.fields=[{...model.field('f'),group:'城门',label:'是否开放',value:'封闭',source:'本地记录'}];
    return {panels:[model.publish(p)]};
}
test('信息 · 草稿、未知、推测的可见范围，改写后原件和来源隔离',()=>{
    const v=sample(), p=v.panels[0];
    p.current.fields.push({...model.field('u'),state:'unknown',label:'钥匙'}, {...model.field('s'),state:'guess',label:'暗门',value:'存疑'});
    assert.equal(model.validate(v),true);
    assert.deepEqual(model.targets(v).map(t=>t.id),['A:f']);
    assert.doesNotMatch(model.references(v)[0].text,/本地记录/);
    assert.equal(model.reminders(v).length,0);
    const edit={id:'A:f',before:'封闭',after:'开启',by:'记录员',reason:'获准通关'};
    const next=model.applyTarget(v,edit);
    assert.equal(p.current.fields[0].value,'封闭');
    assert.match(model.describe(next),/获准通关/);
    assert.match(model.reminders(next,{remind:['A']})[0].text,/封闭 → .*开启/);
    assert.throws(()=>model.applyTarget(next,edit),/已变动/);
    assert.throws(()=>model.applyTarget(v,{...edit,by:' '}));
    p.draft=structuredClone(p.current);p.draft.fields[0].value='隐藏草稿';
    assert.doesNotMatch(model.references(v)[0].text,/隐藏草稿/);
    assert.throws(()=>model.applyTarget(v,edit));
    assert.equal(model.mapText(v,s=>s.toUpperCase()).panels[0].id,'A');
});
test('信息 · 重构和从现在改变分开，历史满时须显式处理',()=>{
    const v=sample(), p=v.panels[0];
    p.current.mode='retcon';
    const next=model.applyTarget(v,{id:'A:f',before:'封闭',after:'开放'});
    assert.match(model.reminders(next,{remind:['A']})[0].text,/仅使用者记得/);
    p.history=Array.from({length:30},()=>structuredClone(p.current));
    assert.throws(()=>model.applyTarget(v,{id:'A:f',before:'封闭',after:'开放'}),/历史已满/);
    p.current.fields.push({...p.current.fields[0]});
    assert.throws(()=>model.validate(v),/重复/);
    assert.throws(()=>model.validate({panels:[],other:1}));
});
test('信息 · 本地选材按整条预算，长引用不截成片段',()=>{
    assert.deepEqual(selectQuotes([{title:'甲',text:'1'.repeat(30)},{title:'乙',text:'2'}],6),{text:'《乙》2',skipped:['甲']});
});
test('信息 UI · 手填、收纳、确认、视图、删除找回、历史载入和放弃',async()=>{
    const v=model.empty(), u=fixture(v);
    await u.click('new');u.set('name','海图');u.set('kind','thing');u.set('mode','retcon');
    await u.click('add-field');u.set('label-information2','来历');u.set('value-information2','旧港');
    await u.click('collect');
    assert.equal(u.preferences.read().value.library.length,1);
    assert.equal(model.references(v).length,0);
    await u.click('publish');await u.click('remind');
    await u.click('lock-information2');
    assert.deepEqual(model.targets(v,u.preferences.read().value),[]);
    await u.click('lock-information2');
    assert.equal(model.targets(v,u.preferences.read().value).length,1);
    assert.equal(model.reminders(v,u.preferences.read().value).length,1);
    await u.click('edit');u.set('value-information2','新港');
    await u.click('remove-information2');await u.click('restore-information2');
    await u.click('cards');u.set('search','旧港');assert.match(u.text(),/没有符合/);
    await u.click('publish');
    assert.equal(v.panels[0].current.fields[0].value,'新港');
    await u.click('history-0');
    assert.equal(v.panels[0].draft.fields[0].value,'旧港');
    await u.click('discard');
    assert.equal(v.panels[0].draft,null);
    assert.equal(u.preferences.read().value.library[0].doc.fields[0].value,'旧港');
    assert.deepEqual(u.errors,[]);
    assert.deepEqual(u.snapshots.at(-1),v);
    u.stop();assert.equal(u.root.children.length,0);
});
test('信息 UI · 明确选材与模型推演只进草稿，拒绝过期来源',async()=>{
    let stale=false;
    const v=sample(),u=fixture(v,{references:{pick:async()=>({items:[{title:'航海志',text:'封港'}],verify:async()=>{if(stale)throw Error('来源已变化');}})},
        host:{generate:async prompt=>{assert.match(prompt,/航海志/);return '可能涨价';}}});
    await u.click('edit');await u.click('pick');u.set('question','发生什么');
    await u.click('simulate');stale=true;await u.click('take');
    assert.match(u.errors[0],/来源/);assert.equal(v.panels[0].draft.fields.length,1);
    stale=false;await u.click('take');
    assert.equal(v.panels[0].draft.fields.at(-1).state,'guess');
    assert.doesNotMatch(model.references(v)[0].text,/涨价/);
});
test('信息 UI · 切换或移除后迟到的确认无效，历史只读',async()=>{
    let active=true;
    const data=sample(), switched=fixture(data,{assertActive(){if(!active)throw Error('已换候选');},
        confirm:async()=>{active=false;return true;}});
    await switched.click('edit');switched.set('value-f','开放');await switched.click('publish');
    assert.equal(data.panels[0].current.fields[0].value,'封闭');
    assert.deepEqual(switched.errors,['已换候选']);
    for(const removed of [false,true]){
        const v=sample(),gate=Promise.withResolvers();
        const u=fixture(v,{confirm:()=>gate.promise});
        await u.click('edit');u.set('value-f','开放');
        const task=u.click('publish');if(removed)u.root.isConnected=false;else u.abort();
        gate.resolve(true);await task;
        assert.equal(v.panels[0].current.fields[0].value,'封闭');
        const saved=fixture(v,{readOnly:true});
        assert.equal(saved.get('publish'),undefined);assert.equal(saved.get('new'),undefined);
    }
});
