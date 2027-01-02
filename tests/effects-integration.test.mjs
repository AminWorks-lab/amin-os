import test from 'node:test';
import assert from 'node:assert/strict';
import * as effects from '../apps/effects/model.js';
import { definition } from '../apps/effects/library.js';
import * as dice from '../apps/dice/model.js';
import { buildAction, resources } from '../apps/dice/settlement.js';
import * as status from '../apps/status/model.js';
import { emptyGraph, locate, content, encode, decode, apply } from '../services/progress/model.js';
import { sha256HexSync } from '../services/progress/digest.js';

const owner = 'amin.effects';
const skill = { ...definition('light'), name:'点灯', original:'灯光'.repeat(500), rule:'照见近处', scope:'船头' };
const use = { ...effects.activation(skill), user:'甲', target:'乙', notify:true };
const first = effects.launch(effects.empty(),skill,use,'one');

test('进度服务存取长原文第零项引用，候选 A/B 分别保留提醒快照', () => {
    const models = new Map([[owner,{ ...effects,schema:1 }]]);
    const parent = [sha256HexSync('父')], a = [...parent,sha256HexSync('A')], b = [...parent,sha256HexSync('B')];
    let graph = emptyGraph('chat');
    const write = (path,value) => {
        graph = apply(graph,path,owner,models,{ type:'edit',value,head:locate(graph,path).head });
        const { meta,raw } = encode(graph,'chat',models);
        graph = decode('chat',meta,raw,models);
    };
    write(parent,first);
    write(a,effects.maintain(first,'one','adjust',{ rule:'航向改变'.repeat(100) }));
    write(b,effects.maintain(first,'one','pause'));
    const read = path => content(graph,locate(graph,path).head,owner,effects);
    assert.deepEqual(read(parent),first);
    assert.equal(read(a).effects[0].skill.original,skill.original);
    assert.match(effects.reminders(read(b),{enabled:true})[0].text,/已暂停 · 仅历史/);
    assert.doesNotMatch(effects.reminders(read(b),{enabled:true})[0].text,/航向改变/);
    assert.match(effects.reminders(read(a),{enabled:true})[0].text,/航向改变/);
});

test('真实骰子模型预览周期，余额不足不结算，充足时一次生成扣款、效果结算及回执', () => {
    const value = effects.launch(effects.advance(effects.empty(),5),skill,use,'one',
        { app:'amin.status',target:'money',delta:'-3',interval:10,scale:false });
    const money = amount => ({ groups:[{ id:'g',title:'账本',fields:[{ id:'money',type:'number',name:'余额',value:amount }] }] });
    function plan(amount) {
        const source = resources({
            assertActive() {},
            owners:[{id:'amin.status',name:'状态',targets:status.targets(money(amount))},
                ...['amin.scene','amin.dice',owner].map(id=>({id,name:id,targets:[]}))],
            query(id,method,arg) {
                if (id === 'amin.scene') return 35;
                return effects[method](value,arg);
            },
        });
        return buildAction(source,{ name:'周期',cycles:['one'] },dice.empty(),'action',123);
    }
    assert.throws(() => plan('8'),/资源不足/);
    const commands = plan('10');
    assert.deepEqual(commands.map(c=>c.method),['applyTarget','settle','receipt']);
    assert.equal(status.applyTarget(money('10'),commands[0].arg).groups[0].fields[0].value,'1');
    const {selected,nowMinutes} = commands[1].arg;
    const settled = effects.settle(value,selected,nowMinutes);
    assert.equal(effects.pending(settled).length,0);
    assert.equal(effects.pending(value,35)[0].amount,'-9');
    assert.equal(dice.receipt(dice.empty(),commands[2].arg).actions.length,1);
});

test('固定检定回执跟随进度读档和候选隔离，分割和移除均不释放原检定',()=>{
    const models=new Map([[owner,{ ...effects,schema:1 }]]);
    const value=dice.empty();
    value.rolls.push(dice.makeRoll(value,{mode:'dnd'},'check-d20',()=>17,10));
    const [block]=dice.blocks(value);
    const launch=(state,key)=>effects.launch(state,skill,{...use,scope:'船头\n船舱',command:block.text},key,null,[block]);
    let graph=emptyGraph('chat');
    const pathA=[sha256HexSync('A')],pathB=[sha256HexSync('B')];
    const read=path=>content(graph,locate(graph,path).head,owner,effects);
    const write=next=>{
        graph=apply(graph,pathA,owner,models,{type:'edit',value:next,head:locate(graph,pathA).head});
        const {meta,raw}=encode(graph,'chat',models);
        graph=decode('chat',meta,raw,models);
    };
    write(launch(effects.empty(),'first'));
    const split=effects.maintain(read(pathA),'first','split',{id:'child',parts:['船舱']});
    write(effects.maintain(effects.maintain(split,'child','remove'),'first','remove'));
    assert.equal(read(pathA).effects.length,0);
    assert.throws(()=>launch(read(pathA),'second'),/重复/);
    assert.equal(launch(read(pathB),'sibling').effects.length,1);
});
