import assert from 'node:assert/strict';
import test from 'node:test';
import * as scene from '../apps/scene/model.js';
import * as journal from '../apps/journal/model.js';
import * as inventory from '../apps/inventory/model.js';
import * as status from '../apps/status/model.js';
import * as people from '../apps/characters/model.js';
import * as effects from '../apps/effects/model.js';
import { definition } from '../apps/effects/library.js';
import * as dice from '../apps/dice/model.js';
import { transaction } from '../services/progress/batch.js';
import { add, buildAction, checkConfig, resources, targetKey } from '../apps/dice/settlement.js';

const S = 'amin.status', P = 'amin.characters', I = 'amin.inventory', J = 'amin.journal';
const T = 'amin.scene', E = 'amin.effects', D = 'amin.dice';
const models = { [S]:status, [P]:people, [I]:inventory, [J]:journal, [E]:effects, [T]:scene, [D]:dice };
const cash = targetKey(I, 'purse.balance'), ticket = targetKey(I,'ticket.quantity');
const health = targetKey(S,'hp.current'), focus = targetKey(P, 'trait:focus');
const change = (key,amount,mode='cost') => ({ key, amount, mode });

function setup() {
    const state = Object.fromEntries(Object.entries(models).map(([id,model]) => [id, model.empty()]));
    state[S].groups.push({ id:'group',title:'旅人',fields:[
        {id:'hp', name:'精力', type:'progress', value:{current:'10',max:'20'}},
    ] });
    const person = people.person('user','旅人');
    person.traits.push({ id:'focus', name:'专注', kind:'number', value:'16' });
    state[P].people.push(person);
    state[I] = inventory.transact(state[I], { type:'account', id:'purse', data:{name:'钱包',owner:'旅人',unit:'元'}, amount:'10.00' });
    state[I] = inventory.transact(state[I], { type:'add', id:'ticket', data:{
        name:'车票', owner:'旅人', mode:'consume', charges:0, quantity:2, slot:'', layer:'', appearance:'',
        action:'', condition:'', damage:'',
    } });
    state[T].clock = 30;
    state[J].records.push({ ...journal.record('mail','task','递送邮件'),reward:'一元' });
    state[D].rolls.push(dice.makeRoll(state[D],{ formula:'d20' },'roll1', () => 18, 1));
    const skill = definition('sprint',{title:'快跑',text:'每十分钟消耗一点精力'});
    const fields = { user:'旅人', mode:'direct', target:'', scope:'路上', command:'', condition:'到站', notify:false, locked:false, rule:'' };
    state[E] = effects.launch(effects.advance(state[E],0), skill, fields, 'running',
        { app:S, target:'hp.current', interval:10, delta:'-1', scale:false });
    for (const [owner, model] of Object.entries(models)) assert.equal(model.validate(state[owner]), true);
    return state;
}

function authorized(state) {
    return {
        assertActive() {},
        owners:Object.entries(state).map(([id,v]) => ({ id, name:id, targets:models[id].targets?.(v) ?? [] })),
        query(id, method, arg) { return structuredClone(models[id][method](state[id], arg)); },
    };
}

// Exercise the actual per-app validation functions on a detached preview.
// Atomic storage and permission guards are covered by the platform batch tests.
function preview(state, commands) {
    const values = structuredClone(state);
    for (const {owner,method,arg} of commands) {
        const model = models[owner];
        if (method === 'advance') values[owner] = model.advance(values[owner], arg.minutes, arg.reason);
        else if (method === 'settle') values[owner] = model.settle(values[owner], arg.selected, arg.nowMinutes);
        else values[owner] = model[method](values[owner],arg);
        assert.equal(model.validate(values[owner]),true);
    }
    return values;
}

function request(state, draft, id = 'batch1') {
    return buildAction(resources(authorized(state)), { name:'交付', ...draft },state[D],id,5);
}
function full() {
    return { minutes:'20', rollId:'roll1', changes:[change(ticket,'1'), change(health,'2'),
        change(focus,'+2','delta'), change(cash,'1.25','reward')],
        task:{id:'mail',progress:'100',status:'done',claim:true}, cycles:['running'] };
}

function platformTx(state, submit, options = {}) {
    return transaction({
        source:D, prefs:() => ({}), assertActive() {},
        list:Object.keys(state).map(id => ({ id, name:id })),
        frame:{
            entries:new Map(Object.entries(state).map(([id,value]) => [id,{value,model:models[id]}])),
            key:'station-A', head:1, receipts:new Map(), check() {}, async verify() {}, submit,
        },
        ...options,
    });
}

test('真实平台批次先取消再确认，七个应用同时提交且回执与原预览一致，重复确认被阻止', async () => {
    const state = setup(), original = structuredClone(state);
    const calls = [];
    const tx = platformTx(state, async result => { calls.push(result); return calls.length > 1; });
    const commands = buildAction(resources(tx), {name:'交付', ...full()}, state[D], 'batch1', 5);
    assert.equal(tx.validate(commands), true);
    assert.equal(await tx.commit(commands,'交付'), false);
    assert.equal(await tx.commit(commands,'交付'), true);
    assert.deepEqual(calls[0], calls[1]);
    assert.deepEqual(calls[1].values, preview(state,commands));
    await assert.rejects(tx.commit(commands), /已经完成/);
    assert.equal(calls.length, 2);
    assert.deepEqual(state,original);
});

test('真实平台批次阻止提交前切聊天、回执不一致、权限收回和重复提交', async () => {
    const state = setup(), commands = request(state,full());
    let active = true;
    const refuse = () => assert.fail('不可提交');
    const tx = platformTx(state, refuse, { assertActive() { if (!active) throw Error('切聊天'); } });
    const wrong = structuredClone(commands);
    wrong.at(-1).arg.id = 'other';
    await assert.rejects(tx.commit(wrong), /回执不匹配/);
    const limited = platformTx(state, refuse, {permitted: id => id !== I});
    await assert.rejects(limited.commit(commands), /未授权/);
    const pending = tx.commit(commands);
    const duplicate = tx.commit(commands);
    active = false;
    await Promise.all([assert.rejects(duplicate, /正在处理/), assert.rejects(pending,/切聊天/)]);
});

test('七个真实应用模型共同核对一次行动和周期，预览不能改变原值，重新预览没有随机性', () => {
    const state = setup(), original = structuredClone(state);
    const commands = request(state,full());
    assert.deepEqual(new Set(commands.map(c => c.owner)),new Set(Object.keys(models)));
    const hp = commands.filter(c => c.arg.id === 'hp.current');
    assert.equal(hp.length,1);
    assert.equal(hp[0].arg.before,'10');
    assert.equal(hp[0].arg.after,'5');
    const result = preview(state, commands);
    assert.deepEqual(state,original);
    assert.deepEqual(preview(state, request(state, full())),result);
    assert.equal(result[S].groups[0].fields[0].value.current,'5');
    assert.equal(result[I].accounts[0].balance,1125);
    assert.equal(result[I].items[0].quantity,1);
    assert.equal(result[P].people[0].traits[0].value,'18');
    assert.equal(result[J].records[0].receipt,'batch1');
    assert.equal(result[T].clock,50);
    assert.equal(result[E].effects[0].cycle.next,40);
    assert.equal(effects.pending(result[E],50)[0].cycles,2);
    assert.match(dice.actionText(result[D].actions[0],result[D]), /已结算.*钱包.*车票|已结算.*车票.*钱包/su);
    assert.deepEqual(result[D].rolls, state[D].rolls);
    assert.throws(() => preview(result,commands), /原值|批次|变化/);
    assert.throws(() => request(result,full(),'batch2'), /已领取/);
});

test('仅推进场景不自动结算，选择周期不借用现实时间，目标缺失时整组停止', () => {
    const state = setup();
    const later = preview(state, request(state,{ minutes:60 }));
    assert.equal(later[T].clock,90);
    assert.deepEqual(later[S],state[S]);
    assert.deepEqual(later[E],state[E]);
    const cycles = preview(later, request(later,{ cycles:['running'] },'next'));
    assert.equal(cycles[S].groups[0].fields[0].value.current,'1');
    assert.deepEqual(effects.pending(cycles[E],90),[]);
    assert.throws(() => request(cycles,{ cycles:['running'] },'late'),/周期/);
    delete state[S];
    assert.throws(() => request(state,{ cycles:['running'],minutes:60 }),/目标|锁定/);
    state[T].clock = null;
    assert.throws(() => request(state,{ minutes:60 }),/时钟/);
    state[E].clock = 40;
    state[T].clock = 30;
    const resourcesNow = resources(authorized(state));
    assert.match(resourcesNow.warning,/时钟/);
    assert.equal(resourcesNow.pending.length,0);
});

test('手动消耗和周期合计不足时拒绝，用同一行动的奖励不能填补不足', () => {
    const state = setup(), before = structuredClone(state);
    assert.throws(() => request(state,{ changes:[change(health,'8')],cycles:['running'] }),/不足/);
    assert.throws(() => request(state,{ changes:[change(cash,'11'),change(cash,'20','delta')] }),/不足/);
    assert.throws(() => request(state,{ changes:[change(ticket,'2'),change(ticket,'1')] }),/不足/);
    assert.throws(() => request(state,{ changes:[change(ticket,'-1')] }),/正数/);
    assert.throws(() => request(state,{ changes:[change(health,'0','delta')] }),/不能为零/);
    assert.throws(() => request(state,{ cycles:['running','running'] }),/重复/);
    assert.deepEqual(state,before);
});

test('晚发现的任务、锁定、效果、背包精度或目标冲突都不在原模型上留下部分变更', () => {
    for (const mutate of [
        state => state[I].items[0].locked = true,
        state => state[J].records[0].receipt = 'prior',
        state => state[P].people[0].traits[0].value = '17',
        state => state[E].effects[0].cycle.next = 20,
        state => state[D].rolls = [],
    ]) {
        const state = setup(), commands = request(state,full());
        mutate(state);
        const before = structuredClone(state);
        assert.throws(() => preview(state,commands));
        assert.deepEqual(state,before);
    }
    const state = setup();
    assert.throws(() => preview(state,request(state,{changes:[change(cash,'0.003')]})),/两位/);
    assert.throws(() => preview(state,request(state,{changes:[change(ticket,'0.5')]})),/整数/);
});

test('任务完成和领奖分别发起，不解释说明文字，不重复发放，奖励项必须单独确认', () => {
    const state = setup();
    const task = {id:'mail',progress:100,status:'done',claim:false};
    const done = preview(state,request(state,{task}));
    assert.equal(done[J].records[0].receipt,'');
    assert.deepEqual(done[I],state[I]);
    assert.throws(() => request(state,{ task:{ ...task,progress:99 } }),/100/);
    assert.throws(() => request(state,{ task:{ ...task,claim:true } }),/至少一项/);
    const changes = [change(cash,'1.00','reward')];
    assert.throws(() => request(state,{ task,changes }),/勾选/);
    const claim = { task:{...task,claim:true},changes };
    const paid = preview(done,request(done,claim,'reward1'));
    assert.equal(paid[I].accounts[0].balance,1100);
    assert.equal(paid[J].records[0].receipt,'reward1');
    assert.throws(() => request(paid,claim,'reward2'),/已领取/);
});

test('功能可单装，缺失应用、只读数值和旧事务都不能触发对应结算', () => {
    const state = { [D]: dice.empty() };
    const source = resources(authorized(state));
    assert.equal(source.fields.size,0);
    assert.equal(source.nowMinutes,null);
    assert.deepEqual(source.pending,[]);
    assert.throws(() => request(state,{}),/实际变化/);
    assert.throws(() => request(state,{changes:[change(health,1)]}),/锁定/);
    assert.throws(() => request(state,{minutes:10}),/时钟/);
    assert.throws(() => resources({assertActive(){throw Error('聊天切换');}}),/聊天切换/);
    const populated = setup();
    populated[I].accounts[0].locked = true;
    assert.equal(resources(authorized(populated)).fields.has(cash),false);
});

test('属性分换算需要明确选用，额外调整与百分骰难度一致，不能偷偷取整', () => {
    const field = resources(authorized(setup())).fields.get(focus);
    assert.equal(checkConfig(field,{mode:'dnd',conversion:'score',extra:'2'}).modifier,5);
    assert.equal(checkConfig(field,{mode:'dnd',conversion:'modifier',extra:'-1'}).modifier,15);
    const coc = checkConfig(field,{mode:'coc',difficulty:'hard',bonus:'1',extra:'5'});
    assert.equal(coc.skill,21);
    assert.equal(coc.bonus,1);
    assert.equal(coc.difficulty,'hard');
    assert.throws(() => checkConfig(field,{mode:'dnd'}),/请选择/);
    assert.throws(() => checkConfig(field,{mode:'coc',extra:'.5'}),/整数/);
    assert.throws(() => checkConfig({value:'3.5'},{mode:'dnd',conversion:'score'}),/整数/);
});

test('结算保留十进制精度、尾零和大数值，拒绝指数和多余标点', () => {
    assert.equal(add('9007199254740993.70','-.10'),'9007199254740993.60');
    assert.equal(add('-1.2','+1.20'),'0.00');
    assert.equal(add('0.10','0.20'),'0.30');
    for(const v of ['','1.', '1e2', '1.2.3', '1 2','9'.repeat(81)]) assert.throws(() => add(v,'0'));
});
