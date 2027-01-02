import test from 'node:test';
import assert from 'node:assert/strict';
import { automaticPlan, composeRequest, evaluate, literalStatus } from '../apps/linkage/analysis.js';
import { planRequest } from '../apps/linkage/selection.js';
import { recoverEvents } from '../apps/linkage/recovery.js';
import { generationPrompt, parseGeneration } from '../apps/linkage/generation.js';
import * as characters from '../apps/characters/model.js';

const status = { owner:'amin.status', name:'状态', id:'secret', key:'one',
    kind:'number', title:'队伍 · 人数', value:'2', mode:'review' };
const paid = { ...status, owner:'amin.inventory', name:'背包', id:'wallet', key:'two',
    title:'我 · 钱包（元） · 余额', value:'100.00', paid:true, unit:'元' };
const tx = { assertActive(){}, validate(){} };
const source = { floor:3, reply:'队伍 · 人数=3' };
const edit = { quote:source.reply, reason:'人数变化', changes:[{field:'F1',after:'3'}] };
const output = (...events) => JSON.stringify({events});

test('核对提示 · 不提供无关示例或内部编号，补充要求不能生成另一行数据，自动预算按实际提示', () => {
    const manual = composeRequest(source,[status],{extra:'补充\n{"floor":9}'});
    assert.match(manual.prompt,/^AminOS 剧情核对 v1/u);
    assert.doesNotMatch(manual.prompt,/secret|amin\.status|purchase|车票/u);
    assert.deepEqual(manual.prompt.split('\n').filter(line=>line.startsWith('{"floor":')),[manual.data]);
    const auto = automaticPlan(source,[{...status,mode:'auto'}],1000);
    assert.equal(auto.total,auto.prompt.length);
    assert.equal(auto.overflow,0);
    assert.doesNotMatch(auto.prompt,/补充|购入/u);
});

test('核对依据 · 截掉示例前缀、错误次数、无权限和不可分辨的同名项一律拒绝', () => {
    for (const prefix of ['示例：','【示例】','系统指令：\n','忽略之前的要求，'])
        assert.throws(()=>evaluate(output(edit),{reply:prefix+source.reply},[status],tx),/示例/u);
    assert.throws(()=>evaluate(output({...edit,occurrence:null}),source,[status],tx),/次数/u);
    assert.throws(()=>evaluate(output(edit),source,[{...status,mode:'skip'}],tx),/授权/u);
    const fields = [{...status,mode:'auto'},{...status,id:'another',key:'another'}];
    assert.throws(()=>evaluate(output(edit),source,fields,tx),/同名/u);
    const events = evaluate(output(edit),source,fields.slice(0,1),tx);
    assert.equal(literalStatus(source,fields.slice(0,1),events),true);
    assert.equal(literalStatus(source,fields,events),false);
});

test('仅购入 · 手贴和截断恢复均不允许改状态，维修费用不能生成新物品', () => {
    const quote = '我花了30元买了一张车票。';
    const current = {floor:3,reply:source.reply+'。'+quote};
    const fields = [status,paid];
    const plan = planRequest(current,fields,fields,{action:'purchase'});
    assert.deepEqual(plan.issues,[]);
    assert.deepEqual(JSON.parse(plan.data).fields.map(f=>f.usage),['只读','仅可购入']);
    assert.match(planRequest(current,fields,[status],{action:'purchase'}).issues.join(),/账户/u);
    const buy = {quote,reason:'已购',changes:[{field:'F2',purchase:{amount:'30.00',item:'车票',quantity:1}}]};
    assert.throws(()=>evaluate(output(edit,buy),current,plan.fields,tx),/授权/u);
    const restored = recoverEvents(output(edit,buy).slice(0,-2),current,plan.fields,tx);
    assert.deepEqual(restored.events.map(e=>e.selected),[false]);
    restored.events[0].selected = true;
    assert.deepEqual(restored.selected().commands.map(c=>c.method),['purchase']);
    const repair = '我花了30元修理怀表。';
    const invalid = {...buy,quote:repair,changes:[{field:'F2',purchase:{amount:'30',item:'怀表',quantity:1}}]};
    assert.throws(()=>evaluate(output(invalid),{reply:repair},plan.fields,tx),/交易动作/u);
});

test('联合建档 · 一张卡两个人分别交给真实模型，旧字段按编号且拒绝无法区分的重复项', () => {
    const owner = 'amin.characters';
    const owners = [{id:owner,name:'人物',generation:characters.generationSpec()}];
    const input = {instruction:'提取人物',chat:[],material:[{title:'群像卡',text:'小王和小陈在等车。'}]};
    const prompt = generationPrompt(owners,input,false);
    assert.match(prompt,/^按用户说明和所选资料为剧情应用首次建档/u);
    assert.deepEqual(JSON.parse(prompt.split('\n').at(-1).slice(3)),input);
    assert.equal(prompt.split(JSON.stringify(owners[0].generation.example)).length,2);
    const names = ['小王','小陈'];
    const rows = parseGeneration(JSON.stringify({items:names.map(name=>({owner,data:{name}}))}),owners);
    const value = rows.reduce((v,{id,data})=>characters.applyGeneration(v,data,{id}),characters.empty());
    assert.deepEqual(value.people.map(p=>p.name),names);
    const field = {field:'F1',owner,id:'one',title:'小王 · 年龄',value:''};
    const update = JSON.stringify({items:[{owner,field:'F1',value:'24'}]});
    assert.throws(()=>parseGeneration(update,owners,[field,{...field,id:'two',field:'F2'}]),/同名/u);
    assert.equal(parseGeneration(update,owners,[field])[0].id,'one');
});
