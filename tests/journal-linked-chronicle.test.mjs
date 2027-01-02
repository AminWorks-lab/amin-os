import test from 'node:test';
import assert from 'node:assert/strict';
import {mount} from './scene-harness.mjs';
import {prefs} from './characters-dom.mjs';
import {mountEditor} from '../apps/journal/index.js';
import {empty,record,sourceOf,reminders,references} from '../apps/journal/model.js';

const editor=(preferences,options={})=>mount('journal',mountEditor,options.value??empty(),{preferences,...options});
async function settings(ui) {
    await ui.click('tab-chronicle');
    await ui.click('organize');
}

test('编年史 · 仅显式保存本聊偏好，不改候选、锁定、授权或其他聊天，无自动生成',async()=>{
    const p=prefs({locked:['a']}), other=prefs();
    const a=editor(p);
    let calls=0;
    a.host.generate=()=>{calls++;};
    await settings(a);
    a.fill('start','3');a.fill('every','4');a.fill('instruction','只写地名');
    a.fill('from','8');a.fill('to','9');
    assert.equal(p.read().version,0);
    await a.click('save-chronicle');
    assert.equal(calls,0);
    assert.deepEqual(p.read(),{version:1,value:{locked:['a'],chronicle:{start:3,every:4,instruction:'只写地名'}}});
    assert.equal(a.changes.length,0);
    assert.equal(a.el('from').value,'3');
    assert.equal(a.el('to').value,'6');
    a.dispose();
    const b=editor(p), c=editor(other);
    assert.match(b.el('available-range').textContent,/3–6/u);
    assert.match(c.el('available-range').textContent,/1–10/u);
    await settings(b);await settings(c);
    assert.equal(b.el('instruction').value,'只写地名');
    assert.equal(c.el('instruction').value,'');
    assert.equal(b.el('from').value,'3');
    assert.equal(b.el('to').value,'6');
});

test('编年史 · 当前页一次调用只整理最早完整区间，下一段跳过草稿和忽略段',async()=>{
    const p=prefs({chronicle:{start:2,every:3,instruction:'记录地点和时间'}});
    const value=empty();
    value.records.push({...record('private','task'),body:'私密正文',links:[{kind:'person',id:'x',label:'关联姓名'}]});
    const ui=editor(p,{value});
    let calls=0;
    ui.host.generate=async(prompt,{assertActive})=>{
        calls++;
        assertActive();
        assert.match(prompt,/记录地点和时间/u);
        assert.doesNotMatch(prompt,/私密正文|关联姓名|消息1|消息5/u);
        for(const i of [2,3,4])assert.ok(prompt.includes('消息'+i));
        return '到了车站';
    };
    await ui.click('quick-chronicle');
    assert.equal(calls,1);
    assert.equal(ui.questions.length,0);
    const draft=ui.value.records[0];
    assert.equal(draft.kind,'chronicle');
    assert.equal(draft.draft,true);
    assert.deepEqual(draft.source,sourceOf(ui.rows.slice(1,4)));
    assert.deepEqual(reminders(ui.value),[]);
    assert.deepEqual(references(ui.value),[]);
    assert.deepEqual(references(ui.value,null,'analysis'),[]);
    assert.match(ui.el('available-range').textContent,/5–7/u);
    await ui.click('ignore');
    assert.match(ui.el('available-range').textContent,/5–7/u);
});

test('编年史 · 中止、切候选、偏好变化、改草稿和关闭均不写入，重复点击不重复请求',async()=>{
    for(const action of ['cancel','swipe','prefs','draft','close']){
        const p=prefs(),gate=Promise.withResolvers(),ui=editor(p,{value:{...empty(),records:[record('t','task')]}});
        let calls=0;
        ui.host.generate=()=>{calls++;return gate.promise;};
        const job=ui.click('quick-chronicle');
        await ui.click('quick-chronicle');
        assert.equal(calls,1);
        if(action==='cancel')await ui.click('quick-chronicle-cancel');
        if(action==='swipe')ui.rows[0].candidate='new';
        if(action==='prefs')await p.write({},0);
        if(action==='draft')ui.fill('body','手改');
        if(action==='close')ui.dispose();
        gate.resolve('迟来的结果');await job;
        assert.equal(ui.value.records.length,1);
        if(action==='draft')assert.equal(ui.value.records[0].body,'手改');
    }
});

test('编年史 · 不完整区间、只读、无模型或无效偏好不能发起一键整理',async()=>{
    const p=prefs({chronicle:{start:10,every:5,instruction:''}});
    for(const ui of [editor(p),editor(prefs(),{readOnly:true}),editor(prefs(),{host:{timeline:()=>[],canGenerate:()=>false}})])
        assert.equal(ui.el('quick-chronicle'),undefined);
    const ui=editor(p);
    await settings(ui);
    ui.fill('every',0);
    await ui.click('save-chronicle');
    assert.equal(p.read().version,0);
    assert.match(ui.notices.at(-1).s,/1–20/u);
    ui.fill('every',4);
    await p.write({chronicle:{start:5,every:3,instruction:'其他窗口'}},0);
    await ui.click('save-chronicle');
    assert.match(ui.notices.at(-1).s,/已变更/u);
    assert.equal(p.read().value.chronicle.instruction,'其他窗口');
});

test('编年史 · 沿用本聊已存要求，仅重读原始选中楼层，另存候审稿并保留手改',async()=>{
    const p=prefs({chronicle:{start:1,every:10,instruction:'聚焦对话'}});
    const ui=editor(p);
    const source=sourceOf([ui.rows[0],ui.rows[2]]);
    const old={...record('old','chronicle','旧稿'),source,draft:true,body:'手改内容'};
    ui.value.records.push(old);
    await settings(ui);
    ui.fill('instruction','尚未保存的临时要求');
    assert.equal(ui.el('retry-chronicle'),undefined);
    await ui.click('organize');
    ui.host.generate=async prompt=>{
        assert.match(prompt,/聚焦对话/u);
        assert.match(prompt,/消息1"/u);
        assert.match(prompt,/消息3"/u);
        assert.doesNotMatch(prompt,/消息2|手改内容|临时要求/u);
        return '另一稿';
    };
    await ui.click('retry-chronicle');
    assert.equal(ui.value.records.length,2);
    const [alt,first]=ui.value.records;
    assert.deepEqual(first,{...record('old','chronicle','旧稿'),source,draft:true,body:'手改内容'});
    assert.notEqual(alt.id,first.id);
    assert.equal(alt.draft,true);
    assert.deepEqual(alt.source,source);
    assert.equal(alt.body,'另一稿');
    assert.match(alt.title,/另稿/u);
    assert.deepEqual(references(ui.value),[]);
    assert.deepEqual(reminders(ui.value),[]);
    await ui.click('ignore');
    assert.deepEqual(ui.value.records,[first]);
    assert.deepEqual(ui.value.ignored,[]);
});

test('编年史 · 原选段缺失、候选不符、修订改变或原文为空时不请求重整',async()=>{
    for(const kind of ['missing','swipe','revision','empty','unbound']){
        const ui=editor(prefs());
        const source=sourceOf(ui.rows.slice(0,2));
        const old={...record('old','chronicle','旧稿'),source,draft:true,body:'保留'};
        ui.value.records.push(old);
        if(kind==='missing')ui.rows.shift();
        if(kind==='swipe')ui.rows[0].candidate='other';
        if(kind==='revision')ui.rows[0].revision='changed';
        if(kind==='empty')ui.rows[0].text='';
        if(kind==='unbound')old.source=[];
        let calls=0;
        ui.host.generate=async()=>{calls++;return '不应使用';};
        await ui.click('tab-chronicle');
        await ui.click('retry-chronicle');
        assert.equal(calls,0);
        assert.match(ui.notices.at(-1).s,/请重新选段/u);
        assert.deepEqual(ui.value.records,[old]);
    }
});
