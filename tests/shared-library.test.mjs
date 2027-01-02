import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { catalog, contracts } from '../catalog.js';
import { defaults, definition } from '../apps/effects/library.js';
import { setup } from './information-harness.mjs';
import { libraryStorage } from './library-harness.mjs';

const E='amin.effects', S='amin.status', W='amin.writing', D='amin.dice', R='amin.reading';
const account = JSON.stringify(['user','one']);
const pack = (title='夜视', original='仅共用资料', id='shared_lamp') => ({
    groups:[], skills:[{...definition(id),name:title,original,rule:'看清路牌'}],
});
const writing = {format:'amin.writing.shared/1',next:2,writing:[{id:'shared-w-0123456789abcdef0123456789abcdef-1',name:'短句',text:'用短句描写。'}],
    content:[],trash:{}};
const storeKey = (id,who=account) => JSON.stringify(['shared-library', who, id]);

function harness(t) {
    const fixture=libraryStorage(t), {storage} = fixture, events=[];
    async function enter(key,accountKey=account) {
        const life = new AbortController(), editors=new Map(), notifications=[];
        t.after(()=>life.abort());
        // Keep the real catalogs, validators, storage, progress, sessions and
        // candidates. Replace only the view to observe its granted capabilities.
        const directory=createDirectory(catalog.map(pkg=>{
            const {id,stores}=pkg.manifest;
            if (![E,S,W,D,R].includes(id)) return pkg;
            return {...pkg,load:async()=>stores.includes('progress') ? {
                mountEditor(root,fields) { editors.set(id,fields); },
            } : {
                activate(ctx) { return {mount(){editors.set(id,ctx);}}; },
            }};
        }),contracts);
        assert.deepEqual(directory.errors,[]);
        const chat=[{mes:'第一条',swipe_id:0,swipes:['第一条','另一个候选']}];
        const scope={key,label:key,accountKey,context:()=>({chat}),assertActive(){life.signal.throwIfAborted();}};
        const client=await openSession({scope,storage,directory,contracts,drafts:new Map(),signal:life.signal,
            confirm:async()=>true, changed(){}, report:v=>notifications.push(v), sharedChanged:(...args)=>events.push(args)});
        async function open(id=E) {
            if (!client.snapshot().apps.find(m=>m.id===id)?.installed) await client.manage(id,'install');
            const ui=setup('library',()=>{},null);
            const close=await client.mount(id,ui.root);
            t.after(close);
            const fields=editors.get(id);
            assert.ok(fields,ui.text());
            return {...fields, close};
        }
        return {...client,open,notifications,chat,leave:()=>life.abort()};
    }
    return {...fixture,enter,events};
}

test('同账号的能力库跨聊天直接可用，搜索和数据磁贴无需本地副本或任何进度',async t=>{
    const {enter,storage,events}=harness(t), a=await enter('A'), b=await enter('B');
    const {sharedLibrary:lib,preferences}=await a.open();
    const initial=await storage.raw('A');
    const next=pack(), saving=lib.write(next,'');
    next.skills[0].name='未保存的修改';
    const stamp=await saving;
    assert.equal(events.length,1);
    assert.deepEqual(events[0],[account,E,stamp.version,true]);
    assert.doesNotMatch(JSON.stringify(events),/夜视|看清路牌|共用资料/);
    assert.deepEqual(await storage.raw('A'),initial);
    assert.deepEqual(preferences.read(),{value:null,version:0});
    assert.deepEqual(await b.search('夜视'),[]);
    await b.manage(E,'install');
    const before=await storage.raw('B');
    assert.deepEqual((await b.search('仅共用资料')).map(r=>r.ref),['skill:shared_lamp']);
    const tiles=await b.tileData({pick:E});
    const tile=tiles.find(r=>r.key==='skill:shared_lamp');
    assert.match(tile.title,/夜视/);
    assert.doesNotMatch(JSON.stringify(tiles),/看清路牌|仅共用资料/);
    assert.deepEqual(await b.tileData({tiles:[tile]}),[]);
    const {sharedLibrary:other}=await b.open();
    assert.deepEqual(await other.read(),{...stamp,value:pack()});
    assert.deepEqual(before,await storage.raw('B'));
    assert.equal(await storage.rawProgress('B'),undefined);
    assert.doesNotMatch(JSON.stringify(await b.exportAll()),/仅共用资料|看清路牌/);
    assert.deepEqual(await b.materials(),{reminders:[],replacements:[]});
    const c=await enter('C',JSON.stringify(['user','two']));
    const blank=(await c.open()).sharedLibrary;
    assert.deepEqual(await blank.read(),{value:null,version:''});
    assert.deepEqual(await c.search('夜视'),[]);
    assert.equal((await (await enter('missing',null)).open()).sharedLibrary,undefined);
});

test('同账号四个库各自校验，不接受偏好、正文、进度、消息关联和其他应用的字段',async t=>{
    const {enter,data}=harness(t), a=await enter('A');
    const values=[[E,pack(),{enabled:true}],[S,{templates:[]},{locked:[]}],[D,{presets:[]},{links:[]}],[W,writing,{creative:{draft:'不能带走'}}]];
    for(const [id,value,bad] of values){
        const lib=(await a.open(id)).sharedLibrary;
        await assert.rejects(lib.write({...value,...bad},''));
        assert.ok(!data.has(storeKey(id)));
        const {version}=await lib.write(value,'');
        assert.deepEqual(await lib.read(),{version,value});
        assert.deepEqual(data.get(storeKey(id)),{version,value});
        await assert.rejects(lib.write(null,version));
        assert.deepEqual(await lib.read(),{version,value});
    }
    assert.equal((await a.open(R)).sharedLibrary,undefined);
    assert.deepEqual(await a.promptPresets.read(),{value:null,version:''});
    assert.equal((await a.presets.read()).entries.length,0);
});

test('同库旧版本写入冲突，两个聊天并发不能互相覆盖，关闭和取消后不会写入',async t=>{
    const {enter,hooks}=harness(t), a=await enter('A'),b=await enter('B');
    const one=await a.open(),two=await b.open(), left=one.sharedLibrary,right=two.sharedLibrary;
    const result=await Promise.allSettled([left.write(pack('甲'),''),right.write(pack('乙'),'')]);
    assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(result.find(r=>r.status==='rejected').reason.code,'CONFLICT');
    const current=await right.read();
    const abort=new AbortController();
    hooks.beforeCommit=()=>abort.abort();
    await assert.rejects(left.write(pack('取消'),current.version,abort.signal),{code:'EXPIRED'});
    delete hooks.beforeCommit;
    assert.deepEqual(await right.read(),current);
    one.close();
    await assert.rejects(left.write(pack('关闭'),current.version));
    b.leave();
    await assert.rejects(right.read());
    assert.deepEqual(await (await a.open()).sharedLibrary.read(),current);
});

test('同一聊天的另一窗口停用、重装后，未收到通知的旧窗口也不能读写，清除本聊不删共用库',async t=>{
    const {enter}=harness(t), a=await enter('A');
    const one=await a.open(), s=await one.sharedLibrary.write(pack(),'');
    await one.preferences.write({...defaults(),skills:[{...definition('local'),name:'本聊',original:'甲原文'}]},0);
    const b=await enter('A');
    await b.manage(E,'disable');
    await assert.rejects(one.sharedLibrary.read(),{code:'EXPIRED'});
    await b.manage(E,'enable');
    await assert.rejects(one.sharedLibrary.write(pack('覆盖'),s.version),{code:'EXPIRED'});
    const fresh=(await b.open()).sharedLibrary;
    assert.deepEqual(await fresh.read(),{value:pack(),...s});
    await b.manage(E,'uninstall');
    await b.manage(E,'clear');
    assert.deepEqual(await b.search('夜视'),[]);
    const next=await b.open();
    assert.deepEqual(next.preferences.read(),{value:null,version:0});
    assert.deepEqual(await next.sharedLibrary.read(),{value:pack(),...s});
    await assert.rejects(one.sharedLibrary.write(pack('过时'),s.version),{code:'EXPIRED'});
});

test('世界书十万汉字能直接入库，不放宽原有小型模板容量，损坏内容不当成空库覆盖',async t=>{
    const {enter,data}=harness(t), a=await enter('A');
    const lib=(await a.open()).sharedLibrary;
    const long=pack('长原文','甲'.repeat(100000));
    await lib.write(long,'');
    assert.deepEqual((await lib.read()).value,long);
    await assert.rejects(a.promptPresets.write({text:'乙'.repeat(100000)},''),{code:'QUOTA'});
    const entry=data.get(storeKey(E));
    entry.value.skills[0].user='不允许保存的角色';
    await assert.rejects(lib.read());
    await assert.rejects(lib.write(pack(),''),{code:'CONFLICT'});
    await assert.rejects(lib.write(pack(),entry.version));
    assert.equal(data.get(storeKey(E)).value.skills[0].user,'不允许保存的角色');
});

test('共用记录异常时仅跳过该库，桌面仍可搜本聊，恢复后能再次显示共用项',async t=>{
    const {enter,data}=harness(t), a=await enter('A');
    const {sharedLibrary,preferences}=await a.open();
    await preferences.write({...defaults(),...pack('开灯','本聊原文','lamp')},0);
    await sharedLibrary.write(pack(),'');
    const broken=data.get(storeKey(E)).value.skills[0];
    broken.user='不可写入共用库的私有数据';
    assert.deepEqual((await a.search('开灯')).map(row=>row.ref),['skill:lamp']);
    assert.deepEqual(await a.search('夜视'),[]);
    assert.ok((await a.tileData({pick:E})).some(row=>row.key==='skill:lamp'));
    assert.equal(a.notifications.filter(row=>row.text.includes('共用库暂时无法读取')).length,1);
    assert.doesNotMatch(JSON.stringify(a.notifications),/私有数据/);
    delete broken.user;
    assert.deepEqual((await a.search('夜视')).map(row=>row.ref),['skill:shared_lamp']);
});

test('共用声明须有专属校验器，不能和联动范围借用相同入口',()=>{
    const pkg=catalog.find(row=>row.manifest.id===E);
    assert.equal(createDirectory([{...pkg,loadLibrary:undefined}],contracts).errors.length,1);
    assert.equal(createDirectory([{...pkg,manifest:{...pkg.manifest,
        permissions:[...pkg.manifest.permissions,'rangePresets']}}],contracts).errors.length,1);
});
