import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { emptyRecord } from '../core/storage.js';
import { selection } from '../host/selection.js';
import { apply, encode, emptyGraph } from '../services/progress/model.js';
import * as characters from '../apps/characters/model.js';
import { mountEditor as diceEditor } from '../apps/dice/index.js';
import { empty, makeRoll, savePreset } from '../apps/dice/model.js';
import { fixture, prefs, deferred } from './characters-dom.mjs';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });

test('人物检定 · 完整会话关闭原页面后仍可核对，跳转不写入，修改候选后不能掷骰', { skip:!dom }, async t => {
    const { window } = new dom.JSDOM('<main></main>');
    const root = window.document.querySelector('main'), life = new AbortController();
    t.after(() => { life.abort(); window.close(); });
    const key = 'chat', cards = 'amin.characters', roller = 'amin.dice', chat = [{ mes:'原文' }];
    const scope = { key, label:key, context:()=>({ chat }), assertActive(){} };
    const record = { ...emptyRecord(key), revision:1, token:'initial' };
    for (const id of [cards,roller]) record.apps[id]={ enabled:true,instance:'first-'+id };
    const directory = createDirectory(catalog,contracts);
    const models = new Map([[cards,{...characters,schema:1}]]);
    const value = { people:[{ ...characters.person('p','小海'), traits:[{id:'n',name:'观察',kind:'number',value:'60'}] }] };
    const graph = apply(emptyGraph(key), selection(scope).tokens, cards, models, {type:'edit',head:-1,value});
    const {meta,raw} = encode(graph,key,models);
    record.progress=meta;
    let writes=0, close, target, reads=0;
    const drafts=new Map(), requests=[];
    const storage = {async load(){ reads++; return structuredClone(record); },async rawProgress(){return raw;},
        async commit(){writes++;throw Error('不应写入');}};
    const session = await openSession({scope,directory,contracts,storage,signal:life.signal,drafts,
        changed(){},report(){},confirm(request){requests.push(request);return true;},
        async openApp(id,opts){
            opts.shortcutTicket.check();
            target=id;
            close();
            close=await session.mount(id,root,opts);
        }});
    close=await session.mount(cards,root);
    const get=id=>root.querySelector('[data-testid="'+id+'"]');
    assert.ok(get('characters-check-coc-0'),root.textContent);
    await get('characters-check-coc-0').onclick();
    assert.equal(target,roller,root.textContent);
    assert.ok(get('dice-roll'),root.textContent);
    assert.equal(get('dice-skill').value,'60');
    assert.equal(get('dice-label').value,'小海 · 观察');
    assert.equal(requests.length,1);
    assert.equal(writes,0);
    assert.ok(![...drafts.values()].some(entry=>entry.memory.draft));
    const initial=reads;
    get('dice-skill').value='0';
    await get('dice-roll').onclick();
    assert.ok(reads>initial,root.textContent);
    assert.match(root.textContent,/技能值需为/);
    get('dice-skill').value='60';
    chat[0].mes='另一条候选';
    await get('dice-roll').onclick();
    assert.equal(writes,0);
    assert.ok(!get('dice-history-0'));
    assert.ok(![...drafts.values()].some(entry=>entry.memory.draft));
    close();
});

function checkForm(number='16',verify=async()=>{}) {
    const preferences=prefs({presets:savePreset([],'原预设',{mode:'dnd',modifier:7},()=> 'first')});
    const value=empty();
    value.rolls.push(makeRoll(value,{mode:'dnd',modifier:-4},'old',()=>8));
    return fixture('dice',diceEditor,value,{preferences,
        shortcut:{id:'check',name:'小海',attribute:'力量',mode:'dnd',number,verify}});
}

test('人物 D20 · 默认明确显示未换算，属性分换算后加额外修正，投掷才写入最终设置',async()=>{
    const ui=checkForm();
    assert.equal(ui.get('modifier').value,'16');
    assert.match(ui.get('check-preview').textContent,/16 未换算.*总修正 \+16/);
    ui.fill('check-extra','-1');
    assert.equal(ui.get('modifier').value,'15');
    ui.fill('check-conversion','score');
    assert.equal(ui.get('modifier').value,'2');
    ui.fill('check-extra','+2');
    assert.match(ui.get('check-preview').textContent,/16 换算为 \+3.*额外修正 \+2.*总修正 \+5/);
    assert.equal(ui.get('modifier').value,'5');
    ui.fill('dc','16');
    ui.fill('advantage','advantage');
    assert.deepEqual(ui.changes,[]);
    await ui.click('roll');
    assert.equal(ui.changes.length,1,ui.last());
    assert.deepEqual(ui.value.rolls[1].settings,{mode:'dnd',modifier:5,dc:16,advantage:'advantage',
        label:'小海 · 力量',batch:1,critical:'check'});
});

test('人物 D20 · 负修正向下取整，切换规则不串值，手填、预设和历史不重复叠加',async()=>{
    const ui=checkForm('9');
    ui.fill('check-conversion','score');
    assert.equal(ui.get('modifier').value,'-1');
    ui.fill('check-extra','3');
    ui.fill('mode','coc');
    assert.equal(ui.get('skill').value,'9');
    ui.fill('mode','dnd');
    assert.equal(ui.get('modifier').value,'2');
    ui.fill('modifier','10');
    assert.equal(ui.get('check-conversion').value,'manual');
    assert.equal(ui.get('check-extra').value,'0');
    assert.ok(ui.get('check-extra').disabled);
    for (const [button,expected] of [['load-0','7'],['settings-0','-4']]) {
        ui.fill('check-conversion','score');
        ui.fill('check-extra','6');
        await ui.click(button);
        assert.equal(ui.get('modifier').value,expected);
        assert.equal(ui.get('check-conversion').value,'manual');
        assert.equal(ui.get('check-extra').value,'0');
    }
    assert.deepEqual(ui.changes,[]);
});

test('人物 D20 · 非整数、越界及投掷等待期间改动换算方式，不产生新结果',async()=>{
    const ui=checkForm();
    for (const extra of ['0.1','10000','-10001','']) {
        ui.fill('check-extra',extra);
        assert.equal(ui.get('modifier').value,'');
        assert.match(ui.get('check-preview').textContent,/整数/);
        await ui.click('roll');
        assert.match(ui.last(),/整数/);
    }
    assert.deepEqual(ui.changes,[]);
    const gate=deferred(), late=checkForm('16',()=>gate.promise);
    const task=late.click('roll');
    late.fill('check-conversion','score');
    late.fill('check-extra','13');
    assert.equal(late.get('modifier').value,'16');
    gate.resolve();
    await task;
    assert.match(late.last(),/表单已变化/);
    assert.deepEqual(late.changes,[]);
    assert.ok(!fixture('dice',diceEditor,empty()).find('check-conversion'));
});
