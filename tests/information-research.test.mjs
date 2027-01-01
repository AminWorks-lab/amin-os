import assert from 'node:assert/strict';
import test from 'node:test';
import {bindResearch} from '../host/research.js';
import {mountEditor} from '../apps/information/index.js';
import * as model from '../apps/information/model.js';
import {setup} from './information-harness.mjs';
import {selection} from '../host/selection.js';
import {emptyGraph,apply,locate,encode,decode,content} from '../services/progress/model.js';

const endpoint='https://example.invalid/search';
const input={endpoint,query:'海港 & weather'};
const key='not-a-real-key';
const webpage={title:'气象',content:'有雾',url:'https://example.invalid/weather'};
function service({allowed=true,transport,active=()=>{}}={}) {
    const calls=[],prompts=[],life=new AbortController();
    const search=bindResearch({assertActive:active,signal:life.signal,
        confirm:async request=>{prompts.push(request);return typeof allowed==='function'?allowed():allowed;},
        transport:async(url,opts)=>{
            calls.push({url,opts});
            if(transport)return transport(url,opts);
            return Response.json({results:[webpage,{...webpage,url:'javascript:alert(1)'},{content:''}]});
        },
    });
    return {calls,prompts,search,life};
}
test('信息检索 · 每次确认确切 URL 和关键词，禁跳转、无 Cookie 和来源地址，不附加其它数据',async()=>{
    const {search,calls,prompts}=service();
    for(let i=1;i<=2;i++) {
        const result=await search({...input,chat:'秘密',prompt:'未授权'});
        assert.equal(prompts.length,i);
        assert.equal(calls.length,i);
        const {url,opts}=calls.at(-1);
        assert.equal(url,endpoint+'?q=%E6%B5%B7%E6%B8%AF+%26+weather&format=json');
        assert.ok(prompts.at(-1).preview.includes(url));
        assert.ok(prompts.at(-1).preview.includes(input.query));
        assert.equal(opts.body,undefined);
        assert.equal(opts.headers,undefined);
        assert.equal(opts.credentials,'omit');
        assert.equal(opts.referrerPolicy,'no-referrer');
        assert.equal(opts.redirect,'error');
        assert.equal(opts.cache,'no-store');
        assert.deepEqual(result,{rows:[{title:webpage.title,text:webpage.content,url:webpage.url}],omitted:2});
    }
});
test('信息检索 · Tavily 只向固定地址显式携带手填密钥，预览不显示密钥',async()=>{
    const {search,calls,prompts}=service();
    const params={provider:'tavily',query:'测试',key};
    await assert.rejects(search({...params,endpoint}));
    await assert.rejects(search({...params,key:''}));
    await search(params);
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,'https://api.tavily.com/search');
    assert.equal(calls[0].opts.headers.Authorization,'Bearer '+key);
    assert.equal(calls[0].opts.credentials,'omit');
    assert.equal(calls[0].opts.redirect,'error');
    assert.equal(JSON.parse(calls[0].opts.body).include_answer,false);
    assert.doesNotMatch(JSON.stringify(prompts),new RegExp(key));
    assert.match(prompts[0].preview,/携带本次手填 Tavily 密钥/);
    const reflected=service({transport:()=>Response.json({results:[{...webpage,content:key}]})});
    await assert.rejects(reflected.search(params),/敏感数据/);
});
test('信息检索 · 非 HTTPS、内嵌账号、参数、隐式密钥和非法关键词在确认前拒绝',async()=>{
    const {search,calls,prompts}=service();
    for(const address of ['http://example.invalid','//example.invalid','file:///tmp/a',endpoint+'#',endpoint+'?foo=x',
        'https://user@host.invalid','https://a:b@host.invalid','https://host.invalid\\secret'])
        await assert.rejects(search({...input,endpoint:address}));
    for(const more of [{key},{query:''},{query:'\n'},{query:'\u202ehello'},{provider:'other'}])
        await assert.rejects(search({...input,...more}));
    assert.deepEqual(prompts,[]);
    assert.deepEqual(calls,[]);
});
test('信息检索 · 取消与切换候选不发送，迟到响应和损坏响应拒绝',async()=>{
    const rejected=service({allowed:false});
    assert.equal(await rejected.search(input),null);
    assert.deepEqual(rejected.calls,[]);
    let switched=false;
    const stale=service({allowed(){switched=true;return true;},active(){if(switched)throw Error('切换');}});
    await assert.rejects(stale.search(input),/切换/);
    assert.equal(stale.calls.length,0);
    const late=service({transport:async()=>{late.life.abort();return Response.json({results:[]});}});
    await assert.rejects(late.search(input),/取消/);
    for(const response of [Response.json({results:'bad'}),Response.json({results:[]},{status:302}),
        Response.json({results:['x'.repeat(1024*1024)]}),new Response('<body>')])
        await assert.rejects(service({transport:()=>response}).search(input));
    await assert.rejects(service({transport:()=>{throw TypeError(key);}}).search(input),/跨域/);
});
function draft(){
    const p=model.blank('one');p.draft.name='旧港';
    p.draft.fields=[{...model.field('field'),label:'用途',value:'仓库'}];
    return {panels:[p]};
}
const fixture=(v,host,extras)=>setup('information',mountEditor,v,{host,...extras});
test('信息检索 UI · 默认本地，手选已存资料，选择引文后检查过期，不生成或联网',async()=>{
    let stale=false;
    const refs={pick:async()=>({verify:()=>{if(stale)throw Error('过期');},assertActive(){},
        items:[{title:'灯塔',text:'雨天'},{title:'港口',text:'晴天'}]})};
    const calls=[],ui=fixture(draft(),{research:()=>calls.push('web'),generate:()=>calls.push('ai')},{references:refs});
    assert.equal(ui.get('scope').value,'local');
    assert.equal(ui.get('web-word'),undefined);
    ui.set('local-source','pick');ui.set('local-word','雨天');
    await ui.click('research');
    assert.ok(ui.get('include-0'));assert.equal(ui.get('include-1'),undefined);
    ui.set('include-0','yes');stale=true;
    await ui.click('use-hits');
    assert.match(ui.errors.at(-1),/过期/);
    assert.equal(ui.get('excerpt').value,'');
    assert.deepEqual(calls,[]);
});
test('信息检索 UI · 混合检索只发送手填词，按预算反馈、预览和采用，后续发言变化不许可沿用',async()=>{
    const {search,calls,prompts}=service();
    const messages=[{name:'本地人',text:'不能发送的词'}];
    const ui=fixture(draft(),{research:search,recent:()=>structuredClone(messages)});
    ui.set('scope','both');ui.set('local-source','chat');ui.set('local-word','不能发送');
    ui.set('endpoint',endpoint);
    await ui.click('research');assert.equal(calls.length,0);
    ui.set('web-word','天气');await ui.click('research');
    assert.equal(calls.length,1);
    assert.doesNotMatch(JSON.stringify([prompts,calls]),/不能发送|旧港|本地人/);
    ui.set('include-0','yes');ui.set('include-1','yes');ui.set('budget','24');
    assert.match(ui.text(),/超出预算未纳入/);
    ui.set('budget','4000');await ui.click('use-hits');
    assert.match(ui.get('excerpt').value,/不能发送的词/);
    assert.match(ui.get('excerpt').value,/example.invalid\/weather/);
    messages[0].text='新内容';await ui.click('attach');
    assert.match(ui.errors.at(-1),/近期发言/);
});
test('信息检索 UI · 仅联网不读取本地，取消也清空单次密钥',async()=>{
    const {search,calls}=service({allowed:false});
    let reads=0;
    const ui=fixture(draft(),{research:search,recent:()=>{reads++;return [];}});
    ui.set('scope','web');ui.set('provider','tavily');ui.set('secret',key);ui.set('web-word','天气');
    await ui.click('research');
    assert.equal(ui.get('secret').value,'');
    assert.deepEqual(calls,[]);assert.equal(reads,0);
    assert.doesNotMatch(JSON.stringify(ui.snapshots),new RegExp(key));
});
test('信息重置 · 只改当前候选，保留历史与收纳，重置前改动不再进入提醒',async()=>{
    const v=draft();
    v.panels[0]=model.publish(v.panels[0]);
    const after=model.applyTarget(v,{id:'one:field',before:'仓库',after:'哨站'});
    const other=structuredClone(after);
    const ui=fixture(after,{});
    await ui.click('collect');
    await ui.click('reset-branch');
    assert.deepEqual(ui.errors,[]);
    assert.equal(other.panels[0].current.fields[0].value,'哨站');
    assert.equal(after.panels[0].current.fields[0].value,'仓库');
    assert.equal(after.panels[0].history.length,2);
    assert.equal(ui.preferences.read().value.library[0].doc.fields[0].value,'哨站');
    assert.doesNotMatch(model.reminders(after,{remind:['one']})[0].text,/哨站/);
    assert.equal(ui.get('reset-branch'),undefined);
    const next=model.applyTarget(after,{id:'one:field',before:'仓库',after:'商铺'});
    model.forgetVersion(next.panels[0],0);model.validate(next);
    const reminder=model.reminders(next,{remind:['one']})[0].text;
    assert.match(reminder,/仓库 → .*商铺/);assert.doesNotMatch(reminder,/哨站/);
    assert.equal(model.resetBranch(next.panels[0]).current.fields[0].value,'仓库');
    assert.throws(()=>model.validate({panels:[{...next.panels[0],since:99}]}));
    assert.throws(()=>model.resetBranch({...next.panels[0],draft:next.panels[0].current}));
    const cancel=fixture(other,{},{confirm:async()=>false});
    await cancel.click('reset-branch');
    assert.equal(other.panels[0].current.fields[0].value,'哨站');
});
test('信息重置 · 进度图往返后同楼两个候选保留不同提醒与面板版本',()=>{
    const key='synthetic', owner='amin.information', codec={...model,schema:1};
    const models=new Map([[owner,codec]]);
    const swipes=['向东','向西'];
    const tokens=swipes.map((mes,swipe_id)=>selection({key,label:'合成聊天',assertActive(){},
        context:()=>({chat:[{mes,swipes,swipe_id}]})}).tokens);
    const base=draft();
    base.panels[0]=model.publish(base.panels[0]);
    const revised=model.applyTarget(base,{id:'one:field',before:'仓库',after:'哨站'});
    let graph=emptyGraph(key);
    function save(path,value) {
        graph=apply(graph,path,owner,models,{type:'edit',head:locate(graph,path).head,value});
    }
    for(const path of tokens)save(path,revised);
    save(tokens[0],{panels:[model.resetBranch(revised.panels[0])]});
    const {raw,meta}=encode(graph,key,models);
    const restored=decode(key,meta,raw,models);
    const [east,west]=tokens.map(path=>content(restored,locate(restored,path).head,owner,codec));
    assert.doesNotMatch(model.reminders(east,{remind:['one']})[0].text,/哨站/);
    assert.match(model.reminders(west,{remind:['one']})[0].text,/哨站/);
    assert.deepEqual(west,revised);
});
