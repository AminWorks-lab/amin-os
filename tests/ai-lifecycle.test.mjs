import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import * as service from '../services/ai/index.js';
import { blank, profile as newProfile } from '../services/ai/config.js';
import { openSession } from '../core/session.js';
import { createDirectory } from '../core/directory.js';
import { checkCommit, emptyRecord } from '../core/storage.js';
import { catalog, contracts } from '../catalog.js';
import { bindServices } from '../host/tavern.js';

function fixture() {
    const config = blank(), key = crypto.randomUUID();
    const profile = config.profiles[0];
    Object.assign(profile,{mode:'direct',base:'https://example.invalid/v1',model:'mock'});
    const state = {config,key,profile,instance:'A',version:1, requests:[], live:true};
    const identity = () => ({instance:state.instance,version:state.version});
    const bind = id => service.createAI({
        scope:{key,context:()=>({})},manifest:{id,permissions:['analysis']},signal:new AbortController().signal,
        assertActive(){},confirm:()=>state.confirm?.() ?? true,settings:()=>config,aiIdentity:identity,
        verifyAI:async signal=>{
            assert.ok(signal);
            if(!state.live)throw Object.assign(Error('stale'),{code:'EXPIRED'});
        },
        fetchImpl:async(url,options)=>{
            state.requests.push({url,options});
            if(state.pause)await state.pause.promise;
            return Response.json({choices:[{message:{content:'ok'}}],data:[{id:'mock'}]});
        },
    });
    state.admin=bind('amin.ai').admin;
    state.ai=bind('amin.writing');
    state.save=()=>{state.version++;service.syncAI?.(key,identity(),config);};
    state.admin.setKey(profile.id,'synthetic');
    return state;
}

test('同聊天旧安装的密钥和自动授权不随相同配置进入新安装',async()=>{
    const f=fixture();
    const stamp=f.ai.background.route().stamp;
    f.instance='B';
    assert.equal(f.admin.hasKey(f.profile.id),false);
    assert.notEqual(f.ai.background.route().stamp,stamp);
    await f.ai.generate('test');
    assert.equal(f.requests[0].options.headers.Authorization,undefined);
});

test('连续同页编辑保留同址密钥，删除重建或改址后再切回都不复用',()=>{
    for(const mode of ['delete','address','mode','missed']) {
        const f=fixture(), p=f.profile;
        p.model='mock2';
        f.save();
        assert.equal(f.admin.hasKey(p.id),true);
        if(mode==='delete'){
            f.config.defaultId='other';
            f.config.profiles=[newProfile('other')];
        }
        if(mode==='address')p.base='https://another.invalid/v1';
        if(mode==='mode')p.mode='relay';
        if(mode==='missed')f.version++;
        f.save();
        f.config.profiles=[p];
        f.config.defaultId=p.id;
        p.base='https://example.invalid/v1';
        p.mode='direct';
        f.save();
        assert.equal(f.admin.hasKey(p.id),false,mode);
    }
});

test('真实会话通过宿主桥核验另一页的应用与设置，重新启用和卸载后保留配置但不保留密钥',async()=>{
    const key=crypto.randomUUID(), app='amin.ai', writer='amin.writing';
    const calls=[], life=new AbortController();
    const context={mainApi:'mock',generateRaw:async()=>{calls.push('call');return 'OK';}};
    const scope={key,label:'测试',assertActive(){},context:()=>context};
    let row={...emptyRecord(key),revision:1,token:'1'};
    for(const id of [app,writer])row.apps[id]={enabled:true,instance:crypto.randomUUID()};
    const storage={
        async load(){return structuredClone(row);},
        async raw(){return structuredClone(row);},
        async commit(old,next,check){checkCommit(old,next,row);check();row=structuredClone(next);},
    };
    const directory=createDirectory(catalog.map(pkg=>[app,writer].includes(pkg.manifest.id)
        ? {...pkg,load:async()=>({activate:sdk=>({mount(root){root.sdk=sdk;}})})} : pkg),contracts);
    const session=await openSession({scope,directory,contracts,signal:life.signal,storage,drafts:new Map(),
        confirm:async()=>true,report(){},changed(){},committed(){},bindServices});
    const mount=async id=>{const root={};await session.mount(id,root);return root.sdk;};
    const w=await mount(writer);
    let editor=await mount(app);
    const config=blank();
    config.profiles.push({...newProfile('alt'),mode:'direct',base:'https://example.invalid/v1',model:'demo'});
    await editor.store.write(config,0);
    editor.host.ai.setKey('alt','synthetic');
    config.profiles[1].model='demo2';
    await editor.store.write(config,1);
    assert.equal(editor.host.ai.hasKey('alt'),true);
    await editor.store.write(blank(),2);
    await editor.store.write(config,3);
    assert.equal(editor.host.ai.hasKey('alt'),false);
    for(const [remove,restore] of [['disable','enable'],['uninstall','install']]){
        editor.host.ai.setKey('alt','synthetic');
        await session.manage(app,remove);
        await session.manage(app,restore);
        editor=await mount(app);
        assert.equal(editor.host.ai.hasKey('alt'),false);
    }
    assert.equal(await w.host.generate('test'),'OK');
    for(const mutate of [()=>row.apps[app].instance='new',()=>row.data[app].version++,
        ()=>row.apps[writer].enabled=false,()=>row.data[app].value.profiles[0].name='other']){
        const previous=structuredClone(row);
        mutate();
        await assert.rejects(w.host.generate('test'),{code:'EXPIRED'});
        row=previous;
    }
    assert.deepEqual(calls,['call']);
    life.abort();
});

test('外页撤权时队列不再发出，迟到结果与读取模型也拒绝',async()=>{
    const f=fixture();
    f.pause=Promise.withResolvers();
    const a=f.ai.generate('first'),b=f.ai.generate('queued');
    await tick();
    assert.equal(f.requests.length,1);
    f.live=false;
    f.pause.resolve();
    const results=await Promise.allSettled([a,b]);
    assert.deepEqual(results.map(r=>r.reason?.code),['EXPIRED','EXPIRED']);
    await assert.rejects(f.admin.models(f.profile.id),{code:'EXPIRED'});
    assert.equal(f.requests.length,1);
});

test('清除密钥立即撤销在途、排队和读取列表的操作',async()=>{
    const f=fixture();
    f.pause=Promise.withResolvers();
    const results=Promise.allSettled([f.ai.generate('first'),f.ai.generate('queued'),f.admin.models(f.profile.id)]);
    await tick();
    f.admin.forget(f.profile.id);
    await tick();
    const aborted=f.requests.map(r=>r.options.signal.aborted);
    f.pause.resolve();
    assert.deepEqual((await results).map(r=>r.reason?.code),Array(3).fill('MODEL_CHANGED'));
    assert.deepEqual(aborted,[true,true]);
    assert.equal(f.requests.length,2);
});

test('清除应用时取消仍等授权的任务，包括未携带密钥的请求',async()=>{
    const f=fixture();
    f.admin.forget(f.profile.id);
    const pending=Promise.withResolvers();
    f.confirm=()=>pending.promise;
    const task=f.ai.generate('test');
    service.clearAI(f.key);
    pending.resolve(true);
    await assert.rejects(task,{code:'EXPIRED'});
    assert.equal(f.requests.length,0);
});
