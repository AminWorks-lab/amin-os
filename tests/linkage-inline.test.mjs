import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { activate } from '../apps/linkage/index.js';
import { canAutoStatus } from '../services/analysis.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const ui = (name, body) => test(name, { skip: !dom }, body);
const owner = 'amin.status';
const row = {floor:2, candidate:'A',revision:'rev',text:'小夏现在位于车站，人数为3。'};
const field = (id,name,kind,value,mode)=>({owner,id,name:'状态',kind,mode,value,
    title:'小夏 · '+name,key:JSON.stringify([owner,id])});
const place = field('place','位置','text','旅馆','auto');
const count = field('count','人数','number','2','auto');
const output = (...changes)=>JSON.stringify({events:[{quote:row.text,reason:'到站',changes}]});
const moved = {field:'F1',after:'车站'}, arrived = {field:'F2',after:'3'};

function setup(t) {
    const life = new AbortController();
    const e = { requests:[], saved:[], auto:[], notices:[], reopened:[], fields:[place,count], applied:new Set(), row:{...row},
        grant:{id:'grant',fields:[place,count],delivery:'inline',includeUser:false,limit:1000} };
    const tx = {label:'当前候选',version:1,owners:[{id:owner,name:'状态',targets:[place,count,
        field('hidden','未授权','text','绝密内容','review')]}],
        assertActive(){life.signal.throwIfAborted();},async verify(){this.assertActive();},validate(){},
        applied:(_,id)=>e.applied.has(id),canApplyAutomatic:()=>e.permit !== false,
        applyAutomatic:async commands=>e.auto.push(commands),
        async commit(commands,label,options){await options.verify();e.saved.push(commands);return true;}};
    e.app=activate({
        signal:life.signal,assertActive:tx.assertActive,notify:text=>e.notices.push(text),
        batch:{async open(){return tx;}},
        analysis:{current:()=>e.grant,permitted:()=>e.permission !== false,canAutoStatus,
            async reopen(id,signal){signal.throwIfAborted();e.reopened.push(id);return tx;},
            fixedChars:()=>{throw Error('同次生成不可使用独立预设');},
            async enable(options){e.authorized=options;return true;}},
        host:{timeline:()=>[{isUser:true,text:'用户说明'},e.row],
            async generate(prompt,opts){
                await e.delay;
                await opts.verify();
                if(e.cancel) throw Error('已取消');
                e.requests.push({prompt,opts});
                return e.response ?? output(moved);
            }},
    });
    e.reply = inlineOutput=>e.app.afterReply({tx,fields:e.fields,limit:e.grant.limit,
        inlineOutput,request(){e.requests.push('不应请求');}});
    e.mount = ()=>{
        const win = new dom.JSDOM('<main></main>').window, root=win.document.querySelector('main');
        e.get = id=>root.querySelector('[data-testid="link-'+id+'"]');
        e.click = async id=>{assert.ok(e.get(id),id);e.get(id).click();await tick();};
        e.app.mount(root);
        t.after(()=>win.close());
    };
    t.after(()=>life.abort());
    return e;
}

test('同次生成只用返回段，整批符合授权时一起保存，不再请求模型',async t=>{
    const e=setup(t);
    assert.match(e.app.inlinePrompt(e.fields,'0'.repeat(32)),/AMINOS:/u);
    await e.reply(output(moved,arrived));
    assert.equal(e.auto[0].length,2);
    assert.equal(e.app.suggestions(),null);
    await e.reply('');
    await e.reply(undefined);
    assert.equal(e.requests.length,0);
    assert.equal(e.auto.length,1);
});

test('混合权限、授权判断未通过、截断恢复均整批人工核对，越界编号不可写',async t=>{
    const e=setup(t);
    e.fields=[place,{...count,mode:'review'}];
    await e.reply(output(moved,arrived));
    assert.equal(e.app.suggestions().events[0].descriptions.length,2);
    e.fields=[place,count];
    e.permit=false;
    await e.reply(output(moved));
    assert.ok(e.app.suggestions());
    e.permit=true;
    await e.reply(output(moved).slice(0,-2));
    assert.ok(e.app.suggestions());
    await e.reply(output({field:'F3',after:'3'}));
    assert.equal(e.app.suggestions(),null);
    assert.equal(e.auto.length,0);
    assert.equal(e.requests.length,0);
});

ui('新授权默认同次，无独立预设或用户输入。切换独立分析降低文本字段权限',async t=>{
    const e=setup(t);
    e.grant=null;
    e.mount();
    await e.click('automatic');
    await e.click('start');
    assert.equal(e.get('delivery').value,'inline');
    assert.equal(e.get('input').disabled,true);
    await e.click('auto-status');
    assert.equal(e.get('field-0').value,'auto');
    assert.equal(e.get('field-1').value,'auto');
    assert.match(e.get('auto-estimate').textContent,/同次生成附加提示/u);
    assert.equal(e.authorized,undefined);
    e.get('delivery').value='separate';
    e.get('delivery').onchange();
    assert.equal(e.get('field-0').value,'review');
    assert.equal(e.get('field-1').value,'auto');
    await e.click('input');
    e.get('delivery').value='inline';
    e.get('delivery').onchange();
    await e.click('authorize');
    assert.equal(e.authorized.delivery,'inline');
    assert.equal(e.authorized.includeUser,false);
    assert.equal(e.requests.length,0);
});

ui('手动再分析只发已授权未入账字段，跳过分析预设和用户输入，必须核对保存',async t=>{
    const e=setup(t);
    e.grant={...e.grant,delivery:'separate',includeUser:true};
    e.applied.add('count');
    e.mount();
    assert.equal(e.requests.length,0);
    await e.click('reanalyze');
    assert.equal(e.requests.length,1,e.get('notice').textContent);
    const [{prompt,opts}]=e.requests;
    assert.equal(opts.inputOnly,true);
    assert.ok(prompt.includes(row.text));
    assert.match(prompt,/旅馆/u);
    assert.doesNotMatch(prompt,/用户说明|绝密内容|小夏 · 人数/u);
    assert.equal(e.saved.length,0);
    assert.ok(e.get('review'));
    await e.click('save');
    assert.equal(e.saved.length,1);
    assert.equal(e.auto.length,0);
    e.applied.add('place');
    await e.click('reanalyze');
    assert.equal(e.requests.length,1);
    assert.match(e.get('notice').textContent,/已处理/u);
});

ui('手动再分析时授权失效、审批期切换候选、保存前撤权均停止',async t=>{
    const e=setup(t);
    e.mount();
    e.permission=false;
    await e.click('reanalyze');
    assert.equal(e.requests.length,0);
    e.permission=true;
    const gate=Promise.withResolvers();
    e.delay=gate.promise;
    await e.click('reanalyze');
    e.row.candidate='B';
    gate.resolve();
    await tick();
    assert.equal(e.requests.length,0);
    assert.equal(e.get('review'),null);
    e.row.candidate='A';
    await e.click('reanalyze');
    e.grant=null;
    await e.click('save');
    assert.equal(e.saved.length,0);
});

ui('待审时取消、空结果、错误保留勾选，只有新整批有效时替换，重开仍须手动确认',async t=>{
    const e=setup(t);
    e.permit=false;
    await e.reply(output(arrived));
    e.mount();
    await e.click('event-0');
    const old=e.get('review');
    const verify=()=>{
        assert.equal(e.get('review'),old);
        assert.equal(e.get('event-0').checked,false);
        assert.match(e.app.suggestions().events[0].descriptions[0],/人数/u);
        assert.equal(e.saved.length,0);
        assert.equal(e.auto.length,0);
    };
    e.cancel=true;
    await e.click('reanalyze');
    verify();
    e.cancel=false;
    for(const response of ['{"events":[]}','{',output(moved, {field:'F3',after:'未知'})]) {
        e.response=response;
        await e.click('reanalyze');
        verify();
    }
    e.response=output(moved);
    await e.click('reanalyze');
    assert.deepEqual(e.reopened,Array(5).fill('grant'));
    assert.equal(e.requests.length,4);
    assert.equal(e.app.suggestions().events.length,1);
    assert.match(e.app.suggestions().events[0].descriptions[0],/位置/u);
    assert.notEqual(e.get('review'),old);
    assert.equal(e.get('event-0').checked,true);
    e.mount();
    assert.equal(e.saved.length,0);
    await e.click('save');
    assert.equal(e.saved.length,1);
    assert.deepEqual(e.saved[0].map(c=>c.arg.id),['place']);
    assert.equal(e.auto.length,0);
    assert.equal(e.app.suggestions(),null);
});
