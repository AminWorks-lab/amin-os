import assert from 'node:assert/strict';
import test from 'node:test';
import { quick as roll } from '../apps/dice/index.js';
import { quick as time } from '../apps/scene/index.js';
import * as scene from '../apps/scene/model.js';
import * as dice from '../apps/dice/model.js';
import { quickChoices, quickPreferences } from '../ui/quick-actions.js';
import { readDesktop } from '../ui/home.js';
import { floorLayout } from '../host/floors.js';
import { movedFloorOrder } from '../ui/floor-order.js';

const tools = ['amin.scene','amin.dice','amin.status'].map(id=>({
    id,floorVisible:true,enabled:true,compatible:true,surfaces:['floor'],
}));
test('快捷动作 · 显式选择、单独禁用与彻底隐藏，工具栏手工排序独立于桌面',()=>{
    const actions=quickPreferences(['d20','d20','invalid','longRest']);
    assert.deepEqual(actions,['d20','longRest']);
    assert.deepEqual(quickChoices([],actions),[]);
    const items=structuredClone(tools);
    items[1].floorVisible=false;
    assert.equal(quickChoices(items,actions).length,2);
    assert.deepEqual(quickChoices(items,actions,true).map(a=>a.id),['longRest']);
    items[0].enabled=false;
    assert.deepEqual(quickChoices(items,actions,true),[]);
    const order=tools.map(m=>m.id);
    const next=movedFloorOrder(order,order[0],order[2]);
    const prefs=readDesktop({order,pins:[order[0]],floorWindows:true,floorOrder:next,quickActions:actions},tools);
    assert.deepEqual(prefs.order,order);
    assert.deepEqual(floorLayout(tools,prefs).apps.map(m=>m.id),[order[1],order[2],order[0]]);
    assert.deepEqual(readDesktop({quickActions:'d20'},tools).quickActions,[]);
    assert.deepEqual(readDesktop(prefs,tools),prefs);
});

function fixture(value) {
    const state={saved:value,head:3};
    const calls=[];
    let old;
    const view={
        read:()=>structuredClone(state),
        async run(cmd) {
            calls.push(cmd);
            assert.equal(cmd.head,state.head);
            if (cmd.type==='edit') {old=state.saved;state.saved=cmd.value;}
            else if (cmd.type==='undo') state.saved=old;
            else assert.fail('不能执行其他保存命令');
            state.head++;return true;
        },
    };
    return {view,state,calls,newId:()=> 'fixed',assertActive(){}};
}

test('快捷时钟 · 自定义休息耗时、单次撤销及进度改变时拒绝回退',async()=>{
    const world=scene.empty();
    world.clock=20;world.activities[1].cost=42;
    const f=fixture(world);
    const receipt=await time('shortRest',f);
    assert.equal(f.state.saved.clock,62);
    assert.equal(world.clock,20);
    assert.equal(await receipt.undo(),true);
    assert.equal(f.state.saved.clock,20);
    await assert.rejects(receipt.undo(),/变化/);
    const next=await time('longRest',f);
    assert.equal(f.state.saved.clock,500);
    f.state.saved.clock+=1;
    await assert.rejects(next.undo(),/变化/);
    const advance=await time('advance10',f);
    assert.equal(f.state.saved.clock,511);
    f.state.head++;
    await assert.rejects(advance.undo(),/变化/);
    f.state.saved.activities.push({name:'短休',cost:3});
    await assert.rejects(time('shortRest',f),/唯一/);
    await assert.rejects(time('longRest',fixture(scene.empty())),/时钟/);
});
test('快捷骰子 · 固定一次后才能追加，已有输入不覆盖，不能重复追加或换档后沿用',async()=>{
    const f=fixture(dice.empty());
    let input='待发草稿',token=0;
    f.host={input:()=>({value:input,token}),setInput:(v,t)=>{assert.equal(t,token);input=v;return {token:++token};}};
    const receipt=await roll('d20',f);
    const saved=f.state.saved;
    assert.equal(saved.rolls.length,1);
    assert.equal(saved.rolls[0].settings.formula,'1d20');
    assert.equal(receipt.message,dice.replay(saved.rolls[0]).text);
    assert.equal(input,'待发草稿');
    receipt.append();
    assert.equal(input,'待发草稿\n'+receipt.message);
    assert.throws(receipt.append,/已有/);
    assert.equal(f.calls.length,1);
    f.state.saved=dice.empty();
    assert.throws(receipt.append,/失效/);
});
test('快捷动作 · 历史楼、未保存草稿和过期来源不生成骰点也不写入',async()=>{
    for (const [fn,action,value] of [[roll,'d20',dice.empty()],[time,'advance10',{...scene.empty(),clock:0}]]) {
        const f=fixture(value);
        f.state.readOnly=true;
        await assert.rejects(fn(action,f),/当前进度/);
        f.state.readOnly=false;f.state.draft=value;
        await assert.rejects(fn(action,f),/草稿/);
        f.state.draft=null;f.assertActive=()=>{throw Error('来源已变化');};
        await assert.rejects(fn(action,f),/来源/);
        assert.equal(f.calls.length,0);
    }
});
test('场景 · 手动联动拒绝重名目标、锁定项、未处理的离场事件和自动操作',()=>{
    const value=scene.empty();
    value.current='start';value.clock=20;
    value.places=[scene.place('start','站台'),scene.place('end','候车室')];
    const to={id:'scene:enter',before:'站台',after:'候车室'};
    const when={id:'scene:advance',before:'0',after:'12'};
    assert.deepEqual(scene.targets(value).filter(r=>r.manualOnly).map(r=>r.id),[to.id,when.id]);
    const moved=scene.applyTarget(value,to);
    const next=scene.applyTarget(moved,when);
    assert.equal(next.clock,32);
    assert.equal(next.current,'end');
    assert.equal(next.places[0].left,20);
    assert.equal(value.clock,20);
    assert.equal(value.current,'start');
    for (const edit of [to,when]) assert.throws(()=>scene.applyTarget(value,{...edit,auto:true}));
    for (const after of ['12.5','0','-1','2027-01-01','+10']) assert.throws(()=>scene.applyTarget(value,{...when,after}));
    assert.throws(()=>scene.applyTarget(value,to,{locked:['end']}));
    value.places[1].left=0;
    value.events.push({id:'event',enabled:true,place:'end',delay:10,note:'有变化'});
    assert.throws(()=>scene.applyTarget(value,to),/离场/);
    value.places.push(scene.place('copy','候车室'));
    assert.throws(()=>scene.applyTarget(value,to));
});
test('人物关联 · 场景与日程只枚举启用且可分享的项目，不自动按名字绑定',()=>{
    const value=scene.empty();
    value.current='start';value.clock=540;
    value.places=[scene.place('start','站台'),scene.place('other','旅店')];
    value.places[0].people='旅人';
    value.plans.push({id:'plan',person:'旅人',place:'start',days:[],enabled:true,start:530,end:560});
    assert.deepEqual(scene.personOverview(value,'旅人'),[]);
    value.places[0].share=true;
    const rows=scene.personOverview(value,'不匹配');
    assert.deepEqual(rows.map(r=>r.ref),['place:start','plan:plan']);
    assert.deepEqual(rows.map(r=>r.subject),['旅人','旅人']);
    assert.doesNotMatch(rows[0].text,/09:00/);
    value.shareClock=true;
    assert.match(scene.personOverview(value)[0].text,/09:00/);
    value.plans[0].enabled=false;
    assert.equal(scene.personOverview(value).length,1);
});
