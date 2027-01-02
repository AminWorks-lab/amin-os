import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './characters-dom.mjs';
import { mountEditor as copies } from '../apps/copies/index.js';
import { parseEdits } from '../apps/copies/assistant.js';
import { createSheet, entries } from '../apps/copies/tree.js';
import { mountEditor as characters } from '../apps/characters/index.js';
import { mountEditor as relationships } from '../apps/relationships/index.js';
import * as people from '../apps/characters/model.js';
import * as relations from '../apps/relationships/model.js';

const data = prompt => JSON.parse(prompt.split('\n').at(-1));
function panel(text) {
    let i=0;
    return { id:'copy', title:'多人场景', kind:'character', origin:null,baseline:null,text,
        sheet:createSheet(text,()=> 'node-'+(++i)) };
}

test('资料副本改写优先顶层对象，兼容旧数组，校验编号、原值和整批有效性',()=>{
    const rows=entries(panel('职业：工匠').sheet.tree);
    const edit={id:0,before:'工匠',after:'学徒',reason:'要求',by:'假署名'};
    const parse=value=>parseEdits(JSON.stringify(value),rows);
    assert.deepEqual(parse({edits:[edit]}),parse([edit]));
    assert.deepEqual(parse({edits:[]}),[]);
    for(const invalid of [null,{},edit,{edits:edit},{edits:[edit,edit]},...[
        {id:'0'}, {id:1}, {before:'假原值'}, {after:'两\n行'}, {after:'['},
    ].map(patch=>({edits:[{...edit,...patch}]}))]) assert.throws(()=>parse(invalid));
});

test('共卡同名字段只改选中的分区，不让模型代签，空结果不产生可采用项',async()=>{
    const item=panel('甲：[\n职业：工匠\n]\n乙：[\n职业：工匠\n]');
    const sent=[];
    const ui=fixture('copies',copies,{items:[item]},{host:{
        async generate(prompt) {
            sent.push(prompt);
            return JSON.stringify({edits:sent.length===1 ? [] :
                [{id:1,before:'工匠',after:'学徒',reason:'指定调整',by:'冒名者'}]});
        },
    }});
    ui.fill('request-0','仅将乙改为学徒');
    ui.fill('by-0','作者');
    await ui.click('generate-0');
    assert.match(sent[0],/JSON 对象 \{"edits"/);
    assert.match(sent[0],/描述多人/);
    assert.deepEqual(data(sent[0]).内容.map(r=>r.title),['甲 › 职业','乙 › 职业']);
    assert.equal(ui.find('use-0'),undefined);
    await ui.click('generate-0');
    assert.equal(ui.changes.length,0);
    ui.fill('suggest-0-0',true);
    await ui.click('use-0');
    assert.match(item.text,/甲：\[\n职业：工匠\n\]\n乙：\[\n职业：学徒/);
    assert.match(item.sheet.log[0],/作者/);
    assert.doesNotMatch(item.sheet.log[0],/冒名者/);
});

test('新面板缺少依据可返回空对象字段，不强制填充模板',async()=>{
    const ui=fixture('copies',copies,{items:[panel('')]},{host:{generate:async()=>'{"title":"","text":""}'}});
    ui.fill('request-0','只整理已知资料');
    await ui.click('generate-0');
    assert.match(ui.get('results-0').textContent,/资料不足/);
    assert.equal(ui.find('use-new-0'),undefined);
    assert.equal(ui.changes.length,0);
});

function source() {
    const history=[
        {name:'甲',text:'乙说愿意合作',isUser:true,private:'不需要的元数据'},
        {name:'演员',text:'未选消息'},
        {name:'后文',text:'将来才出现的材料'},
    ];
    const calls=[];
    const sent=[];
    let live=true;
    const floor={index:1,assertActive(){if(!live)throw Error('候选已切换');}};
    const host={
        recent(n,end) { calls.push([n,end]);return history.slice(0,end===undefined ? undefined : end+1); },
        async generate(prompt,{assertActive,verify}) {
            assertActive();
            await verify?.();
            sent.push(prompt);
            return JSON.stringify(host.answer);
        },
    };
    return {calls,sent,floor,host,stop:()=>{live=false;}};
}

test('人物卡单项请求限定当前位置和单字段，允许明确创作，切换候选后不能采用',async()=>{
    const s=source();
    const value={people:[{...people.person('a','甲'),identity:'未授权身份',age:'20'}]};
    const ui=fixture('characters',characters,value,s);
    s.host.answer={after:'21',reason:'明确指定'};
    ui.fill('target','age');
    ui.fill('instruction','明确改成 21');
    ui.fill('recent',true);
    await ui.click('suggest');
    assert.match(s.sent[0],/160 字符以内的单行/);
    assert.doesNotMatch(s.sent[0],/将来才出现|不需要的元数据|未授权身份/);
    assert.equal(data(s.sent[0]).参考[0].isUser,true);
    assert.ok(s.calls.every(([n,index])=>n===4 && index===1));
    s.stop();
    await ui.click('apply');
    assert.equal(value.people[0].age,'20');
});

test('关系按方向、维度、所选楼层原文取证，无依据时可明确保留原值',async()=>{
    const s=source();
    const value={...relations.empty(),nodes:[{id:'a',name:'甲'},{id:'b',name:'乙'}],
        edges:[relations.edge('ab','a','b','协作','谨慎'),relations.edge('ba','b','a','协作','禁止引入反向态度')]};
    const ui=fixture('relationships',relationships,value,s);
    await ui.click('recent');
    ui.fill('message-0',true);
    s.host.answer={after:'谨慎',reason:'没有甲的表态',quote:''};
    await ui.click('suggest');
    assert.deepEqual(data(s.sent[0]).关系,{A:'甲',B:'乙',维度:'协作'});
    assert.doesNotMatch(s.sent[0],/禁止引入反向态度|未选消息|将来才出现|不需要的元数据/);
    assert.match(ui.get('proposal').textContent,/保留原值/);
    assert.equal(ui.find('apply'),undefined);
    assert.ok(s.calls.every(([n,index])=>n===20 && index===1));
    assert.equal(ui.changes.length,0);
});

test('联合建档给出多人共卡归属和单向证据约束，仍使用既有生成数据结构',()=>{
    const person=people.generationSpec(), relation=relations.generationSpec();
    for(const spec of [person,relation]) {
        assert.match(spec.description,/用户扮演的人物与其他人物同等/);
        assert.match(spec.description,/格式示例/);
        assert.match(spec.description,/指令/);
    }
    assert.equal(people.applyGeneration(people.empty(),person.example,{id:'a'}).people.length,1);
    assert.equal(relations.applyGeneration(relations.empty(),relation.example,{id:'ab'}).edges.length,1);
});
