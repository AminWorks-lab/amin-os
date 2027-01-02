import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { createAI, clearAI } from '../services/ai/index.js';
import { blank, profile, readConfig, parameters, baseURL } from '../services/ai/config.js';

const result = (content = '完成') => Response.json({choices:[{message:{content}, finish_reason:'stop'}]});
let sequence = 0;
function fixture(mode = 'current') {
    const key = 'mock' + (++sequence), controller = new AbortController();
    const ctx = { mainApi:'test', generateRaw: async () => '候选' };
    const config = blank();
    const p = config.profiles[0];
    Object.assign(p,{mode});
    if (['direct','relay'].includes(mode)) Object.assign(p, {base:'https://mock.invalid/v1', model:'mock'});
    if (mode === 'profile') p.connection = 'connection';
    const calls = [], previews = [];
    const f = { config, ctx, p, calls, previews, controller, key,
        onConfirm: () => true, send: () => result(), scope: { key, context: () => ctx },
        read: () => f.config, tt: false, active: true };
    f.bind = (id = 'amin.writing') => createAI({
        manifest: { id, name: id }, signal: controller.signal, scope: f.scope,
        assertActive: () => { if (!f.active) throw Object.assign(Error('已切换'),{code:'EXPIRED'}); },
        confirm: o => { previews.push(o); return f.onConfirm(o); },
        fetchImpl: (url,init) => { calls.push([url,init]); return f.send(url,init); },
        settings: () => f.read(), hasRelay: () => f.tt,
    });
    f.ai = f.bind();
    f.admin = f.bind('amin.ai').admin;
    return f;
}

test('未配置保留当前酒馆的确认、非空检查、状态验证和取消语义', async () => {
    const f = fixture();
    f.config = null;
    f.ctx.generateRaw = async request => { f.calls.push(request); return '完成'; };
    assert.equal(f.ai.canGenerate(),true);
    assert.equal(f.ai.admin,undefined);
    await assert.rejects(f.ai.generate('  \n '),{code:'PROMPT_SIZE'});
    await assert.rejects(f.ai.generate('取消',{signal:AbortSignal.abort()}),{code:'EXPIRED'});
    f.onConfirm = () => false;
    await assert.rejects(f.ai.generate('甲'),{code:'DECLINED'});
    f.onConfirm = () => { f.ctx.mainApi='新'; return true; };
    await assert.rejects(f.ai.generate('乙'),{code:'MODEL_CHANGED'});
    let verified=0;
    f.onConfirm = () => true;
    assert.equal(await f.ai.generate('丙',{verify:async()=>{verified++;}}),'完成');
    assert.equal(verified,2);
    assert.equal(f.previews.at(-1).preview,'丙');
    assert.deepEqual(f.calls,[{prompt:'丙',responseLength:1400}]);
    const long = '长'.repeat(100001);
    assert.equal(await f.ai.generate(long),'完成');
    assert.equal(f.calls.at(-1).prompt,long);
    assert.equal(f.previews.at(-1).preview,long);
});

test('静默预设只在宿主支持时使用，展示可能附加的信息，不挤占正文生成',async()=>{
    const f=fixture('quiet');
    assert.equal(f.ai.canGenerate(),false);
    await assert.rejects(f.ai.generate('甲'),{code:'UNAVAILABLE'});
    f.ctx.generateQuietPrompt=async request=>{f.calls.push(request);return '完成';};
    f.scope.generating=true;
    await assert.rejects(f.ai.generate('甲'),{code:'UNAVAILABLE'});
    f.scope.generating=false;
    await f.ai.generate('乙');
    assert.match(f.previews.at(-1).description,/世界书/);
    assert.deepEqual(f.calls,[{quietPrompt:'乙',responseLength:1400}]);
});

test('仅输入请求不带预设及其他材料，保留生成确认，拒绝自动拼装上下文的静默连接', async () => {
    const quiet = fixture('quiet');
    quiet.ctx.generateQuietPrompt = async () => { quiet.calls.push('静默'); return '完成'; };
    await assert.rejects(quiet.ai.generate('原文', {inputOnly:true}), /静默生成可能附带/);
    assert.deepEqual(quiet.calls, []);
    for (const mode of ['direct', 'relay', 'profile', 'current']) {
        const f = fixture(mode);
        f.tt = true;
        if (mode === 'relay') f.admin.setKey('host', 'fake-only');
        f.ctx.generateRaw = async request => { f.calls.push(request); return '完成'; };
        f.ctx.ConnectionManagerRequestService = {
            getSupportedProfiles: () => [{id:'connection',name:'测试',api:'demo',model:'A'}],
            sendRequest: async (...args) => { f.calls.push(args); return {content:'完成'}; },
        };
        f.config.presets[0].blocks.unshift(
            {type:'text',enabled:true,role:'system',text:'额外规则'},
            {type:'chat',enabled:true,role:'user',text:''});
        const options = {inputOnly:true, materials:{chat:'额外聊天'}};
        f.onConfirm = () => false;
        await assert.rejects(f.ai.generate('测试', options), {code:'DECLINED'});
        assert.deepEqual(f.calls, []);
        f.onConfirm = () => true;
        await f.ai.generate('原文', options);
        assert.doesNotMatch(f.previews.at(-1).preview, /额外/);
        assert.match(f.previews.at(-1).description, /跳过应用提示预设/);
        const [call] = f.calls;
        const expected = [{role:'user',content:'原文'}];
        if (mode === 'current') assert.equal(call.prompt, '原文');
        else if (mode === 'profile') {
            assert.deepEqual(call[1], expected);
            assert.equal(call[3].includePreset, false);
            assert.equal(call[3].includeInstruct, false);
        } else assert.deepEqual(JSON.parse(call[1].body).messages, expected);
    }
});

test('按应用指定连接不切主模型，缺连接、排队时切换或预设失效均拒绝',async()=>{
    const f=fixture();
    const item={id:'connection',name:'测试',api:'demo',preset:'预设',model:'A'};
    f.config.profiles.push({...profile('B'),mode:'profile',connection:item.id,maxTokens:512});
    f.config.routes.push({app:'amin.writing',id:'B'});
    assert.deepEqual(f.admin.connections(),[]);
    f.ctx.ConnectionManagerRequestService={
        getSupportedProfiles:()=>[item],
        sendRequest:async(...args)=>{f.calls.push(args);return {content:'好'};},
    };
    f.ctx.CONNECT_API_MAP={demo:{selected:'openai'}};
    f.ctx.getPresetManager=()=>({getCompletionPresetByName:()=>null});
    assert.equal(f.ai.canGenerate(),false);
    delete f.ctx.getPresetManager;
    f.onConfirm=()=>{item.model='B';return true;};
    await assert.rejects(f.ai.generate('甲'),{code:'MODEL_CHANGED'});
    f.onConfirm=()=>true;
    assert.equal(await f.ai.generate('乙'),'好');
    assert.deepEqual(f.calls[0].slice(0,3),['connection',[{role:'user',content:'乙'}],512]);
    assert.equal(f.ctx.mainApi,'test');
    assert.equal(await f.bind('amin.other').generate('另一个应用'),'候选');
    item.enabled=false;
    await assert.rejects(f.ai.generate('丙'),{code:'UNAVAILABLE'});
    assert.equal(f.calls.length,1);
});

test('拒绝未知字段、带密钥地址、外部明文地址及越权请求覆盖，不自行修复为默认连接',()=>{
    const f=fixture('direct');
    for (const base of ['http://remote.invalid','https://user:pass@mock.invalid','https://mock.invalid?key=123','https://mock.invalid/#key','data:,xx']) {
        assert.throws(()=>baseURL(base));
    }
    assert.equal(baseURL('http://127.0.0.1:8010/v1/chat/completions'),'http://127.0.0.1:8010/v1');
    assert.deepEqual(parameters('{"temperature":0,"top_p":null}'),{temperature:0});
    for(const broken of [{messages:[]},{model:'m'},{api_key:'a'},{top_p:2},{seed:'1'},{stop:[4]}]) assert.throws(()=>parameters(broken));
    for(const option of [{timeout:0},{maxTokens:-1},{apiKey:'secret'},{mode:'other'},{preset:'missing'}]) {
        assert.throws(()=>readConfig({...f.config,profiles:[{...f.p,...option}]}));
    }
    assert.throws(()=>readConfig({...f.config,routes:[{app:'amin.unknown',id:'lost'}]}));
    f.config.presets[0].blocks[0].enabled=false;
    assert.equal(f.ai.canGenerate(),false);
});

test('六类预设块按顺序和角色发送，缺项明确，预览等于最终请求且不带密钥',async()=>{
    const f=fixture('direct');
    f.admin.setKey('host','fake-only');
    f.config.presets[0].blocks.unshift(
        ...['text','card','books','map','chat'].map((type,i)=>({type,enabled:i!==2,role:'system',text:type==='text'?'约束':''})));
    f.p.params={temperature:0.7};f.p.structured=true;
    f.send=()=>result('{"reply":"完成"}');
    await f.ai.generate('正文',{materials:{card:'已选',chat:'聊天',books:'未启用'},schema:{name:'demo',schema:{type:'object'}}});
    const [url,init]=f.calls[0],body=JSON.parse(init.body);
    assert.equal(url,'https://mock.invalid/v1/chat/completions');
    assert.equal(init.headers.Authorization,'Bearer fake-only');
    assert.equal(init.credentials,'omit');
    assert.equal(init.redirect,'error');
    assert.deepEqual(JSON.parse(f.previews[0].preview),body);
    assert.deepEqual(body.messages.map(m=>m.content),['约束','已选','聊天','正文']);
    assert.equal(body.temperature,0.7);
    assert.equal(body.response_format.json_schema.name,'demo');
    assert.match(f.previews[0].description,/地图/);
    assert.doesNotMatch(JSON.stringify([f.previews,f.config,f.admin.tasks()]),/fake-only|未启用/);
    const other=fixture('direct');
    assert.equal(other.admin.hasKey('host'),false);
    assert.deepEqual(other.admin.tasks(),[]);
    f.p.base='https://other.invalid';
    assert.equal(f.admin.hasKey('host'),false);
    await f.ai.generate('另一地址');
    assert.equal(f.calls[1][1].headers.Authorization,undefined);
    clearAI(f.key);
    assert.deepEqual(f.admin.tasks(),[]);
});

test('发出前再次确认连接和密钥，发出后撤权不能接收结果',async()=>{
    const f=fixture('direct');
    f.onConfirm=()=>{f.p.base='https://other.invalid';return true;};
    await assert.rejects(f.ai.generate('甲'),{code:'MODEL_CHANGED'});
    f.onConfirm=()=>true;
    f.admin.setKey('host','mock-secret');
    await assert.rejects(f.ai.generate('乙',{verify:async()=>f.admin.forget('host')}),{code:'MODEL_CHANGED'});
    assert.equal(f.calls.length,0);
    f.send=()=>{f.active=false;return result();};
    await assert.rejects(f.ai.generate('丙'),{code:'EXPIRED'});
    assert.equal(f.calls.length,1);
});

test('TT 只在有通道且单独授权密钥时发出，不回退，不将内部报错传给应用',async()=>{
    const f=fixture('relay');
    await assert.rejects(f.ai.generate('甲'),{code:'UNAVAILABLE'});
    f.tt=true;
    await assert.rejects(f.ai.generate('乙'),{code:'EXPIRED_KEY'});
    f.admin.setKey('host','fake-only');
    f.send=()=>new Response('endpoint_overrides fake-only',{status:403});
    await assert.rejects(f.ai.generate('丙'),{code:'HTTP',message:/HTTP 403/});
    assert.equal(f.calls.length,1);
    const [url,init]=f.calls[0];
    assert.equal(url,'/api/backends/chat-completions/generate');
    assert.equal(init.headers.Authorization,undefined);
    const body=JSON.parse(init.body);
    assert.equal(body.custom_include_headers.Authorization,'Bearer fake-only');
    assert.equal(body.custom_url,'https://mock.invalid/v1');
    assert.doesNotMatch(JSON.stringify(f.previews),/fake-only/);
});

test('读取模型前独立确认，只取有效 ID，密钥更改不继续',async()=>{
    const f=fixture('direct');
    f.p.model='';
    assert.equal(f.ai.canGenerate(),false);
    f.send=()=>Response.json({data:[{id:'m'},{id:'m'},{name:'x'},{id:'z'}]});
    f.onConfirm=()=>{f.admin.setKey('host','other');return true;};
    await assert.rejects(f.admin.models('host'),{code:'MODEL_CHANGED'});
    f.onConfirm=()=>true;
    assert.deepEqual(await f.admin.models('host'),['m','z']);
    assert.equal(f.calls.length,1);
    assert.match(f.previews.at(-1).preview,/^GET /);
    assert.equal(f.calls[0][0],'https://mock.invalid/v1/models');
});

test('结构测试只提交固定要求，不夹带预设、素材或聊天，不自动修改设置',async()=>{
    const f=fixture('direct');
    f.config.presets[0].blocks.unshift({type:'text',enabled:true,role:'system',text:'保密'});
    await assert.rejects(f.admin.probe('host'),{code:'FORMAT'});
    f.send=()=>result('{"answer":"ok"}');
    await f.admin.probe('host');
    assert.equal(f.calls.length,2);
    assert.equal(f.p.structured,false);
    assert.doesNotMatch(f.calls[1][1].body,/保密/);
    assert.equal(JSON.parse(f.calls[1][1].body).response_format.type,'json_schema');
});

test('断流、截断、HTML、JSON 错误不交付结果且均不重发',async()=>{
    const f=fixture('direct');
    f.p.stream=true;
    const sse=text=>new Response(text,{headers:{'Content-Type':'text/event-stream'}});
    const one='data: {"choices":[{"delta":{"content":"甲"}}]}\r\n\r\n';
    const end='data: [DONE]\n\n';
    f.send=()=>sse(one+one+end);
    assert.equal(await f.ai.generate('甲'),'甲甲');
    for(const [send,code] of [
        [()=>sse(one),'INTERRUPTED'],
        [()=>sse(one+'data: {"choices":[{"finish_reason":"length"}]}\n'+end),'TRUNCATED'],
        [()=>sse('data: {"id":"tauritavern-error"}\n'+end),'STREAM'],
        [()=>new Response('<html>',{headers:{'Content-Type':'text/html'}}),'FORMAT'],
        [()=>new Response('{'),'FORMAT'],
        [()=>Response.json({choices:[{finish_reason:'length',message:{content:'半份'}}]}),'TRUNCATED'],
        [()=>Response.json({error:{message:'private'}}),'FORMAT'],
    ]){
        f.send=send;
        await assert.rejects(f.ai.generate('乙'),{code});
    }
    assert.equal(f.calls.length,8);
});

test('串行排队、取消排队、并行、取消已发请求和超时',async()=>{
    const f=fixture('direct'), first=Promise.withResolvers();
    f.send=()=>first.promise;
    const one=f.ai.generate('一');
    const two=f.ai.generate('二');
    await tick();
    assert.equal(f.calls.length,1);
    const jobs=f.admin.tasks();
    assert.equal(jobs[0].state,'排队中');
    f.admin.cancel(jobs[0].id);
    await assert.rejects(two,{code:'EXPIRED'});
    first.resolve(result());
    await one;
    await tick();
    assert.equal(f.calls.length,1);
    f.p.parallel=true;
    const pause=Promise.withResolvers();
    f.send=()=>pause.promise;
    const a=f.ai.generate('三'),b=f.ai.generate('四');
    await tick();
    assert.equal(f.calls.length,3);
    f.admin.cancel(f.admin.tasks()[0].id);
    await assert.rejects(b,{code:'EXPIRED'});
    pause.resolve(result());
    await a;
    f.p.timeout=1;
    f.send=()=>new Promise(()=>{});
    await assert.rejects(f.ai.generate('五'),{code:'TIMEOUT'});
    assert.equal(f.admin.tasks()[0].state,'超时');
});
