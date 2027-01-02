import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { createAI } from '../services/ai/index.js';
import { blank } from '../services/ai/config.js';

const ready = 'settings-ready';
let seq = 0;

function fixture() {
    const events = new EventEmitter(), life = new AbortController();
    const config = blank(), sources = {}, requests = [], dialogs = [];
    const settings = { chat_completion_source:'custom', custom_api_format:'openai_responses',
        custom_url:'https://relay.invalid/v1', custom_model:'my-alias', reasoning_effort:'high',
        additional_parameters_by_source:sources };
    const ctx = { mainApi:'openai', eventSource:events, eventTypes:{ CHAT_COMPLETION_SETTINGS_READY:ready },
        chatCompletionSettings:settings, getChatCompletionModel:() => settings.custom_model,
        async generateRaw(request) { requests.push(request); return f.handler(request); } };
    function assemble(request, more) {
        const messages = Array.isArray(request.prompt) ? request.prompt.filter(Boolean) :
            [{role:'user',content:request.prompt.trim()}];
        const data = { type:'quiet', messages, model:settings.custom_model, max_tokens:request.responseLength,
            reasoning_effort:settings.reasoning_effort, include_reasoning:true, chat_completion_source:settings.chat_completion_source,
            custom_api_format:settings.custom_api_format, stream:false, ...more };
        events.emit(ready, data);
        return data;
    }
    const f = { ctx, settings, events, requests, dialogs, config, sources, life, assemble,
        handler(req) { f.last = assemble(req); return '结果'; } };
    f.ai = createAI({
        scope:{ key:'responses-qa-'+ ++seq, context:()=>ctx }, manifest:{ id:'amin.status', permissions:['analysis'] },
        signal:life.signal, assertActive() {}, settings:()=>config,
        confirm:async dialog=>{ dialogs.push(dialog); return f.confirm?.() ?? true; },
        fetchImpl() { assert.fail('酒馆当前连接不应改走独立模型'); },
    });
    return f;
}

test('TT Responses · current request omits the upstream trigger, leaves the host preset and other fields intact', async () => {
    const f = fixture(), before = structuredClone(f.settings);
    assert.equal(await f.ai.generate('  本次正文  '), '结果');
    assert.equal(f.requests.length,1);
    assert.equal(f.dialogs.length,1);
    assert.match(f.dialogs[0].description,/Responses.*省略推理强度/u);
    assert.equal(f.dialogs[0].preview,'  本次正文  ');
    assert.deepEqual(f.last.messages,[{role:'user',content:'本次正文'}]);
    assert.equal(Object.hasOwn(f.last,'reasoning_effort'),false);
    assert.equal(f.last.max_tokens,1400);
    assert.equal(f.last.include_reasoning,true);
    assert.equal(f.last.custom_api_format,'openai_responses');
    assert.deepEqual(f.settings,before);
    assert.equal(f.events.listenerCount(ready),0);
});

test('TT Responses · message identity separates simultaneous identical calls, regular chats and other extensions', async () => {
    const f=fixture(), deferred=[];
    f.config.profiles[0].parallel=true;
    f.handler=()=>new Promise(accept=>deferred.push(accept));
    const first=f.ai.generate('同样的提示'),second=f.ai.generate('同样的提示');
    await tick();
    assert.equal(f.events.listenerCount(ready),2);
    const [one,two]=f.requests;
    assert.notEqual(one.prompt[0],two.prompt[0]);
    for (const data of [f.assemble(structuredClone(one)), f.assemble(one,{type:'normal'}),
        f.assemble(one,{custom_api_format:'openai_compat'}), f.assemble(one,{chat_completion_source:'openrouter'})]) {
        assert.equal(data.reasoning_effort,'high');
    }
    assert.equal(f.events.listenerCount(ready),2);
    const payload=f.assemble(two,{reasoning:{effort:'high'}});
    assert.equal('reasoning' in payload || 'reasoning_effort' in payload,false);
    assert.equal(f.events.listenerCount(ready),1);
    assert.equal(f.assemble(two).reasoning_effort,'high');
    assert.equal('reasoning_effort' in f.assemble(one),false);
    assert.equal(f.events.listenerCount(ready),0);
    deferred[1]('乙'); deferred[0]('甲');
    assert.deepEqual(await Promise.all([first,second]),['甲','乙']);
});

test('TT Responses · body overrides preserve existing key exclusions and never alter nested instructions', async () => {
    for (const [exclude,previous] of [[undefined,[]],['',[]],['["seed","top_p"]',['seed','top_p']],
        ['{"store":true}',['store']], [['user'],['user']], ['"metadata"',['metadata']]]) {
        const f=fixture();
        const extra={reasoning:{effort:'high'},metadata:{reasoning:'unchanged'}, temperature:0.53};
        f.handler=req=>{
            f.last=f.assemble(req,{custom_include_body:extra,custom_exclude_body:exclude});
            return 'ok';
        };
        await f.ai.generate('请求');
        const removed=JSON.parse(f.last.custom_exclude_body);
        assert.deepEqual(removed,[...previous,'reasoning','reasoning_effort']);
        assert.deepEqual(f.last.custom_include_body,extra);
        assert.equal(extra.metadata.reasoning,'unchanged');
    }
    const f=fixture();
    f.handler=req=>{f.last=f.assemble(req,{custom_include_body:'reasoning: {}',custom_exclude_body:'[unparsed'});return 'ok';};
    await f.ai.generate('保留无法识别的排除项');
    assert.equal(f.last.custom_exclude_body,'[unparsed');
});

test('TT Responses · changing format or per-source options after consent invalidates the request without leaking overrides', async () => {
    for (const change of [f=>{f.settings.custom_api_format='openai_compat';},
        f=>{f.settings.custom_openai_responses_websocket=true;},
        f=>{f.sources.custom_openai_responses={include_headers:'private test marker'};}]) {
        const f=fixture();
        f.confirm=()=>{change(f);return true;};
        await assert.rejects(f.ai.generate('预览'),{code:'MODEL_CHANGED'});
        assert.equal(f.requests.length,0);
        assert.equal(f.events.listenerCount(ready),0);
        assert.doesNotMatch(JSON.stringify(f.dialogs),/private test marker/u);
    }
    const f=fixture();
    f.sources.custom_openai_responses={include_body:'model: private test marker'};
    assert.throws(f.ai.background.route,{code:'UNAVAILABLE'});
    assert.equal(await f.ai.generate('手动确认'),'结果');
    assert.doesNotMatch(JSON.stringify(f.dialogs),/private test marker/u);
});

test('TT Responses · previously authorized analysis stays scoped and rechecks the route before another request', async () => {
    const f=fixture(), auto=f.ai.background;
    const { stamp }=auto.route();
    assert.equal(await auto.generate('正文后的分析',{},stamp),'结果');
    assert.equal(f.dialogs.length,0);
    assert.equal(f.requests.length,1);
    assert.equal(Object.hasOwn(f.last,'reasoning_effort'),false);
    assert.equal(f.events.listenerCount(ready),0);
    assert.equal(auto.route().stamp,stamp);
    f.settings.custom_openai_responses_websocket=true;
    assert.throws(()=>auto.generate('旧授权',{},stamp),{code:'MODEL_CHANGED'});
    f.sources.custom_openai_responses={exclude_body:'- temperature'};
    assert.throws(auto.route,{code:'UNAVAILABLE'});
    assert.equal(f.requests.length,1);
});

test('TT Responses · expiry on a chat switch leaves late events and old results alone', async () => {
    const f=fixture();
    let finish;
    f.handler=()=>new Promise(resolve=>{finish=resolve;});
    const task=f.ai.generate('测试切换聊天');
    await tick();
    assert.equal(f.events.listenerCount(ready),1);
    f.life.abort();
    await assert.rejects(task,{code:'EXPIRED'});
    assert.equal(f.events.listenerCount(ready),0);
    assert.equal(f.assemble(f.requests[0]).reasoning_effort,'high');
    finish('上个聊天的建议');
    await tick();
    assert.equal(f.requests.length,1);
});

test('TT Responses · normal failure, cancellation and late events cannot leak a request listener or cause a retry',async()=>{
    const f=fixture();
    f.confirm=()=>false;
    await assert.rejects(f.ai.generate('拒绝'),{code:'DECLINED'});
    assert.equal(f.requests.length,0);
    f.confirm=()=>true;
    f.handler=()=>{throw Error('Unknown name "reasoning": Cannot find field. private response data');};
    await assert.rejects(f.ai.generate('不支持'),error=>{
        assert.equal(error.code,'RESPONSES_REASONING');
        assert.match(error.message,/未自动重试/);
        assert.doesNotMatch(error.message,/private response data/);
        return true;
    });
    assert.equal(f.requests.length,1);
    assert.equal(f.events.listenerCount(ready),0);
    f.handler=()=>{throw Error('network failure');};
    await assert.rejects(f.ai.generate('普通失败'),{code:'GENERATION'});
    assert.equal(f.requests.length,2);
    const call=new AbortController();
    let finish;
    f.handler=()=>new Promise(resolve=>{finish=resolve;});
    const task=f.ai.generate('等待中',{signal:call.signal});
    await tick();
    assert.equal(f.events.listenerCount(ready),1);
    call.abort();
    await assert.rejects(task,{code:'EXPIRED'});
    assert.equal(f.events.listenerCount(ready),0);
    assert.equal(f.assemble(f.requests[2]).reasoning_effort,'high');
    finish('迟到的结果');
    await tick();
    assert.equal(f.requests.length,3);
});

test('other transports, quiet preset and hosts without removable request events keep their existing semantics', async () => {
    for(const change of [f=>{f.settings.custom_api_format='openai_compat';},
        f=>{f.settings.chat_completion_source='openai';},f=>{f.ctx.mainApi='other';},
        f=>{f.ctx.eventSource={on:()=>assert.fail('listener cannot be removed')};},
        f=>{f.ctx.eventTypes={};}]) {
        const f=fixture();
        change(f);
        await f.ai.generate('正文');
        assert.equal(f.last.reasoning_effort,'high');
        assert.deepEqual(f.requests,[{prompt:'正文',responseLength:1400}]);
        assert.equal(f.events.listenerCount(ready),0);
        assert.doesNotMatch(f.dialogs[0].description,/省略推理/);
    }
    const f=fixture();
    f.config.profiles[0].mode='quiet';
    f.ctx.generateQuietPrompt=async({quietPrompt})=>{
        assert.equal(f.events.listenerCount(ready),0);
        return quietPrompt;
    };
    assert.equal(await f.ai.generate('酒馆静默预设'),'酒馆静默预设');
    assert.equal(f.requests.length,0);
    assert.doesNotMatch(f.dialogs[0].description,/省略推理/);
});
