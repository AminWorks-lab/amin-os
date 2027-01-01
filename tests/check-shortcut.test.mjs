import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { selection } from '../host/selection.js';
import { createShortcuts } from '../services/progress/shortcuts.js';
import * as people from '../apps/characters/model.js';
import * as status from '../apps/status/model.js';
import * as dice from '../apps/dice/model.js';
import { mountEditor as characters } from '../apps/characters/index.js';
import { mountEditor as rolls } from '../apps/dice/index.js';
import { fixture, deferred, prefs } from './characters-dom.mjs';

const cards = 'amin.characters', roller = 'amin.dice', world = 'amin.status';
const chosen = { kind:'trait', key:'t2', expected:'55', mode:'coc' };

function setup({ readOnly = false, disable, missing } = {}) {
    const directory = createDirectory(catalog, contracts);
    const base = { token:'initial', apps:Object.fromEntries([cards, roller, world]
        .map(id => [id, { enabled:id !== disable, instance:id }])), preferences:{} };
    if (missing) delete base.apps[missing];
    const value = { people:[people.person('other', '甲'), {
        ...people.person('p', '甲'), identity:'隐私', traits:[
            { id:'t1', name:'敏捷', kind:'number', value:'12' },
            { id:'t2', name:'敏捷', kind:'number', value:'55' },
            { id:'t3', name:'私人文字', kind:'text', value:'55' },
        ], links:[{ target:'s',name:'精力' }],
    }] };
    const numbers = { groups:[{id:'g',title:'状态',fields:[{id:'s',type:'number',name:'体力',value:'-2'}]}] };
    const chat = [{ mes:'初始' }], life = new AbortController(), drafts = new Map();
    const scope = {key:'甲',label:'聊天',context:()=>({chat}),assertActive(){life.signal.throwIfAborted();}};
    const h = {base, stored:structuredClone(base), chat, life, value, numbers, requests:[], writes:0,
        dirty(id) { drafts.set(id,{memory:{draft:{entries:{[selection(scope).key]:{}}}}}); } };
    const shortcuts = createShortcuts({
        directory, scope, drafts, current:()=>base, enabled:id=>base.apps[id]?.enabled,
        async inspect(ids, check, {ticket,matches}) {
            const entries = new Map([[cards, {model:people,value}], [world,{model:status,value:numbers}]]);
            assert.deepEqual(ids,ids.includes(world) ? [cards,world] : [cards]);
            const current = () => { check(); ticket.assertActive(); };
            return { entries, check:current, label:'候选', async verify() {
                current();
                if (!matches(h.stored)) throw Error('资料已变化');
            } };
        },
        async confirm(request) { h.requests.push(request); return h.answer?.() ?? true; },
        async openApp(id, opts) {
            assert.equal(id,roller);
            opts.shortcutTicket.check();
            h.handle = opts.shortcutTicket;
            h.transition?.();
            const take = await shortcuts.take(id,h.handle);
            h.shortcut = take();
            h.dice = fixture('dice',rolls,dice.empty(),{shortcut:h.shortcut,save:()=>h.writes++});
        },
    });
    h.routes = shortcuts.bind(cards,()=>{},life.signal);
    const batch = { open: async () => ({assertActive(){}, owners:[{id:world,targets:status.targets(numbers)}]}) };
    h.ui = fixture('characters',characters,structuredClone(value),{readOnly, shortcuts:h.routes, batch, focusId:'p'});
    h.open = choice => h.routes.open('check','p',undefined,choice ?? chosen);
    return h;
}

test('人物数字 · 同名人物、同名属性按标识选择，只预填选中值，核对规则后才写骰点',async()=>{
    const h = setup();
    assert.ok(!h.ui.find('check-dnd-2'));
    await h.ui.click('check-coc-1');
    assert.ok(h.dice,h.ui.last());
    assert.match(h.requests[0].description,/甲（第2项）.*敏捷（第2项）.*CoC 7.*55/);
    assert.doesNotMatch(JSON.stringify([h.shortcut,h.requests]),/隐私|私人文字|t2|精力/);
    assert.throws(h.handle.check,{code:'EXPIRED'});
    assert.equal(h.dice.get('mode').value,'coc');
    assert.equal(h.dice.get('skill').value,'55');
    assert.equal(h.dice.get('modifier').value,'55');
    assert.equal(h.dice.value.rolls.length,0);
    assert.equal(h.writes,0);
    assert.deepEqual(h.ui.changes,[]);
    assert.deepEqual(h.dice.changes,[]);
    h.dice.fill('difficulty','hard');
    await h.dice.click('roll');
    assert.equal(h.writes,1,h.dice.last());
    assert.equal(h.dice.value.rolls[0].settings.difficulty,'hard');
    assert.equal(h.dice.value.rolls[0].settings.skill,55);
    assert.equal(h.dice.find('copy-0'),undefined);
});

test('人物数字 · 绑定数字须先读取，禁止未写回、锁定或失效来源，D20 直接取修正', async()=>{
    const h = setup();
    assert.ok(!h.ui.find('check-bound-dnd-0'));
    await h.ui.click('load-numbers');
    h.ui.fill('number-0','10');
    await h.ui.click('check-bound-dnd-0');
    assert.match(h.ui.last(),/未写回/);
    h.ui.fill('number-0','-2');
    await h.ui.click('check-bound-dnd-0');
    assert.ok(h.dice,h.ui.last());
    assert.equal(h.dice.get('label').value,'甲（第2项） · 精力');
    assert.equal(h.dice.get('modifier').value,'-2');
    assert.equal(h.dice.get('mode').value,'dnd');
    assert.equal(h.dice.get('critical').value,'check');
    assert.equal(h.dice.get('dc').value,'');
    assert.equal(h.writes,0);
    const choice = {kind:'bound',key:'s',expected:'-2',mode:'dnd'};
    const locked = setup();
    locked.base.preferences[world] = {value:{locked:['s']}};
    await assert.rejects(locked.open(choice),/锁定/);
    await assert.rejects(setup({disable:world}).open(choice),/启用/);
    await assert.rejects(setup().open({...choice,expected:'5'}),/已变化/);
    await assert.rejects(setup().open({...choice,mode:'coc'}),/技能值/);
});

test('人物数字 · 停用、卸载、只读、取消和伪造来源均不打开检定',async()=>{
    for (const opts of [{disable:roller},{missing:roller},{readOnly:true}]) {
        assert.equal(setup(opts).ui.find('check-dnd-1'),undefined);
    }
    const h=setup();
    await assert.rejects(h.open({...chosen,key:'t3'}),/数字属性/);
    await assert.rejects(h.open({...chosen,expected:'98'}),/已变化/);
    await assert.rejects(h.open({...chosen,mode:'generic'}),/检定方式/);
    await assert.rejects(h.routes.open('check','other',undefined,chosen),/数字属性/);
    assert.equal(h.requests.length,0);
    h.answer=()=>false;
    assert.equal(await h.open(),false);
    assert.equal(h.dice,undefined);
    const history=fixture('dice',rolls,dice.empty(),{readOnly:true,shortcut:{id:'check'}});
    assert.ok(!history.find('mode') && !history.find('roll'));
});

test('人物数字 · 各方草稿、确认中改选人物、停用、换候选和过期实例均阻止传递',async()=>{
    for (const id of [cards,roller,world]) {
        const h=setup();
        h.dirty(id);
        await assert.rejects(h.open(id===world?{kind:'bound',key:'s',mode:'dnd',expected:'-2'}:chosen),{code:'DIRTY'});
        assert.equal(h.requests.length,0);
    }
    const dirty=setup();
    dirty.ui.fill('value-1','10');
    await dirty.ui.click('check-coc-1');
    assert.match(dirty.ui.last(),/先保存/);
    const h=setup();
    h.answer=()=>{h.ui.fill('select','other');return true;};
    await h.ui.click('check-coc-1');
    assert.equal(h.dice,undefined);
    for(const change of [x=>{x.chat[0].mes='重生成';}, x=>{x.stored.apps[roller].enabled=false;},
        x=>{x.stored.apps[cards].instance='另一个实例';}, x=>x.life.abort()]){
        const x=setup();
        x.answer=()=>{change(x);return true;};
        await assert.rejects(x.open());
        assert.equal(x.dice,undefined);
    }
    const gone=setup();
    gone.transition=()=>{delete gone.stored.apps[cards];};
    await assert.rejects(gone.open());
    assert.equal(gone.dice,undefined);
});

test('人物数字 · 打开表单后再换候选、撤销授权、修改表单或关闭，不会生成骰点',async()=>{
    for(const change of [x=>{x.chat[0].mes='重生成';},x=>{x.stored.apps[cards].enabled=false;},x=>x.life.abort()]){
        const x=setup();
        await x.open();
        change(x);
        await x.dice.click('roll');
        assert.equal(x.writes,0);
        assert.deepEqual(x.dice.changes,[]);
    }
    for(const change of [ui=>ui.fill('skill','10'),ui=>ui.dispose()]){
        const pending=deferred();
        const ui=fixture('dice',rolls,dice.empty(),{shortcut:{id:'check',name:'甲',attribute:'气力',number:'70',
            mode:'coc',verify:()=>pending.promise}});
        const task=ui.click('roll');
        change(ui);
        pending.resolve();
        await task;
        assert.deepEqual(ui.changes,[]);
    }
});

test('固定骰点 · 明确点击才复制已保存结果，无权限时给出手动复制提示',async()=>{
    const value=dice.empty(), record=dice.makeRoll(value,{formula:'1d6'},'fixed',()=>4);
    value.rolls.push(record);
    const ui=fixture('dice',rolls,value);
    const copied=[];
    await ui.click('copy-0');
    assert.match(ui.last(),/手动复制/);
    ui.root.ownerDocument.defaultView={navigator:{clipboard:{writeText:text=>copied.push(text)}}};
    assert.equal(copied.length,0);
    await ui.click('copy-0');
    assert.deepEqual(copied,[dice.replay(record).text]);
    assert.deepEqual(ui.changes,[]);
});

test('骰子预设 · 载入后可更新、改名或另存，取消和确认期间变更均不写回',async()=>{
    const original=dice.savePreset([],'原预设',{mode:'dnd',modifier:5},()=> 'initial');
    const preferences=prefs({presets:original,links:[]});
    let answer=()=>false;
    const ui=fixture('dice',rolls,dice.empty(),{preferences,confirm:()=>answer()});
    assert.ok(ui.get('update-preset').hidden);
    await ui.click('load-0');
    assert.equal(ui.get('preset-name').value,'原预设');
    ui.fill('preset-name','新版');
    ui.fill('modifier','7');
    await ui.click('update-preset');
    assert.equal(preferences.read().version,0);
    answer=()=>{ui.fill('modifier','8');return true;};
    await ui.click('update-preset');
    assert.match(ui.last(),/重新核对/);
    assert.equal(preferences.read().version,0);
    answer=()=>true;
    await ui.click('update-preset');
    const updated=preferences.read().value;
    assert.equal(updated.presets[0].id,'initial');
    assert.equal(updated.presets[0].name,'新版');
    assert.equal(updated.presets[0].settings.modifier,8);
    assert.deepEqual(updated.links,[]);
    await ui.click('load-0');
    ui.fill('preset-name','副本');
    await ui.click('save-preset');
    assert.equal(preferences.read().value.presets.length,2);
    assert.deepEqual(ui.changes,[]);
});
