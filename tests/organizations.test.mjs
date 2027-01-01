import test from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../apps/organizations/model.js';

test('organizations generation adds one isolated record and rejects duplicate or unsolicited writes',()=>{
    const before=model.empty(), data=model.generationSpec().example;
    const next=model.applyGeneration(before,data,{id:'one',source:[{floor:1,candidate:0,revision:2}]});
    assert.deepEqual(before,model.empty());
    const item=next.entries[0];
    assert.match(item.source,/1\/0\/2/);
    assert.equal(item.assessment,null);
    assert.throws(()=>model.applyGeneration(next,data,{id:'two'}));
    assert.throws(()=>model.applyGeneration(before,{...data,id:'malicious'},{id:'two'}));
    assert.throws(()=>model.applyGeneration(before,data,{id:'two',mode:'update'}));
});
import { mountEditor } from '../apps/organizations/index.js';
import { proposals } from '../apps/organizations/analysis.js';
import { setup } from './information-harness.mjs';

const fixture=(value,extra)=>setup('organizations',mountEditor,value,extra);
function sample() {
    return {entries:[{...model.blank('a'),name:'商行',links:[{type:'member',to:'b'},{type:'control',to:'c'}]},
        {...model.blank('b'),name:'商会',kind:'alliance'},{...model.blank('c'),name:'北港',kind:'region'}]};
}
test('势力 · 成员控制经营双向可查，改名不破坏，删除清除关联',()=>{
    const v=sample(); v.entries[0].parent='b';v.entries[0].links.push({type:'operate',to:'c'});
    assert.equal(model.validate(v),true);
    assert.equal(model.incoming(v,'b').length,2);
    assert.equal(model.incoming(v,'c').length,2);
    v.entries[1].name='航海商会';assert.match(model.describe(v),/加入联盟 航海商会/);
    const out=model.remove(v,'b');
    assert.equal(out.entries[0].parent,'');assert.equal(out.entries[0].links.length,2);
    assert.equal(v.entries[0].parent,'b');
    v.entries[1].parent='a';assert.throws(()=>model.validate(v),/下级/);
});
test('势力 · 非法关联、重复标识及错误范围被拒',()=>{
    const v=sample();
    for(const link of [{type:'member',to:'b'},{type:'member',to:'c'},{type:'control',to:'a'}, {type:'other',to:'c'}]){
        const bad=structuredClone(v);bad.entries[0].links.push(link);assert.throws(()=>model.validate(bad));
    }
    const m={...model.metric('m'),name:'运力',type:'range',value:'1~0'};
    v.entries[0].metrics.push(m);
    assert.throws(()=>model.validate(v),/范围/);
    m.value='0~100';assert.equal(model.validate(v),true);
    m.id='b';assert.throws(()=>model.validate(v),/重复/);
    assert.throws(()=>model.validate({entries:[],other:1}));
});
test('势力 · 精确数值、同值并列、未知、范围、单位和缺项均区分',()=>{
    const v={entries:['9007199254740992','9007199254740993','9007199254740993.0','0','','1~9','3',null].map((value,i)=>({
        ...model.blank('e'+i),name:'部门'+i,metrics:value===null?[]:[{id:'m'+i,name:'预算',unit:i===6?'银':'金',
            type:i===4?'unknown':i===5?'range':'number',value}],
    }))};
    assert.equal(model.validate(v),true);
    const result=model.rank(v,'预算','金');
    assert.deepEqual(result.rows.map(r=>[r.id,r.place]),[['e1',1],['e2',1],['e0',3],['e3',4]]);
    assert.equal(result.excluded.length,4);
    assert.match(result.excluded[0].reason,/未知/);
});
test('势力 · 评估过期与隐私、锁定和过期原值',()=>{
    const v=sample(), e=v.entries[0];
    e.source='独家来源';e.assessment={text:'仅私人可看',basis:model.basis(v,e)};
    assert.equal(model.stale(v,e),false);
    const edit={id:'a:situation',before:'',after:'备战'};
    const after=model.applyTarget(v,edit);
    assert.equal(model.stale(after,after.entries[0]),true);
    assert.doesNotMatch(JSON.stringify(model.references(v)),/独家来源|仅私人/);
    assert.equal(model.reminders(v).length,0);
    assert.doesNotMatch(model.reminders(v,{remind:['a']})[0].text,/仅私人/);
    assert.throws(()=>model.applyTarget(after,edit),/原值/);
    assert.throws(()=>model.applyTarget(v,edit,{locked:[edit.id]}),/锁定/);
    const texts=[],packed=model.mapText(v,s=>texts.push(s)-1);
    assert.deepEqual(model.mapText(packed,n=>texts[n]),v);
});
test('势力 · 模型仅能返回允许字段，不接受重复或无理由建议',()=>{
    const allowed=model.targets(sample()),r={id:'a:date',after:'八月',reason:'记录'};
    assert.equal(proposals(JSON.stringify([r]),allowed)[0].after,'八月');
    for(const bad of [[r,r],[{...r,reason:''}],[{...r,id:'b:source'}],['???']])
        assert.throws(()=>proposals(JSON.stringify(bad),allowed));
});
test('势力 UI · 独立建档、父子循环拦截、指标、锁定和只读历史',async()=>{
    const v=model.empty(),u=fixture(v);
    await u.click('new-organization');u.set('name','一部');
    await u.click('new-alliance');u.set('parent','organizations1');
    u.set('select','organizations1');u.set('parent','organizations2');
    assert.match(u.errors.pop(),/下级/);assert.equal(v.entries[0].parent,'');
    await u.click('link');await u.click('metric');u.set('name-organizations3','资产');
    u.set('type-organizations3','number');u.set('value-organizations3','4');await u.click('rerank');
    await u.click('lock-metric:organizations3');
    assert.equal(u.get('value-organizations3').disabled,true);
    assert.equal(model.targets(v,u.preferences.read().value).some(t=>t.id.includes('metric')),false);
    await u.click('delete');assert.match(u.errors.pop(),/锁定/);
    assert.equal(v.entries.length,2);
    await u.click('lock-metric:organizations3');await u.click('delete');
    assert.equal(v.entries[0].parent,'');assert.equal(v.entries.length,1);
    assert.deepEqual(u.errors,[]);assert.deepEqual(u.snapshots.at(-1),v);
    const hist=fixture(v,{readOnly:true});
    assert.equal(hist.get('name').disabled,true);assert.equal(hist.get('new-organization'),undefined);
});
test('势力 UI · 模型评估与公开变更分开，采纳后不重复',async()=>{
    const v=sample(), u=fixture(v,{host:{generate:async prompt=>{
        assert.doesNotMatch(prompt,/私密结果/);
        return prompt.includes('输出一段独立评估')?'私密结果':JSON.stringify([{id:'a:situation',after:'航行中',reason:'日志'}]);
    }}});
    u.set('mode','assess');await u.click('generate');assert.equal(v.entries[0].assessment,null);
    await u.click('assess');assert.equal(v.entries[0].assessment.text,'私密结果');
    u.set('mode','fill');await u.click('generate');assert.equal(v.entries[0].situation,'');
    const old=u.get('take-a:situation');await u.click('take-a:situation');
    assert.equal(v.entries[0].situation,'航行中');assert.equal(u.get('take-a:situation'),undefined);
    const saves=u.snapshots.length;await old.onclick();assert.equal(u.snapshots.length,saves);
    assert.match(u.get('assessment-status').textContent,/复核/);
    assert.deepEqual(u.errors,[]);
});
test('势力 UI · 编辑期间迟到的模型输出作废',async()=>{
    const gate=Promise.withResolvers(),started=Promise.withResolvers();
    const v=sample(),u=fixture(v,{host:{generate:async()=>{started.resolve();return gate.promise;}}});
    const task=u.click('generate');await started.promise;
    u.set('name','改过名字');gate.resolve(JSON.stringify([{id:'a:situation',after:'旧结果',reason:'旧'}]));
    await task;assert.equal(u.get('take-a:situation'),undefined);
    assert.equal(v.entries[0].situation,'');
});
