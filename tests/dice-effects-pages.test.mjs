import test from 'node:test';
import assert from 'node:assert/strict';
import { pages } from '../ui/pages.js';
import { mountEditor as mountDice } from '../apps/dice/index.js';
import { mountEditor as mountEffects } from '../apps/effects/index.js';
import * as dice from '../apps/dice/model.js';
import * as effects from '../apps/effects/model.js';
import { defaults, definition } from '../apps/effects/library.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const run = (name, body) => test('骰子和能力分页 · ' + name, {skip: !dom}, body);

function mount(t, prefix, value, extra={}) {
    const { window } = new dom.JSDOM('<main></main>');
    const root=window.document.querySelector('main'), life=new AbortController(), changes=[], notices=[], decisions=[];
    let n=0;
    const close=(prefix==='dice' ? mountDice : mountEffects)(root, {
        value, saved:structuredClone(value), signal:life.signal, pages,
        newId:()=> 'new'+(++n), change(next){ changes.push(structuredClone(next)); },
        notice(message){ notices.push(message); }, confirm:async request=>{decisions.push(request);return false;},
        ...extra,
    });
    t.after(()=>{ life.abort();close();window.close(); });
    const find=key=>root.querySelector('[data-testid="'+prefix+'-'+key+'"]');
    function get(key) { const el=find(key); assert.ok(el,key+' '+root.textContent.slice(-200));return el; }
    async function click(key) {
        const el=get(key);
        assert.equal(el.closest('[data-amin-offpage]'),null,key);
        await el.onclick();
    }
    function fill(key,value) {
        const el=get(key);
        el.value=value;
        el.dispatchEvent(new window.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
    }
    return { root, find, get, click, fill, changes, decisions, notices };
}

function sample() {
    const value=dice.empty();
    for (let i=0;i<8;i++) value.rolls.push(dice.makeRoll(value,{formula:'d6',label:'记录'+i},'r'+i,()=>3));
    return dice.receipt(value,{id:'settled',name:'旅行',lines:['车票'],rollId:'r0',createdAt:1});
}

run('掷骰页不展示历史和结算，切换保留表单、跨历史页勾选和临时授权',async t=>{
    let opens=0;
    const ui=mount(t,'dice',sample(),{
        host:{ input(){},setInput(){} },
        batch:{ async open(){ opens++; return { owners:[{id:'amin.status',name:'状态面板',
            targets:[{id:'hp',kind:'number',title:'体力',value:'12'}]}],assertActive(){} }; } },
    });
    assert.equal(ui.get('tab-roll').getAttribute('aria-selected'),'true');
    assert.ok(ui.get('records').hasAttribute('data-amin-offpage'));
    assert.ok(ui.get('action-form').hasAttribute('data-amin-offpage'));
    ui.fill('formula','4d8');
    await ui.click('tab-history');
    ui.get('select-0').click();
    await ui.click('next');
    ui.get('select-1').click();
    await ui.click('tab-settle');
    assert.equal(opens,0);
    await ui.click('connect');
    ui.fill('action-name','未提交的行动');
    await ui.click('tab-roll');
    assert.equal(ui.get('formula').value,'4d8');
    await ui.click('tab-settle');
    assert.equal(ui.get('action-name').value,'未提交的行动');
    assert.equal(opens,1);
    await ui.click('tab-history');
    assert.ok(ui.get('select-1').checked);
    assert.match(ui.get('append-selected').textContent,/2 批/);
    await ui.click('settings-1');
    assert.equal(ui.get('tab-roll').getAttribute('aria-selected'),'true');
    assert.equal(ui.get('label').value,'记录0');
    assert.deepEqual(ui.changes,[]);
});

run('定位骰点或回执优先于上次页签，历史只读不生成操作，重掷回到结果',async t=>{
    const memory=new Map([['dice','settle']]);
    const options={pages:(parent,config)=>pages(parent,config,memory)};
    const old=mount(t,'dice',sample(),{...options,focusId:'r0'});
    assert.equal(old.get('tab-history').getAttribute('aria-selected'),'true');
    assert.equal(old.get('focus').closest('[data-amin-offpage]'),null);
    await old.click('reroll-1');
    assert.equal(memory.get('dice'),'roll');
    assert.equal(old.changes.length,1);
    assert.equal(old.get('fixed').textContent,'待保存');
    const receipt=mount(t,'dice',sample(),{...options,focusId:'settled'});
    assert.equal(receipt.get('tab-settle').getAttribute('aria-selected'),'true');
    assert.ok(receipt.get('receipt-0').closest('details').open);
    const history=mount(t,'dice',sample(),{readOnly:true,focusId:'r0'});
    assert.ok(history.find('focus') && history.find('history-1'));
    assert.ok(!history.find('tabs') && !history.find('roll') && !history.find('connect'));
});

const skill=(id,name)=>({...definition(id),name,original:'原文',command:id,scope:'甲板',mode:'direct'});
const library=skills=>({read:()=>({value:{...defaults(),skills},version:1})});

run('能力首页直接进入发动表单，同名按标识选择，隐藏与回收项不出现，取消保留手写内容',async t=>{
    const skills=[skill('a','照明'),skill('b','照明'),{...skill('c','秘密'),hidden:true},{...skill('d','删除'),deleted:true}];
    const ui=mount(t,'effects',effects.empty(),{preferences:library(skills)});
    assert.deepEqual(Array.from(ui.get('quick-skill').options,row=>row.value),['a','b']);
    ui.fill('quick-skill','b');
    await ui.click('quick-launch');
    assert.equal(ui.get('use-command').value,'b');
    ui.fill('use-user','小海');
    await ui.click('library');
    assert.equal(ui.decisions.length,1);
    assert.equal(ui.get('use-user').value,'小海');
    assert.deepEqual(ui.changes,[]);
    const single=mount(t,'effects',effects.empty(),{preferences:library([skills[0]])});
    await single.click('quick-0');
    assert.equal(single.get('use-command').value,'a');
    assert.deepEqual(single.changes,[]);
});

run('空库首页可以手写或选书，旧时钟草稿仍受保护，历史仅显示原记录',async t=>{
    const host={bookLibrary:{async list(){return {books:[],complete:true};}}};
    const ui=mount(t,'effects',effects.empty(),{host,preferences:library([])});
    assert.ok(ui.find('new') && ui.find('books'));
    ui.fill('clock','43');
    await ui.click('books');
    assert.equal(ui.decisions.length,1);
    assert.equal(ui.get('clock').value,'43');
    const item=skill('a','照明');
    const value=effects.launch(effects.empty(),item,{...effects.activation(item),user:'甲'},'record');
    const ended=effects.maintain(value,'record','end');
    const historical=mount(t,'effects',ended,{host,readOnly:true});
    assert.match(historical.root.textContent,/已解除或到期.*照明/);
    for (const key of ['new','books','quick-0','library','remove-0']) assert.ok(!historical.find(key));
});
