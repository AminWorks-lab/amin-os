import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/copies/index.js';
import { createSheet } from '../apps/copies/tree.js';
import { validate } from '../apps/copies/model.js';
import { defaults, sections } from '../apps/copies/rules.js';

const dom = await import('jsdom').catch(e => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; });
const ui = dom ? test : test.skip;

function fixture(t, {blank = false} = {}) {
    const win = new dom.JSDOM('<main></main>').window;
    const root = win.document.querySelector('main');
    let seq=0, version=0, release, life=new AbortController();
    const newId=()=> 'test-'+(++seq);
    const items = ['甲','乙'].map((title,i)=>{
        const text=blank && !i ? '' : '喜好：草原';
        return {id:'item-'+i, kind:'character', title,text, origin:null, baseline:null, sheet:createSheet(text,newId)};
    });
    const rule = defaults(items[1]);
    const { node } = sections(items[1])[0];
    rule.editors.push({name:'已登记的人物',sections:[{id:node.id,name:node.name}]});
    let prefs={panels:[rule]};
    const errors=[], prompts=[], state={ grants:0, verified:0, reads:0 };
    const preferences={
        read:()=>({value:structuredClone(prefs),version}),
        async write(data,old) { assert.equal(old,version); prefs=structuredClone(data); version++; },
    };
    const response=()=>blank ? '{"title":"模型另取名","text":"年龄：20"}' :
        '[{"id":0,"before":"草原","after":"海洋"}]';
    const base={
        newId, preferences, value:{items}, confirm:async()=>true, change(){},
        notice:(text,error)=>{if(error)errors.push(text);},
        references:{pick:async()=>{
            state.grants++;
            return { items:['第一份','第二份'].map((text,i)=>({ id:'内部编号'+i, title:'同名参考',text })),
                assertActive(){if(state.revoked) throw Error('已撤权');}, async verify(){state.verified++;} };
        }},
        host:{
            recent(){state.reads++;return [];},
            listSources(){state.reads++;return [];},
            async generate(prompt,options) {
                prompts.push(prompt);
                return state.generate ? state.generate(options) : response();
            },
        },
    };
    function mount(key='A',fresh=false) {
        release?.();
        if (fresh) { life.abort(); life=new AbortController(); }
        release=mountEditor(root,{ ...base,signal:life.signal,draftScope:{key} });
    }
    mount();
    t.after(()=>{life.abort();win.close();});
    const get=id=>root.querySelector('[data-testid="copies-'+id+'"]');
    const click=id=>get(id).onclick();
    const input=(id,text)=>{get(id).value=text;get(id).oninput();};
    const choose=(id,text)=>{get(id).value=text;get(id).onchange();};
    const other=()=>{get('card-1').open=true;get('card-1').ontoggle();};
    return {mount,get,click,input,choose,other,items,errors,prompts,state,preferences};
}

ui('按面板保留改写要求和自填署名，保存设置、重挂载、切换候选及窗口互相隔离',async t=>{
    const {mount,get,click,input,other,items,preferences,errors}=fixture(t);
    input('request-0','仅甲');
    input('by-0','本次署名');
    other();
    input('request-1','仅乙');
    await click('save-rules-0');
    assert.deepEqual(errors,[]);
    assert.equal(get('request-0').value,'仅甲');
    assert.equal(get('by-0').value,'本次署名');
    assert.equal(get('request-1').value,'仅乙');
    assert.doesNotMatch(JSON.stringify([items,preferences.read()]),/仅甲|仅乙|本次署名/);
    mount();
    assert.equal(get('request-0').value,'仅甲');
    mount('B');
    assert.equal(get('request-0').value,'');
    assert.equal(get('by-0').value,'');
    input('request-0','B 要求');
    mount('B',true);
    assert.equal(get('request-0').value,'');
});

ui('沿用其他副本只复制输入，不传递署名、参考和结果',async t=>{
    const {click,get,input,other,prompts}=fixture(t);
    input('request-0','这是一项独立要求');
    input('by-0','不可沿用的署名');
    await click('pick-0');
    await click('generate-0');
    other();
    assert.equal(get('request-1').value,'');
    await click('requests-1');
    await click('reuse-request-0-1');
    assert.equal(get('request-1').value,'这是一项独立要求');
    assert.equal(get('by-1').value,'');
    assert.equal(get('results-1').textContent,'');
    await click('generate-1');
    assert.doesNotMatch(prompts[1],/第一份|第二份|不可沿用的署名/);
    assert.match(prompts[1],/独立要求/);
});

ui('选择已有改写者和本聊副本姓名只填输入，不读原件，不授予权限',async t=>{
    const {click,get,choose,state,preferences}=fixture(t);
    choose('by-name-0','已登记的人物');
    assert.equal(get('by-0').value,'已登记的人物');
    await click('add-actor-0');
    choose('actor-name-0-0','乙');
    assert.equal(get('actor-0-0').value,'乙');
    assert.equal(get('scope-0-0-0').checked,false);
    assert.equal(preferences.read().version,0);
    assert.equal(state.reads,0);
});

ui('取消生成后沿用剩余参考，成功后明确复核方可重用，撤权后无法发送',async t=>{
    const {click,input,get,state,prompts,errors}=fixture(t);
    input('request-0','改');
    await click('pick-0');
    await click('remove-reference-0-0');
    await click('save-rules-0');
    const started=Promise.withResolvers();
    state.generate=({signal})=>new Promise((_,reject)=>{
        signal.addEventListener('abort',()=>reject(Error('取消')));
        started.resolve();
    });
    const attempt=click('generate-0');
    await started.promise;
    await click('stop-0');
    await attempt;
    delete state.generate;
    await click('generate-0');
    assert.equal(state.grants,1);
    assert.deepEqual(errors,[]);
    assert.match(prompts[1],/第二份/);
    assert.doesNotMatch(prompts[1],/第一份|内部编号/);
    const verified=state.verified;
    await click('reuse-references-0');
    assert.ok(state.verified>verified);
    state.revoked=true;
    await click('generate-0');
    assert.match(errors.at(-1),/撤权/);
    assert.equal(prompts.length,2);
    assert.equal(get('remove-reference-0-0'),null);
});

ui('初建空面板可整理，保留自填名称，核对期间写入的资料不会被覆盖',async t=>{
    for(const changed of [true,false]) {
        const {click,input,items,prompts,errors}=fixture(t,{blank:true});
        input('request-0','整理论述');
        await click('generate-0');
        assert.match(prompts[0],/整理资料/);
        if(changed) input('title-0','人工改名');
        await click('use-new-0');
        if(changed) {
            assert.equal(items[0].text,'');
            assert.equal(items[0].title,'人工改名');
        } else {
            assert.deepEqual(errors,[]);
            assert.equal(items[0].title,'甲');
            assert.equal(items[0].text,'年龄：20');
            assert.equal(validate({items}),true);
        }
    }
});
