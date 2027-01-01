import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { emptyRecord, checkCommit } from '../core/storage.js';
import { selection } from '../host/selection.js';
import { emptyGraph, apply, encode, decode, locate, content } from '../services/progress/model.js';
import * as scene from '../apps/scene/model.js';
import * as dice from '../apps/dice/model.js';

async function room() {
    const key='test-floor', sceneId='amin.scene', diceId='amin.dice';
    const models=new Map([[sceneId,{...scene,schema:1}],[diceId,{...dice,schema:1}]]);
    const graph=apply(emptyGraph(key),[],sceneId,models,{type:'edit',head:-1,value:{...scene.empty(),clock:500}});
    const initial=encode(graph,key,models);
    let file=initial.raw, record={...emptyRecord(key),revision:1,token:'start',progress:initial.meta};
    for (const id of models.keys()) record.apps[id]={instance:id,enabled:true};
    const storage={
        async load(){return structuredClone(record);},
        async raw(){return structuredClone(record);},
        async rawProgress(){return file;},
        async commit(before,next,guard,signal,attachment){
            checkCommit(before,next,record);guard();
            if (attachment) file=attachment.raw;
            record=structuredClone(next);
        },
    };
    const life=new AbortController(), drafts=new Map();
    const ctx={chat:[{name:'用户',mes:'出发',is_user:true},{name:'旅人',mes:'在路上',swipe_id:0,swipes:['在路上','停下']} ]};
    const scope={key,label:'模拟',context:()=>ctx,assertActive(){life.signal.throwIfAborted();}};
    const directory=createDirectory(catalog,contracts);
    let text='前文';
    const session=await openSession({scope,directory,contracts,storage,drafts,signal:life.signal,
        confirm:async()=>true,report(){},changed(){},committed(){},
        async bindServices(){return {host:{
            input:()=>({value:text,token:text}),
            setInput(value,token){assert.equal(token,text);text=value;return {token:text};},
        }};}});
    function read(id) {
        const data=decode(key,record.progress,file,models);
        return content(data,locate(data,selection(scope).tokens).head,id,models.get(id));
    }
    function swipe(i){ctx.chat[1].swipe_id=i;ctx.chat[1].mes=ctx.chat[1].swipes[i];}
    return {session,life,drafts,read,swipe,text:()=>text,diceId,sceneId,ticket:()=>selection(scope).key};
}

test('桌面快捷操作 · 应用还在打开时换候选，原候选和新候选都不写入', async () => {
    const { session, life, read, swipe, sceneId, diceId } = await room();
    try {
        for (const [id, action] of [[sceneId, 'advance10'], [diceId, 'd20']]) {
            const pending = session.quick(id, action);
            swipe(1);
            await assert.rejects(pending, { code: 'EXPIRED' });
            for (const candidate of [1, 0]) {
                swipe(candidate);
                assert.equal(read(sceneId).clock, 500);
                assert.equal(read(diceId).rolls.length, 0);
            }
        }
    } finally { life.abort(); }
});

test('会话快捷操作 · 当前楼保存，历史楼拒绝，换候选旧回执不可用',async()=>{
    const {session,life,read,swipe,diceId,sceneId,text}=await room();
    const floor=index=>({floor:{index,assertActive(){}}});
    await assert.rejects(session.quick(sceneId,'advance10',floor(0)),{code:'DIRTY'});
    await assert.rejects(session.quick(diceId,'d20',floor(0)),{code:'DIRTY'});
    const step=await session.quick(sceneId,'shortRest',floor(1));
    assert.equal(read(sceneId).clock,560);
    assert.equal(await step.undo(),true);
    assert.equal(read(sceneId).clock,500);
    const roll=await session.quick(diceId,'d20');
    assert.equal(read(diceId).rolls.length,1);
    assert.equal(text(),'前文');
    swipe(1);
    assert.equal(read(diceId).rolls.length,0);
    assert.throws(roll.append);
    assert.equal(text(),'前文');
    life.abort();
});

test('会话快捷操作 · 保护未保存编辑，拒绝跨版本撤销，追加骰点不发送',async()=>{
    const {session,life,drafts,read,sceneId,diceId,text,ticket}=await room();
    const first=await session.quick(sceneId,'advance10');
    assert.equal(read(sceneId).clock,510);
    await session.quick(sceneId,'longRest');
    await assert.rejects(first.undo());
    assert.equal(read(sceneId).clock,990);
    const memory=drafts.get(sceneId).memory;
    memory.draft={entries:{[ticket()]:{value:{...read(sceneId),clock:999},ref:2}}};
    await assert.rejects(session.quick(sceneId,'advance10'),{code:'DIRTY'});
    assert.equal(read(sceneId).clock,990);
    const roll=await session.quick(diceId,'d20');
    roll.append();
    assert.equal(text(),'前文\n'+roll.message);
    assert.throws(roll.append);
    life.abort();
});
