import test from 'node:test';
import assert from 'node:assert/strict';
import * as map from '../apps/map/model.js';
import * as scene from '../apps/scene/model.js';
import { harbor } from '../apps/map/sample.js';
import { travelCommands } from '../apps/map/panels.js';
import { emptyGraph, applyBatch, apply, locate, encode, decode, content } from '../services/progress/model.js';
import { transaction } from '../services/progress/batch.js';

test('地图与场景 · 旅行提交、到期事件、候选隔离、重启和联合撤回',async()=>{
    const M='amin.map',S='amin.scene',key='测试旅程';
    const models=new Map([[M,{...map,schema:1}],[S,{...scene,schema:1}]]);
    const tokens=['a'.repeat(64)], sibling=['b'.repeat(64)];
    const reload=graph=>{
        const {meta,raw}=encode(graph,key,models);
        return decode(key,meta,raw,models);
    };
    const get=(graph,path,owner)=>content(graph,locate(graph,path).head,owner,models.get(owner));
    let i=0;
    const atlas=harbor(()=>String(++i)), world=scene.empty();
    atlas.maps[0].nodes[0].description='长'.repeat(500);
    const place=scene.place('tower','钟楼');
    world.places.push(place);world.current=place.id;world.clock=0;
    world.events.push({id:'after',place:place.id,delay:5,note:'钟声停止',enabled:true});
    const seed=reload(applyBatch(emptyGraph(key),[],models,{head:-1,label:'出发前',values:{[M]:atlas,[S]:world}}));
    assert.deepEqual(get(seed,tokens,M),atlas);
    const to=map.destinations(atlas).find(p=>p.name==='东港');
    const routes=map.routes(atlas,to.id);
    assert.ok(routes.length>1);
    const selected=routes[0],minutes=map.estimate(selected,5);
    const commands=travelCommands(atlas,selected,to,'',minutes,'');
    let after=null,approved=false;
    const frame={
        head:0, key,entries:new Map([...models].map(([id,model])=>[id,{model,value:get(seed,tokens,id)}])),
        check(){},verify(){},submit(task){
            if (!approved) return false;
            after=reload(applyBatch(seed,tokens,models,{head:0,...task}));
            return true;
        },
    };
    const tx=transaction({source:M,frame,list:[{id:M,name:'地图'},{id:S,name:'场景'}],assertActive(){}});
    assert.equal(tx.query(S,'minutes'),0);
    assert.deepEqual(tx.query(S,'sceneChoices',to),[{id:'tower',name:'钟楼'}]);
    assert.throws(()=>tx.validate(commands.slice(0,1)));
    const wrong=structuredClone(commands);wrong[1].arg.minutes++;
    assert.throws(()=>tx.validate(wrong));
    assert.equal(await tx.commit(commands,'抵达东港'),false);
    assert.equal(after,null);
    approved=true;
    assert.equal(await tx.commit(commands,'抵达东港'),true);
    await assert.rejects(tx.commit(commands,'抵达东港'),{code:'EXPIRED'});
    assert.equal(get(after,tokens,M).current,to.id);
    const arrival=get(after,tokens,S);
    assert.equal(arrival.clock,minutes);
    assert.equal(arrival.places.find(p=>p.id===arrival.current).nodeId,to.id);
    assert.deepEqual(scene.due(arrival).map(e=>e.note),['钟声停止']);
    assert.deepEqual(get(after,sibling,M),atlas);
    assert.deepEqual(get(after,sibling,S),world);
    const undone=reload(apply(after,tokens,M,models,{type:'undo',head:1}));
    assert.deepEqual(get(undone,tokens,M),atlas);
    assert.deepEqual(get(undone,tokens,S),world);
});
