import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { emptyRecord, checkCommit, validateRecord } from '../core/storage.js';
import { bindServices } from '../host/tavern.js';
import { watchPrompts } from '../host/prompts.js';
import { projectWorldScan } from '../host/world-scan.js';

const app = 'amin.worldbooks', world = '旅行手册', key = JSON.stringify(['file',world]);
const flags = [{key, uid:null, enabled:true}, {key,uid:'0',enabled:false}, {key,uid:'1',enabled:true}];
const events = ['CHAT_CHANGED','GENERATION_STARTED','GENERATION_AFTER_COMMANDS','GENERATE_AFTER_DATA',
    'WORLDINFO_ENTRIES_LOADED','WORLD_INFO_ACTIVATED','GENERATION_STOPPED','GENERATION_ENDED'];
async function room(t) {
    const data = new Map(), listeners = new Map(), notices = [], dialogs = [];
    const api = { yes:true, key:'A' };
    const eventSource = {
        on(name,fn) { listeners.set(name,fn); },
        removeListener(name) { listeners.delete(name); },
        async emit(name,...args) { await listeners.get(name)?.(...args); },
    };
    const entries = [
        {uid:0, key:['码头'], comment:'车站', content:'合成内容一',disable:false,options:{after:2,before:3}},
        {uid:1, key:['灯塔'], comment:'灯塔', content:'合成内容二',disable:true},
    ];
    const ctx = { mainApi:'openai', aminPreview:true, characterId:0, characters:[{ avatar:'a.png' }],
        eventSource, eventTypes:Object.fromEntries(events.map(k=>[k,k])), chat:[], worldNames:[world],
        readPreviewWorld: async()=>structuredClone({entries}) };
    const storage = {
        async load(id) { return structuredClone(data.get(id) ?? emptyRecord(id)); },
        async commit(old,next,verify) {
            verify();
            checkCommit(old,next,data.get(old.key) ?? emptyRecord(old.key));
            data.set(old.key, structuredClone(next));
        },
    };
    const directory = createDirectory(catalog.map(pkg => pkg.manifest.id !== app ? pkg : {
        ...pkg, load:async()=>({activate(context) { return { mount() { api.scan = context.host.worldbooks.scan; } }; }}),
    }),contracts);
    const emit = eventSource.emit;
    const watcher = watchPrompts({ getContext:()=>ctx, current:()=>api.scope, provide:()=>null, timeoutMs:250,
        provideWorld:({signal}) => api.provide ? api.provide(signal) : api.session.worldScan(signal),
        report:r=>notices.push(r) });
    t.after(()=>{watcher.dispose(); api.life.abort();});
    async function open(id) {
        await emit('CHAT_CHANGED');
        api.life?.abort();
        const life = api.life = new AbortController();
        ctx.chat = [{mes:id}];
        api.scope = { key:id,label:'隔离会话 '+id,context:()=>ctx,assertActive(){life.signal.throwIfAborted();} };
        const session = api.session = await openSession({scope:api.scope,directory,contracts,storage,
            signal:life.signal,drafts:new Map(),changed(){},report:r=>notices.push(r),bindServices,
            confirm:async dialog=>{dialogs.push(dialog);api.before?.();return api.yes;} });
        if (!data.get(id)?.apps[app]) await session.manage(app,'install');
        await session.mount(app,{});
    }
    function event() {
        return {globalLore:[],personaLore:[],chatLore:[],
            characterLore:entries.map(row=>({world,...structuredClone(row)}))};
    }
    async function start(type='normal',opts={},dry=false) {
        await emit('GENERATION_STARTED',type,opts,dry);
        await emit('GENERATION_AFTER_COMMANDS',type,opts,dry);
    }
    async function run(type,opts,dry) {
        const args = event();
        await start(type,opts,dry);
        await emit('WORLDINFO_ENTRIES_LOADED',args);
        await emit('GENERATION_ENDED');
        return args.characterLore.map(r=>r.disable);
    }
    await open('A');
    return Object.assign(api,{data,entries,open,dialogs,emit,event,start,run,notices});
}

test('生成快照按条目预览并二次核对，存放在当前安装记录，导出、停用与重装均不复用',async t=>{
    const a=await room(t);
    assert.equal(a.scan.supported,true);
    assert.equal(a.scan.current(),null);
    a.yes=false;
    assert.equal(await a.scan.set('夜班',flags),false);
    assert.equal(a.scan.current(),null);
    assert.match(a.dialogs.at(-1).preview,/#0 车站.*开 → 关/);
    assert.doesNotMatch(a.dialogs.at(-1).preview,/全局|合成内容/);
    a.yes=true;
    a.before=()=>a.entries[0].key.push('新');
    await assert.rejects(a.scan.set('夜班',flags),{code:'SCAN_STALE'});
    delete a.before;
    await assert.rejects(a.scan.set('夜班',[flags[0]]),{code:'SCAN_RULE'});
    await assert.rejects(a.scan.set('夜班',[flags[2],flags[2]]),{code:'SCAN_RULE'});
    assert.equal(await a.scan.set('夜班',flags),true);
    assert.equal(a.scan.current().count,2);
    assert.equal(a.scan.current().books,1);
    assert.equal(a.scan.current().enabled,1);
    assert.doesNotMatch(JSON.stringify(a.data.get('A')),/合成内容|车站/);
    assert.doesNotMatch(JSON.stringify(a.session.exportData()),/夜班/);
    const corrupt=structuredClone(a.data.get('A'));
    corrupt.apps[app].scan.rows[0].stamp='bad';
    assert.throws(()=>validateRecord(corrupt,'A'),{code:'CORRUPT'});
    await a.session.manage(app,'disable');
    assert.equal(a.session.worldScan(),null);
    await a.session.manage(app,'enable');
    await a.session.mount(app,{});
    assert.equal(a.scan.current(),null);
    await a.scan.set('夜班',flags);
    await a.session.manage(app,'uninstall');
    await a.open('A');
    assert.equal(a.scan.current(),null);
});

test('生成时只替换本次扫描的数组槽，原对象、预加载、后台、静默、重复扫描和其他聊天保持原样',async t=>{
    const a=await room(t), original=[false,true], filtered=[true,false];
    await a.scan.set('夜班',flags);
    for(const args of [['quiet'],['normal',{quiet_prompt:'私下'}],['normal',{},true],['impersonate']])
        assert.deepEqual(await a.run(...args),original);
    const event=a.event(), first=event.characterLore[0];
    Object.freeze(first);
    const scan=()=>a.emit('WORLDINFO_ENTRIES_LOADED',event);
    await scan();
    assert.equal(event.characterLore[0],first);
    await a.start();
    await scan();
    assert.notEqual(event.characterLore[0],first);
    assert.equal(first.disable,false);
    assert.deepEqual(event.characterLore.map(r=>r.disable),filtered);
    const second=a.event();
    await a.emit('WORLDINFO_ENTRIES_LOADED',second);
    assert.deepEqual(second.characterLore.map(r=>r.disable),original);
    await a.emit('GENERATION_ENDED');
    assert.deepEqual(await a.run('swipe'),filtered);
    assert.deepEqual(await a.run('regenerate'),filtered);
    await a.open('B');
    assert.deepEqual(await a.run(),original);
    await a.open('A');
    assert.deepEqual(await a.run(),filtered);
    await a.scan.revoke();
    assert.deepEqual(await a.run(),original);
});

test('条目原文、触发条件、来源或身份有变时跳过，其他明确匹配的条目仍生效',async t=>{
    const a=await room(t);
    await a.scan.set('夜班',flags);
    const {rows}=a.session.worldScan();
    for (const modify of [
        e=>{e.characterLore[0].content+='改';},e=>{e.characterLore[0].world='其他';},
        e=>{e.characterLore[0].key.push('别称');},e=>{e.characterLore[0].options.after=1;},
        e=>{e.chatLore.push({...e.characterLore[0]});},
    ]) {
        const e=a.event();
        modify(e);
        assert.deepEqual(projectWorldScan(e,rows),{changed:1,skipped:1});
        assert.deepEqual(e.characterLore.map(r=>r.disable),[false,false]);
    }
    const e=a.event();
    Object.freeze(e.characterLore);
    assert.deepEqual(projectWorldScan(e,rows),{changed:0,skipped:2});
    const f=a.event();
    f.characterLore[0].options={before:3,after:2};
    assert.equal(projectWorldScan(f,rows).changed,2);
});

test('读取中撤销、换窗撤权、换聊天和重叠生成不会将旧授权带入新一轮扫描',async t=>{
    const a=await room(t);
    await a.scan.set('夜班',flags);
    const grant=a.session.worldScan();
    await a.scan.revoke();
    assert.throws(grant.check,{code:'EXPIRED'});
    await a.scan.set('夜班',flags);
    await a.start();
    await a.start();
    const e=a.event();
    await a.emit('WORLDINFO_ENTRIES_LOADED',e);
    assert.equal(e.characterLore[0].disable,false);
    await a.emit('GENERATION_ENDED');
    const persisted=a.data.get('A');
    delete persisted.apps[app].scan;
    persisted.token+='edited';
    assert.deepEqual(await a.run(),[false,true]);
    await a.open('A');
    await a.scan.set('夜班',flags);
    let resume;
    a.provide=signal=>{
        const cached=a.session.worldScan(signal);
        return new Promise(resolve=>{resume=()=>resolve(cached);});
    };
    await a.start();
    const late=a.emit('WORLDINFO_ENTRIES_LOADED',e);
    await a.open('B');
    resume();
    await late;
    assert.deepEqual(e.characterLore.map(r=>r.disable),[false,true]);
});
