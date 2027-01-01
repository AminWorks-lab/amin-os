import assert from 'node:assert/strict';
import test from 'node:test';
import * as info from '../apps/information/model.js';
import * as org from '../apps/organizations/model.js';
import * as scene from '../apps/scene/model.js';
import {mountEditor} from '../apps/information/index.js';
import {setup} from './information-harness.mjs';
import {openSession} from '../core/session.js';
import {createDirectory} from '../core/directory.js';
import {emptyRecord} from '../core/storage.js';
import {catalog,contracts} from '../catalog.js';
import {selection} from '../host/selection.js';
import {emptyGraph,apply,encode} from '../services/progress/model.js';

const I='amin.information', O='amin.organizations', S='amin.scene';
const left={owner:O,ref:'port'}, right={owner:S,ref:'place:port'};
const link={id:'test',left,right,note:'运送物资'};
const saved={panels:[],links:[link]};
test('关联目录 · 旧格式、重复、自指、私带原文、摘要与生成不丢关联',()=>{
    assert.ok(info.validate({panels:[]}));
    for(const links of [null,[{...link,right:left}],[link,{...link,id:'second',left:right,right:left}],
        [{...link,left:{...left,text:'原文'}}],[{...link,right:{...right,ref:''}}]]) {
        assert.throws(()=>info.validate({panels:[],links}));
    }
    assert.equal(info.references(saved).length,0);
    assert.match(info.describe(saved),/运送物资/);
    assert.equal(info.mapText(saved,t=>t.length).links[0].note,4);
    const next=info.applyGeneration(saved,info.generationSpec().example,{id:'another'});
    assert.deepEqual(next.links,saved.links);
    assert.notEqual(next.links,saved.links);
});

async function fixture({renamed=false,removed=false,deny=false}={}) {
    const opened=[], life=new AbortController(), key='fictional', chat=[{mes:'合成测试'}];
    const scope={key,label:'测试',context:()=>({chat}),assertActive(){life.signal.throwIfAborted();}};
    const {tokens}=selection(scope);
    const models=new Map([[I,info],[O,org],[S,scene]].map(([id,m])=>[id,{...m,schema:1}]));
    const location=scene.empty();
    location.places=[scene.place(removed?'replacement':'port','同名')];
    const group={...org.blank('port'),name:renamed?'新名字':'同名',situation:'仅本次可见'};
    let graph=emptyGraph(key);
    const entries=[[O,{entries:[group]}],[S,location],[I,saved]];
    for(const [head,[id,value]] of entries.entries()) graph=apply(graph,tokens,id,models,{head:head-1,type:'edit',value});
    const {raw,meta}=encode(graph,key,models);
    const state={...emptyRecord(key),revision:1,token:'local',progress:meta};
    for(const [id] of entries) state.apps[id]={instance:'instance-'+id,enabled:true};
    const storage={load:async()=>structuredClone(state),rawProgress:async()=>raw};
    let editor;
    const directory=createDirectory(catalog.map(pkg=>pkg.manifest.id!==I?pkg:{...pkg,
        load:async()=>({mountEditor(node,opts){editor=opts;return mountEditor(node,opts);}})}),contracts);
    const session=await openSession({scope,directory,contracts,storage,signal:life.signal,drafts:new Map(),
        confirm:async dialog=>deny?false:dialog.choices?[0,1]:true,
        changed(){},report(){},committed(){},openApp:id=>opened.push(id)});
    const ui=setup('information',()=>{},null);
    await session.mount(I,ui.root);
    assert.ok(editor,ui.text());
    return {ui,editor,opened,stop:()=>life.abort()};
}
test('关联目录 · 真实会话按应用和对象 ID 识别改名与同名替代品，拒绝越界打开',async t=>{
    const {ui,editor,opened,stop}=await fixture({renamed:true,removed:true}); t.after(stop);
    await assert.rejects(editor.references.resolve([{owner:S,ref:'place:replacement'}]),{code:'DENIED'});
    await ui.click('check-test');
    assert.match(ui.text(),/新名字/);
    assert.match(ui.text(),/缺失或不可用/);
    assert.equal(ui.get('open-test-right'),undefined);
    await ui.click('open-test-left');
    assert.deepEqual(opened,[O]);
    await ui.click('unlink-test');
    assert.deepEqual(editor.value.links,[]);
    assert.deepEqual(editor.saved,saved);
});
test('关联目录 · 真实会话勾选同名来源只保存身份与说明，未存时禁止检查',async t=>{
    const {ui,editor,stop}=await fixture(); t.after(stop);
    await ui.click('unlink-test');
    ui.set('link-note','运输');
    await ui.click('link-add');
    const [row]=editor.value.links;
    assert.ok(row,ui.text());
    assert.deepEqual([row.left,row.right].sort((a,b)=>a.owner.localeCompare(b.owner)),[left,right]);
    assert.equal(row.note,'运输');
    assert.doesNotMatch(JSON.stringify(row),/同名|仅本次可见/);
    assert.equal(ui.get('check-'+row.id),undefined);
});
test('关联目录 · 取消检查不返回摘录，不自动调用模型',async t=>{
    const {ui,stop}=await fixture({deny:true});t.after(stop);
    await ui.click('check-test');
    assert.doesNotMatch(ui.text(),/仅本次可见/);
    assert.equal(ui.get('open-test-left'),undefined);
});
test('关联目录 · 确认时资料变化不建联，历史只读不发起来源请求',async()=>{
    let stale=false,calls=0;
    const references={pick:async()=>{calls++;return {
        items:[{...left,title:'甲'},{...right,title:'乙'}],
        verify:async()=>{if(stale)throw Error('来源已变化');},assertActive(){}
    };}};
    const value=info.empty();
    const ui=setup('information',mountEditor,value,{references,confirm:async()=>{stale=true;return true;}});
    await ui.click('link-add');
    assert.deepEqual(ui.errors,['来源已变化']);
    assert.deepEqual(value,info.empty());
    const past=setup('information',mountEditor,saved,{saved,references,readOnly:true});
    assert.match(past.text(),/运送物资/);
    for(const key of ['link-add','unlink-test','check-test','link-note-test'])assert.equal(past.get(key),undefined);
    assert.equal(calls,1);
});
