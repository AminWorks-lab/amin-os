import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { blank } from '../services/ai/config.js';
import { createAI, clearAI, syncAI } from '../services/ai/index.js';

const store = new Map();
Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    setItem:(key,value)=>store.set(key,value),getItem:key=>store.get(key)??null,removeItem:key=>store.delete(key),
}});
const pass='this is a test phrase', mock='not-a-real-credential';
const success=text=>Response.json({choices:[{message:{content:text},finish_reason:'stop'}]});
function fixture(mode='direct',accountKey=crypto.randomUUID()) {
    const config=blank(),key=crypto.randomUUID(),p=config.profiles[0];
    Object.assign(p,{mode,base:'https://api.example.invalid/v1',model:'demo',params:{temperature:0.2}});
    config.presets[0].blocks.unshift({type:'text',role:'system',enabled:true,text:'仅本聊的私有规则'});
    const f={config,p,key,calls:[],confirmations:[],instance:'install-1',version:1,ok:true,relay:true,send:()=>success('ok')};
    const service=id=>createAI({
        scope:{key,accountKey,context:()=>({})},manifest:{id,permissions:id==='amin.linkage'?['analysis']:[]},
        aiIdentity:()=>({instance:f.instance,version:f.version}),verifyAI:async()=>f.verify?.(),settings:()=>config,
        signal:new AbortController().signal,assertActive(){},hasRelay:()=>f.relay,
        confirm:request=>{f.confirmations.push(request);return f.ok;},
        fetchImpl:(url,init)=>{f.calls.push({url,init});return f.send();},
    });
    f.admin=service('amin.ai').admin;
    f.ai=service('amin.linkage');
    f.other=service('amin.writing');
    return f;
}

test('模板仅在本机同账号显式发布，复制分配新标识且不携带密钥或预设',async()=>{
    const a=fixture('direct','user1'),b=fixture('direct','user1'),c=fixture('direct','user2');
    a.admin.setKey('host',mock);
    a.ok=false;
    assert.equal(await a.admin.publish(),false);
    assert.equal(b.admin.template(),null);
    a.ok=true;
    await a.admin.publish();
    assert.equal(c.admin.template(),null);
    const template=b.admin.template();
    const next=b.admin.copyTemplate(template,b.config);
    assert.equal(next.profiles.length,2);
    assert.notEqual(next.defaultId,'host');
    assert.equal(next.presets.at(-1).blocks.length,1);
    assert.equal(b.config.profiles.length,1);
    assert.equal(b.admin.hasKey('host'),false);
    assert.doesNotMatch(JSON.stringify([...store]),/not-a-real|私有规则/);
    b.admin.clearTemplate();
    assert.equal(a.admin.template(),null);
    assert.throws(()=>a.admin.copyTemplate(template,a.config));
    assert.equal(a.calls.length,0);
});

test('口令加密绑定当前安装和聊天，锁定阻止匿名发送，清除后无法再次解锁',async()=>{
    const f=fixture();
    f.admin.setKey('host',mock);
    await assert.rejects(f.admin.remember('host','short'),{code:'LOCAL'});
    await f.admin.remember('host',pass);
    assert.equal(f.admin.hasLocal('host'),true);
    assert.doesNotMatch(JSON.stringify([...store]),/not-a-real|test phrase|api\.example|私有规则/);
    f.admin.forget('host');
    assert.equal(f.ai.canGenerate(),false);
    await assert.rejects(f.ai.generate('x'),{code:'EXPIRED_KEY'});
    await assert.rejects(f.admin.unlock('host',pass+'1'),{code:'LOCAL'});
    assert.equal(f.admin.hasKey('host'),false);
    assert.equal(fixture().admin.hasLocal('host'),false);
    f.instance='install-2';
    assert.equal(f.admin.hasLocal('host'),false);
    f.instance='install-1';
    await f.admin.unlock('host',pass);
    assert.equal(await f.ai.generate('x'),'ok');
    assert.equal(f.calls[0].init.headers.Authorization,'Bearer '+mock);
    assert.doesNotMatch(JSON.stringify(f.confirmations),/not-a-real|test phrase/);
    f.admin.erase('host');
    assert.equal(f.admin.hasKey('host'),false);
    assert.equal(f.admin.hasLocal('host'),false);
    await assert.rejects(f.admin.unlock('host',pass),{code:'LOCAL'});
});

test('正在加密时关闭不写入，外页清除后拒绝旧解锁，改址再恢复不复用',async()=>{
    const f=fixture();
    f.admin.setKey('host',mock);
    const caller=new AbortController();
    const operation=f.admin.remember('host',pass,caller.signal);
    caller.abort();
    await assert.rejects(operation,{code:'EXPIRED'});
    assert.equal(f.admin.hasLocal('host'),false);
    await f.admin.remember('host',pass);
    store.clear();
    await assert.rejects(f.ai.generate('x'),{code:'EXPIRED_KEY'});
    f.admin.setKey('host',mock);
    await f.admin.remember('host',pass);
    const base=f.p.base;
    f.p.base='https://else.invalid';
    syncAI(f.key,{instance:f.instance,version:++f.version},f.config);
    f.p.base=base;
    assert.equal(f.admin.hasLocal('host'),false);
    clearAI(f.key);
    assert.equal(store.size,0);
});

test('仅分析调用方取得不含原文的预设摘要',()=>{
    const f=fixture();
    f.config.presets[0].blocks.unshift({type:'text',role:'system',enabled:true,text:'   '});
    assert.equal(f.other.analysisPreset,undefined);
    assert.deepEqual(f.ai.analysisPreset(),{name:'原始要求',blocks:[
        {type:'text',enabled:true,role:'system'},{type:'request',enabled:true,role:'user'},
    ]});
});

test('五项兼容性分别确认，静默返回普通 JSON 不能冒充流式成功',async()=>{
    const f=fixture();
    for(const kind of Object.keys(f.admin.probeKinds)){
        f.send=()=>success(['schema','object'].includes(kind)?'{"answer":"ok"}':'ok');
        if(kind==='stream')await assert.rejects(f.admin.probe('host',undefined,kind),{code:'FORMAT'});
        else await f.admin.probe('host',undefined,kind);
        const body=JSON.parse(f.calls.at(-1).init.body);
        assert.equal(body.temperature,kind==='params'?0.2:undefined);
        assert.equal(body.stream,kind==='stream');
        assert.equal(body.response_format?.type,({schema:'json_schema',object:'json_object'})[kind]);
        assert.doesNotMatch(JSON.stringify(body),/私有规则/);
    }
    f.send=()=>new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
        {headers:{'content-type':'text/event-stream'}});
    await f.admin.probe('host',undefined,'stream');
    assert.equal(f.confirmations.length,6);
    assert.equal(f.calls.length,6);
    f.ok=false;
    await assert.rejects(f.admin.probe('host',undefined,'plain'),{code:'DECLINED'});
    assert.equal(f.calls.length,6);
});

test('TT 诊断不联网，取消、错误包与后台恢复超时都不交付或改道',async()=>{
    const f=fixture('relay');
    f.admin.setKey('host',mock);
    assert.equal(f.admin.relayInfo('host').hasKey,true);
    assert.equal(f.calls.length,0);
    f.send=()=>Response.json({id:'tauritavern-error-1',choices:[{message:{content:'ok'}}]});
    await assert.rejects(f.admin.probe('host',undefined,'plain'),{code:'FORMAT'});
    assert.match(f.confirmations.at(-1).description,/地址授权/);
    const pause=Promise.withResolvers(),caller=new AbortController();
    f.send=()=>pause.promise;
    const pending=f.admin.probe('host',caller.signal,'plain');
    await tick();
    caller.abort();
    await assert.rejects(pending,{code:'EXPIRED'});
    assert.equal(f.calls.at(-1).init.signal.aborted,true);
    pause.resolve(success('ok'));
    const now=Date.now;
    try {
        f.send=()=>{Date.now=()=>now()+130000;return success('ok');};
        await assert.rejects(f.ai.generate('test'),{code:'TIMEOUT'});
    } finally { Date.now=now; }
    assert.equal(f.calls.length,3);
    assert.ok(f.calls.every(c=>c.url==='/api/backends/chat-completions/generate'));
});
