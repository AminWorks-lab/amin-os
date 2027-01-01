import assert from 'node:assert/strict';
import test from 'node:test';
import { selection } from '../host/selection.js';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { createProgress } from '../services/progress/index.js';
import { createFloorRecords } from '../services/progress/floor-records.js';
import { apply, decode, emptyGraph, encode, locate } from '../services/progress/model.js';
import * as status from '../apps/status/model.js';

const owner='amin.status', other='demo.other';
const model={...status,schema:1};
const models=new Map([[owner,model],[other,model]]);
const state=n=>({groups:[{id:'g',title:'资金',fields:[{id:'n',type:'number',name:'余额',value:String(n)}]}]});

function fixture() {
    const row={mes:'买票',swipes:['买票','离开'],swipe_id:0};
    const chat=[{is_system:true,mes:'系统提示'},{mes:'开始'},{mes:'带着钱出门',is_user:true},
        row,{is_system:true,mes:'提示'}, {mes:'下一站'}, {mes:'未修改的一楼'}];
    const scope={key:'test-a',context:()=>({chat}),assertActive(){}};
    const controller=new AbortController();
    const snapshot={graph:emptyGraph(scope.key)};
    const disk={key:scope.key,apps:{[owner]:{enabled:true}}};
    const f={row,chat,scope,disk,snapshot,controller,loads:0};
    const storage={async load(key,signal){
        assert.equal(key,scope.key);
        assert.equal(signal,controller.signal);
        f.loads++;
        await f.wait;
        return structuredClone(disk);
    }};
    f.records=createFloorRecords({owner,scope,signal:controller.signal,model,snapshot,storage,
        check(){scope.assertActive();}});
    f.select=i=>{row.swipe_id=i;row.mes=row.swipes[i];};
    f.write=(index,n,id=owner)=>{
        const {tokens}=selection(scope,{index,assertActive(){}});
        const {head}=locate(snapshot.graph,tokens);
        const graph=apply(snapshot.graph,tokens,id,models,n==='undo'?{type:'undo',head}:{type:'edit',head,value:state(n)});
        const {meta,raw}=encode(graph,scope.key,models);
        Object.assign(snapshot,{graph:decode(scope.key,meta,raw,models),meta});
        disk.progress=structuredClone(meta);
    };
    return f;
}

test('逐楼状态 · 多次保存只取本楼最终状态，跳过系统行，未写入的楼沿用所选路径',async()=>{
    const f=fixture();
    f.write(2,100);
    f.write(3,70);
    f.write(3,60);
    f.write(5,59);
    f.write(5,777,other);
    f.select(1);
    f.write(3,120);
    f.write(5,118);
    f.select(0);
    const before=structuredClone(f.snapshot);
    const rows=f.records.list();
    assert.deepEqual(rows.map(item=>item.index),[1,2,3,5,6]);
    assert.equal(rows[2].label,'第 4 楼 · 候选 1/2');
    assert.equal(f.loads,0);
    assert.ok(rows.every(item=>Object.keys(item).sort().join(',')==='index,key,label'));
    assert.doesNotMatch(JSON.stringify(rows),/买票|离开|下一站|test-a|777/);
    const values=await Promise.all(rows.map(({key})=>f.records.read(key)));
    assert.deepEqual(values.map(item=>item.value),[null,state(100),state(60),state(59),state(59)]);
    values[2].value.groups[0].fields[0].value='0';
    assert.deepEqual((await f.records.read(rows[2].key)).value,state(60));
    assert.deepEqual(f.snapshot,before);
    f.select(1);
    assert.throws(values[2].verify,{code:'EXPIRED'});
    await assert.rejects(f.records.read(rows[2].key),{code:'EXPIRED'});
    const second=f.records.list();
    assert.equal(second[2].label,'第 4 楼 · 候选 2/2');
    assert.deepEqual((await f.records.read(second.at(-1).key)).value,state(118));
    await assert.rejects(f.records.read(rows[2].key),{code:'EXPIRED'});
});

test('逐楼状态 · 重写父楼后相同正文不串入旧路径，撤销依当前头版本取值',async()=>{
    const f=fixture();
    f.write(2,100);
    f.write(3,70);
    f.write(5,59);
    const old=f.records.list();
    f.write(2,200);
    await assert.rejects(f.records.read(old.at(-1).key),{code:'CONFLICT'});
    const readLast=async()=> (await f.records.read(f.records.list().at(-1).key)).value;
    assert.deepEqual(await readLast(),state(200));
    f.write(3,165);
    assert.deepEqual(await readLast(),state(165));
    f.write(3,'undo');
    assert.deepEqual(await readLast(),state(200));
    f.chat.splice(3);
    assert.deepEqual(await readLast(),state(200));
});

test('逐楼状态 · 旧编号、别的聊天和已停用应用不能交付，磁盘更新须重新核对',async()=>{
    const f=fixture();
    f.write(2,100);
    const rows=f.records.list();
    const read=()=>f.records.read(rows[1].key);
    await assert.rejects(f.records.read(2),{code:'EXPIRED'});
    await assert.rejects(fixture().records.read(rows[1].key),{code:'EXPIRED'});
    f.disk.key='test-b';
    await assert.rejects(read(),{code:'UNAVAILABLE'});
    f.disk.key=f.scope.key;
    f.disk.apps[owner].enabled=false;
    await assert.rejects(read(),{code:'UNAVAILABLE'});
    f.disk.apps[owner].enabled=true;
    f.disk.progress.digest='changed';
    await assert.rejects(read(),{code:'CONFLICT'});
    f.scope.key='test-b';
    assert.throws(f.records.list,{code:'EXPIRED'});
});

test('逐楼状态 · 读取中切候选、重列、关闭、编辑原文或切聊天会拒绝迟到结果',async()=>{
    for (const change of [f=>f.select(1),f=>f.records.list(),f=>f.controller.abort(),
        f=>{f.chat[1].mes='新正文';},f=>{f.scope.key='test-b';}]) {
        const f=fixture(), gate=Promise.withResolvers();
        f.write(2,100);
        f.wait=gate.promise;
        const reading=f.records.read(f.records.list()[1].key);
        change(f);
        gate.resolve();
        await assert.rejects(reading,{code:'EXPIRED'});
    }
});

test('逐楼状态 · 空聊天无记录，候选未加载或同文歧义时不猜测、不写入',()=>{
    const f=fixture(), original=structuredClone(f.snapshot);
    f.row.tt_swipe_cold=true;
    assert.throws(f.records.list,{code:'COLD'});
    delete f.row.tt_swipe_cold;
    f.row.swipes[1]=f.row.swipes[0];
    assert.throws(f.records.list,{code:'AMBIGUOUS'});
    f.chat.splice(0);
    assert.deepEqual(f.records.list(),[]);
    assert.deepEqual(f.snapshot,original);
    assert.equal(f.loads,0);
});

test('逐楼状态 · 完整路径临时监听无事件切候选，折叠、重复核对和关闭均释放',async()=>{
    const f=fixture(), probes=new Set();
    f.scope.observeSelection=verify=>{
        probes.add(verify);
        return ()=>probes.delete(verify);
    };
    const old=f.records.list();
    assert.equal(probes.size,1);
    f.select(1);
    assert.throws([...probes][0],{code:'EXPIRED'});
    f.records.list();
    assert.equal(probes.size,1);
    [...probes][0]();
    f.records.clear();
    assert.equal(probes.size,0);
    await assert.rejects(f.records.read(old[0].key),{code:'EXPIRED'});
    f.records.list();
    f.controller.abort();
    assert.equal(probes.size,0);
});

test('真实进度服务 · 旧楼能逐楼查看最新已存状态，编辑来源、当前草稿和其他应用不改变',async()=>{
    const f=fixture();
    f.write(2,100);
    f.write(3,70);
    const {raw,meta}=encode(f.snapshot.graph,f.scope.key,models);
    const {signal}=f.controller, scratch={};
    const ctx={signal,scratch,assertActive(){}};
    const forbidden=()=>assert.fail('不应写入、确认或授权');
    const service=createProgress({
        scope:f.scope,directory:createDirectory(catalog,contracts),drafts:new Map(),signal,
        current:()=>meta,storage:{rawProgress:()=>raw,load:()=>f.disk},commit:forbidden,confirm:forbidden,
    });
    const current=await service.open(owner,ctx);
    current.keep({ref:current.read().ref,value:state(66)});
    const draft=structuredClone(scratch);
    const old=await service.open(owner,ctx,{floor:{index:2,assertActive(){}}});
    const records=old.floorRecords;
    const rows=records.list();
    assert.deepEqual((await records.read(rows.at(-1).key)).value,state(70));
    assert.equal(old.read().readOnly,true);
    assert.deepEqual(old.read().saved,state(100));
    assert.deepEqual(current.read().draft,state(66));
    assert.deepEqual(scratch,draft);
    const copies=await service.open('amin.copies',{...ctx,scratch:{}});
    assert.equal(copies.floorRecords,undefined);
});
