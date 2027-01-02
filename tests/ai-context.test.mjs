import test from 'node:test';
import assert from 'node:assert/strict';
import { blank } from '../services/ai/config.js';
import { createAI, clearAI } from '../services/ai/index.js';
import { checkWindow, requestWindow } from '../services/ai/context.js';

let serial = 0;
const stale = () => Object.assign(Error('模拟资料已撤销'), { code:'EXPIRED' });

function setup(t, mode = 'current') {
    const key = 'mock-context-' + ++serial;
    const signal = new AbortController();
    const config = blank(), profile = config.profiles[0];
    profile.mode = mode;
    if (mode === 'direct' || mode === 'relay') Object.assign(profile, { base:'https://mock.invalid/v1', model:'synthetic' });
    if (mode === 'profile') profile.connection = 'custom-profile';
    const events = [], sent = [], counts = [], previews = [];
    const state = { profile, config, events, sent, counts, previews, count:()=>98600, allow:()=>true };
    function record(channel, text, output) {
        events.push(channel);
        sent.push({channel, text, output});
        return '合成结果';
    }
    const ctx = state.ctx = {
        mainApi:'openai', maxContext:4096,
        chatCompletionSettings:{ chat_completion_source:'custom', custom_model:'mock',
            custom_url:'https://mock.invalid/model', openai_max_context:100000 },
        get chat() { throw Error('不应为计算请求而读取聊天历史'); },
        async getTokenCountAsync(text) {
            events.push('count');
            counts.push(text);
            return state.count(text);
        },
        async generateRaw({prompt,responseLength}) { return record('raw',prompt,responseLength); },
        async generateQuietPrompt({quietPrompt,responseLength}) { return record('quiet',quietPrompt,responseLength); },
        ConnectionManagerRequestService:{
            getSupportedProfiles:()=>[{ id:'custom-profile', name:'模拟指定连接', api:'demo', model:'mock' }],
            async sendRequest(id,messages,output) {
                assert.equal(id,'custom-profile');
                return { content:record('profile',messages[0].content,output) };
            },
        },
    };
    const bind = id => createAI({
        manifest:{id}, scope:{key,context:()=>ctx}, signal:signal.signal, settings:()=>config,
        assertActive() {}, hasRelay:()=>true,
        async verifyAI() { events.push('config'); return state.verifyAI?.(); },
        async confirm(options) {
            events.push('confirm');
            previews.push(options);
            return state.allow();
        },
        async fetchImpl(url,options) {
            const body = JSON.parse(options.body);
            const content = record(url.startsWith('/') ? 'relay' : 'direct',body.messages[0].content,body.max_tokens);
            return Response.json({choices:[{message:{content},finish_reason:'stop'}]});
        },
    });
    if (mode === 'relay') bind('amin.ai').admin.setKey('host','synthetic-test-only');
    const ai = bind('amin.writing');
    state.run = (text, options={}) => ai.generate(text,{
        async verify() { events.push('verify'); return state.verify?.(); },
        ...options,
    });
    t.after(()=>{ signal.abort(); clearAI(key); });
    return state;
}

test('当前 raw 只在确认和核验后计数，固定预设、授权材料和本次全文按实际发送格式计入',async t=>{
    const f = setup(t);
    f.config.presets[0].blocks.unshift(
        {role:'system',type:'text',enabled:true,text:'固定规则'},
        {role:'user',type:'books',enabled:true,text:''},
        {role:'system',type:'text',enabled:false,text:'禁用规则'});
    const prompt = '甲"\n'.repeat(35000)+'最后一句';
    const expected = '[system]\n固定规则\n\n[user]\n明确选择的材料\n\n[user]\n'+prompt;
    const materials = {books:'明确选择的材料',chat:'未经选择的正文',card:'未选择的原卡'};
    assert.equal(await f.run(prompt,{materials}),'合成结果');
    assert.deepEqual(f.events.slice(0,7),['confirm','verify','config','count','verify','config','raw']);
    assert.equal(f.previews[0].preview,expected);
    assert.match(f.previews[0].description,/100000 token/);
    assert.deepEqual(f.counts,[expected]);
    assert.deepEqual(f.sent,[{channel:'raw',text:expected,output:1400}]);
    assert.ok(JSON.stringify(expected).length > 100000);
    // A second request gets its own full allowance. No previous text is added.
    await f.run('第二次',{inputOnly:true,materials});
    assert.equal(f.counts[1],'第二次');
    assert.equal(f.sent[1].text,'第二次');
});

test('十万 token 预留 1400 后 98600 刚好可用，98601 即拒绝，无删减或重复发送',async t=>{
    const f = setup(t);
    await f.run('第一次');
    f.count=()=>98601;
    await assert.rejects(f.run('第二次'),error=>{
        assert.equal(error.code,'PROMPT_SIZE');
        assert.match(error.message,/98601.*1400.*100000/);
        return true;
    });
    assert.deepEqual(f.counts,['第一次','第二次']);
    assert.deepEqual(f.sent,[{channel:'raw',text:'第一次',output:1400}]);
    f.ctx.chatCompletionSettings.openai_max_context=1400;
    await assert.rejects(f.run('无输入空间'),{code:'PROMPT_SIZE'});
    assert.equal(f.counts.length,2);
    assert.equal(f.sent.length,1);
});

test('拒绝确认、核验资料或配置失败、确认期间变更窗口都不向计数器披露内容',async t=>{
    for(const step of ['decline','verify','verifyAI','context']) {
        const f=setup(t);
        if(step==='decline') f.allow=()=>false;
        if(step==='context') f.allow=()=>{ f.ctx.chatCompletionSettings.openai_max_context++;return true; };
        if(step==='verify'||step==='verifyAI') f[step]=()=>{throw stale();};
        const code=step==='decline'?'DECLINED':step==='context'?'MODEL_CHANGED':'EXPIRED';
        await assert.rejects(f.run('不得计数'),{code});
        assert.deepEqual(f.counts,[]);
        assert.deepEqual(f.sent,[]);
    }
});

test('计数期间改上下文、撤销资料或本次操作，迟到的结果不得启动生成',async t=>{
    for(const step of ['context','verify','verifyAI','abort']) {
        const f=setup(t), caller=new AbortController();
        const pending=Promise.withResolvers(), started=Promise.withResolvers();
        f.count=()=>{started.resolve();return pending.promise;};
        const request=f.run('已确认',{signal:caller.signal});
        await started.promise;
        if(step==='context') f.ctx.chatCompletionSettings.openai_max_context=200000;
        if(step==='verify'||step==='verifyAI') f[step]=()=>{throw stale();};
        if(step==='abort') caller.abort();
        else pending.resolve(1);
        await assert.rejects(request,{code:step==='context'?'MODEL_CHANGED':'EXPIRED'});
        pending.resolve(1);
        await Promise.resolve();
        assert.deepEqual(f.counts,['已确认']);
        assert.deepEqual(f.sent,[]);
    }
});

test('计数失败、无有效估计或无计数器时原样交给连接，不用字符数判断 token',async t=>{
    const text = '"\\\n'.repeat(36000)+'全文末尾';
    for(const count of [()=>{throw Error('计数服务不可用');},()=>NaN,()=>null,undefined]) {
        const f=setup(t);
        if(count) f.count=count;
        else delete f.ctx.getTokenCountAsync;
        await f.run(text);
        assert.deepEqual(f.sent,[{channel:'raw',text,output:1400}]);
        if(count) assert.deepEqual(f.events.slice(3,7),['count','verify','config','raw']);
    }
});

test('计数专用超时不等同于撤销，迟到的超限估计不改变已返回结果',async()=>{
    const pending=Promise.withResolvers(), controller=new AbortController();
    const ctx={ getTokenCountAsync:()=>pending.promise };
    assert.equal(await checkWindow(ctx,'完整材料',100000,1400,controller.signal,1),true);
    assert.equal(controller.signal.aborted,false);
    pending.resolve(200000);
    await Promise.resolve();
});

test('连接总期限先到会中止等待中的计数，不因估计不可用而继续发送',async t=>{
    const f=setup(t), pending=Promise.withResolvers();
    f.profile.timeout=1;
    f.count=()=>pending.promise;
    await assert.rejects(f.run('等待中的资料'),{code:'TIMEOUT'});
    pending.resolve(50);
    await Promise.resolve();
    assert.deepEqual(f.counts,['等待中的资料']);
    assert.deepEqual(f.sent,[]);
});

test('共享串行连接排队期间资料失效，出队时必须重验且不得计数',async t=>{
    const f=setup(t), pending=Promise.withResolvers(), started=Promise.withResolvers();
    f.count=()=>{started.resolve();return pending.promise;};
    const first=f.run('第一份');
    await started.promise;
    let valid=true;
    const second=f.run('撤销的第二份',{verify:async()=>{if(!valid)throw stale();}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.previews.length,2);
    assert.deepEqual(f.counts,['第一份']);
    valid=false;
    const denied=assert.rejects(second,{code:'EXPIRED'});
    pending.resolve(50);
    await Promise.all([first,denied]);
    assert.deepEqual(f.counts,['第一份']);
    assert.deepEqual(f.sent,[{channel:'raw',text:'第一份',output:1400}]);
});

test('独立、后台转发、指定和静默连接不借用当前连接的窗口或计数器',async t=>{
    const text='"\\\n'.repeat(36000)+'不要截断';
    for(const mode of ['direct','relay','profile','quiet']) {
        const f=setup(t,mode);
        f.ctx.chatCompletionSettings.openai_max_context=1;
        f.ctx.maxContext=1;
        await f.run(text);
        assert.doesNotMatch(f.previews[0].description,/本次上下文/);
        assert.deepEqual(f.counts,[]);
        assert.deepEqual(f.sent,[{channel:mode,text,output:1400}]);
    }
});

test('窗口仅使用当前后端声明的正整数，未知值不借用其他后端配置',async t=>{
    const f=setup(t);
    f.ctx.chatCompletionSettings.openai_max_context='100000';
    assert.equal(requestWindow(f.ctx,f.profile),100000);
    for(const n of [undefined,0,-1,1.5,true,Infinity,'不明']) {
        f.ctx.chatCompletionSettings.openai_max_context=n;
        assert.equal(requestWindow(f.ctx,f.profile),null);
    }
    await f.run('窗口未知');
    assert.deepEqual(f.counts,[]);
    f.ctx.mainApi='textgenerationwebui';
    assert.equal(requestWindow(f.ctx,f.profile),4096);
    await assert.rejects(f.run('当前文本后端'),{code:'PROMPT_SIZE'});
    assert.deepEqual(f.counts,['当前文本后端']);
});
