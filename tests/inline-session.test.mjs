import test from 'node:test';
import assert from 'node:assert/strict';
import { openSession } from '../core/session.js';
import { checkCommit, emptyRecord } from '../core/storage.js';
import { createDirectory } from '../core/directory.js';
import { catalog, contracts } from '../catalog.js';
import { selection } from '../host/selection.js';
import { bindServices } from '../host/tavern.js';
import { apply, content, decode, emptyGraph, encode, locate } from '../services/progress/model.js';
import { fieldsOf } from '../apps/linkage/analysis.js';
import { activate } from '../apps/linkage/index.js';
import * as status from '../apps/status/model.js';

const S = 'amin.status', L = 'amin.linkage';
const reply = n => '行程 · 人数=' + n;
const output = (n, field = 'F1') => JSON.stringify({events:[{
    quote:reply(n), reason:'队员到达', changes:[{field,after:String(n)}],
}]});
const user = mes => ({is_user:true,name:'旅客',mes});
const assistant = n => ({name:'队长',mes:reply(n)});

// Real SDK, generation, review and batch persistence. Only the editor DOM and disk
// are replaced. A separate model invocation is observable even if it returns no changes.
async function fixture(t, {key = 'inline-hike', delivery = 'inline', mode = 'auto'} = {}) {
    const chat = [user('未授权用户消息')], sent = [], notices = [], confirmations = [];
    const context = {chat, aminPreview:true, mainApi:'mock', async generateRaw(arg) {
        sent.push(arg.prompt);
        return '{"events":[]}';
    }};
    const scope = { key, label:'合成队伍', context:()=>context, assertActive(){} };
    const models = new Map([[S,{...status,schema:1}]]);
    const value = {groups:[{id:'trip',title:'行程',fields:[
        {id:'v',name:'人数',type:'number',value:'2'},
        {id:'hidden',name:'未授权字段',type:'text',value:'未授权备注'},
    ]}]};
    const seed = encode(apply(emptyGraph(key),selection(scope).tokens,S,models,
        {type:'edit',value,head:-1}),key,models);
    let raw = seed.raw, record = {...emptyRecord(key),revision:1,token:'seed',progress:seed.meta};
    for (const id of [S,L]) record.apps[id] = {instance:'instance-'+id,enabled:true};
    const storage = {
        load:async()=>structuredClone(record),raw:async()=>structuredClone(record),rawProgress:async()=>raw,
        async commit(old,next,guard,signal,attachment) {
            checkCommit(old,next,record);
            guard();
            if (attachment) {
                assert.equal(attachment.previous,raw);
                raw = attachment.raw;
            }
            record=structuredClone(next);
        },
    };
    let ctx, app, life;
    const directory = createDirectory(catalog.map(pkg=>pkg.manifest.id !== L ? pkg : {
        ...pkg,load:async()=>({activate(api) {
            ctx=api;
            app=activate(api);
            return {...app,mount(){}};
        }}),
    }),contracts);
    async function open(extra = {}) {
        life?.abort();
        life = new AbortController();
        ctx=app=null;
        return openSession({scope:{...scope,...extra},storage,directory,contracts,bindServices,drafts:new Map(),
            signal:life.signal, changed(){}, committed(){},report(msg){notices.push(msg.text);},
            async confirm(request) { confirmations.push(request);return true; }});
    }
    t.after(()=>life?.abort());
    const read = () => {
        const graph=decode(key,record.progress,raw,models);
        return content(graph,locate(graph,selection(scope).tokens).head,S,models.get(S)).groups[0].fields;
    };
    function editStatus(change) {
        const before = decode(key,record.progress,raw,models), tokens = selection(scope).tokens;
        const {head} = locate(before,tokens);
        const value = structuredClone(content(before,head,S,models.get(S)));
        change(value.groups[0].fields);
        const saved = encode(apply(before,tokens,S,models,{type:'edit',value,head}),key,models);
        raw=saved.raw;
        record.progress=saved.meta;
        record.token='edited-'+(++record.revision);
    }
    const authorize = async (route = delivery, fieldsMode = mode, includeUser=false) => {
        await (await open()).mount(L,{});
        const tx = await ctx.batch.open();
        const fields = fieldsOf(tx).filter(f=>f.title==='行程 · 人数').map(f=>({...f,mode:fieldsMode}));
        assert.equal(fields.length,1);
        assert.equal(await ctx.analysis.enable({fields,includeUser,delivery:route},tx,ctx.signal),true);
    };
    const generate = async (excludeLast=false) => {
        const session = await open({generating:true,armInline(){}});
        return session.generationMaterials({signal:life.signal,excludeLast});
    };
    const prepare = async (expected='2', excludeLast=false) => {
        const {inline}=await generate(excludeLast);
        assert.ok(inline,notices.join('\n'));
        await inline.assertActive();
        const data=JSON.parse(inline.text.split('\n').find(s=>s.startsWith('{"fields":')));
        assert.deepEqual(data.fields.map(f=>[f.field,f.value]),[['F1',expected]]);
        assert.match(data.fields[0].title,/行程 · 人数/u);
        assert.doesNotMatch(inline.text,/未授权字段|未授权备注|未授权用户消息/u);
        assert.match(inline.ticket.nonce,/^[a-f0-9]{32}$/);
        assert.ok(inline.text.includes('<!--AMINOS:'+inline.ticket.nonce));
        return inline.ticket;
    };
    const complete = async (ticket, result) => {
        const session=await open({completed:true,...(ticket ? {inlineResult:{ticket,output:result}} : {})});
        await session.afterReply();
        return session;
    };
    await authorize();
    return {chat,context,sent,notices,confirmations,open,read,editStatus,authorize,generate,prepare,complete,record:()=>record,
        suggestions:()=>app?.suggestions() ?? null};
}

test('旧授权未指定 delivery 时仍在完成后单独分析一次，只提交已授权字段',async t=>{
    const e=await fixture(t,{delivery:'separate'});
    assert.equal(e.record().apps[L].analysis.delivery,'separate');
    delete e.record().apps[L].analysis.delivery;
    e.chat.push(assistant(3));
    const session=await e.complete();
    await session.afterReply();
    assert.equal(e.sent.length,1);
    assert.match(e.sent[0],/行程 · 人数/u);
    assert.doesNotMatch(e.sent[0],/未授权/u);
    assert.equal(e.read()[0].value,'2');
});

test('同次授权仅附加一项，连续两楼从各自起点取值，重复完成不再执行或二发',async t=>{
    const e=await fixture(t);
    assert.equal(e.record().apps[L].analysis.delivery,'inline');
    assert.match(e.confirmations.at(-1).preview,/行程 · 人数/u);
    assert.doesNotMatch(e.confirmations.at(-1).preview,/未授权字段|未授权备注|未授权用户消息/u);
    const first=await e.prepare();
    e.chat.push(assistant(3));
    const session=await e.complete(first,output(3));
    assert.equal(e.read()[0].value,'3',e.notices.join('\n'));
    const revision=e.record().revision;
    await session.afterReply();
    assert.equal(e.record().revision,revision);
    e.chat.push(user('继续'));
    const second=await e.prepare('3');
    assert.notEqual(first.nonce,second.nonce);
    e.chat.push(assistant(4));
    await e.complete(second,output(4));
    assert.deepEqual(e.read().map(f=>f.value),['4','未授权备注'],e.notices.join('\n'));
    assert.deepEqual(e.sent,[]);
});

test('普通预览不生成同次附录，正文模型改变后旧授权暂停',async t=>{
    const e=await fixture(t);
    const idle=await e.open();
    assert.equal((await idle.generationMaterials()).inline,undefined);
    const ticket=await e.prepare();
    e.context.mainApi='another-mock';
    assert.equal((await e.generate()).inline,undefined);
    e.chat.push(assistant(3));
    await assert.rejects(e.complete(ticket,output(3)),{code:'EXPIRED'});
    assert.equal(e.read()[0].value,'2');
    assert.deepEqual(e.sent,[]);
});

test('同次授权不允许另带上一条用户输入，拒绝后保持原有独立分析设置',async t=>{
    const e=await fixture(t,{delivery:'separate'});
    const before=structuredClone(e.record());
    await assert.rejects(e.authorize('inline','auto',true),{code:'DENIED'});
    assert.deepEqual(e.record(),before);
    assert.equal((await e.generate()).inline,undefined);
    assert.deepEqual(e.sent,[]);
});

test('同次审核只保留待审建议，候选切换后不能继续使用',async t=>{
    const e=await fixture(t,{mode:'review'});
    const ticket=await e.prepare();
    const row={...assistant(3),swipe_id:0,swipes:[reply(3),reply(4)]};
    e.chat.push(row);
    await e.complete(ticket,output(3));
    assert.equal(e.suggestions()?.events[0].quote,reply(3),e.notices.join('\n'));
    row.swipe_id=1;
    row.mes=reply(4);
    assert.equal(e.suggestions(),null);
    assert.equal(e.read()[0].value,'2');
    assert.deepEqual(e.sent,[]);
});

test('swipe 排除当前回复，从父楼生成新候选，切回时各自保存',async t=>{
    const e=await fixture(t);
    const first=await e.prepare();
    const row={...assistant(3),swipe_id:0,swipes:[reply(3)]};
    e.chat.push(row);
    await e.complete(first,output(3));
    assert.equal(e.read()[0].value,'3',e.notices.join('\n'));
    const second=await e.prepare('2',true);
    assert.equal(first.parent,second.parent);
    row.swipes.push(reply(4));
    row.swipe_id=1;
    row.mes=reply(4);
    await e.complete(second,output(4));
    assert.equal(e.read()[0].value,'4',e.notices.join('\n'));
    row.swipe_id=0;
    row.mes=reply(3);
    assert.equal(e.read()[0].value,'3');
    assert.deepEqual(e.sent,[]);
});

test('同一回复经新会话再次回收，已处理字段不可重复入账',async t=>{
    const e=await fixture(t);
    const ticket=await e.prepare();
    e.chat.push(assistant(3));
    await e.complete(ticket,output(3));
    const saved=structuredClone(e.record());
    assert.equal(e.read()[0].value,'3');
    await assert.rejects(e.complete(ticket,output(3)),{code:'EXPIRED'});
    assert.deepEqual(e.record(),saved);
    assert.deepEqual(e.sent,[]);
});

test('发出后编辑了父楼，旧回复不能写到另一条路径',async t=>{
    const e=await fixture(t);
    const ticket=await e.prepare();
    e.chat[0].mes='改变行程';
    e.chat.push(assistant(3));
    const saved=structuredClone(e.record());
    await assert.rejects(e.complete(ticket,output(3)),{code:'EXPIRED'});
    assert.deepEqual(e.record(),saved);
    assert.deepEqual(e.sent,[]);
});

test('回复完成与回收之间切换候选，取消写入且不补发',async t=>{
    const e=await fixture(t);
    const ticket=await e.prepare();
    const row={...assistant(3),swipes:[reply(3),reply(4)],swipe_id:0};
    e.chat.push(row);
    const session=await e.open({completed:true,inlineResult:{ticket,output:output(3)}});
    row.swipe_id=1;
    row.mes=reply(4);
    await assert.rejects(session.afterReply(),{code:'EXPIRED'});
    assert.equal(e.read()[0].value,'2');
    assert.deepEqual(e.sent,[]);
});

test('另一聊天即使同文同字段同连接也不接收旧回执',async t=>{
    const a=await fixture(t,{key:'inline-east'}), b=await fixture(t,{key:'inline-west'});
    const ticket=await a.prepare();
    b.chat.push(assistant(3));
    await assert.rejects(b.complete(ticket,output(3)),{code:'EXPIRED'});
    assert.equal(b.read()[0].value,'2');
    assert.deepEqual([...a.sent,...b.sent],[]);
});

test('撤销后不再附加，不接收在途结果，重新授权也不追认旧票',async t=>{
    const e=await fixture(t);
    const ticket=await e.prepare();
    await (await e.open()).revoke(L,'analysis');
    assert.equal(e.record().apps[L].analysis,undefined);
    assert.equal((await e.generate()).inline,undefined);
    e.chat.push(assistant(3));
    await e.complete(ticket,output(3));
    assert.equal(e.read()[0].value,'2');
    await e.authorize();
    await assert.rejects(e.complete(ticket,output(3)),{code:'EXPIRED'});
    assert.equal(e.read()[0].value,'2');
    assert.deepEqual(e.sent,[]);
});

test('授权目标改名后停止附加，重新授权前不使用同名替代字段',async t=>{
    const e=await fixture(t);
    const ticket=await e.prepare();
    e.editStatus(fields=>{
        fields[0].name='人数上限';
        fields.push({id:'new',name:'人数',type:'number',value:'1'});
    });
    assert.equal((await e.generate()).inline,undefined);
    e.chat.push(assistant(3));
    await assert.rejects(e.complete(ticket,output(3)),{code:'EXPIRED'});
    assert.deepEqual(e.read().map(f=>f.value),['2','未授权备注','1']);
    assert.deepEqual(e.sent,[]);
});

test('生成期间修改已授权值，在途提议过期，新请求读取新值',async t=>{
    const e=await fixture(t);
    const ticket=await e.prepare();
    e.editStatus(fields=>{fields[0].value='6';});
    e.chat.push(assistant(3));
    await assert.rejects(e.complete(ticket,output(3)),{code:'EXPIRED'});
    assert.equal(e.read()[0].value,'6');
    await e.prepare('6',true);
    assert.deepEqual(e.sent,[]);
});

for (const [label,result] of [
    ['未收到附录',undefined],['附录为空',''],['无变化','{"events":[]}'],
    ['结果损坏','{"events":'],['字段不在授权内',output(3,'F2')],
]) test('同次生成遇到'+label+'时不补发、不自动写入',async t=>{
    const e=await fixture(t);
    const ticket=await e.prepare();
    e.chat.push(assistant(3));
    const saved=structuredClone(e.record());
    await e.complete(result===undefined ? undefined : ticket,result);
    assert.deepEqual(e.record(),saved);
    assert.deepEqual(e.sent,[]);
});

test('同次改为独立分析时，旧回执不能触发额外请求，下次正常独立分析',async t=>{
    const e=await fixture(t);
    const ticket=await e.prepare();
    await e.authorize('separate');
    assert.equal((await e.generate()).inline,undefined);
    e.chat.push(assistant(3));
    await e.complete(ticket,output(3));
    assert.deepEqual(e.sent,[]);
    assert.equal(e.read()[0].value,'2');
    e.chat.push(user('继续'),assistant(4));
    await e.complete();
    assert.equal(e.sent.length,1);
    assert.match(e.sent[0],/行程 · 人数=4/u);
    assert.doesNotMatch(e.sent[0],/未授权|<!--AMINOS/u);
});
