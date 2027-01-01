import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { emptyRecord } from '../core/storage.js';
import { openSession } from '../core/session.js';
import { floorLayout, floorLabels } from '../host/floors.js';
import { readDesktop, arrangeApps, findApps, groupResults, reorder, searchTask, tileLimit } from '../ui/home.js';
import { liveSelection, visibleTiles, liveLimit } from '../ui/home.js';
import { selection } from '../host/selection.js';
import { emptyGraph, apply, encode } from '../services/progress/model.js';
import * as statusModel from '../apps/status/model.js';

const directory = createDirectory(catalog, contracts);
const fixture = () => directory.list().map(app => ({
    ...app, enabled: true, installed: true, compatible: true, floorVisible: true,
}));
const scene = 'amin.scene', writing = 'amin.writing', status = 'amin.status', map = 'amin.map';
test('桌面从目录构建，启用、兼容、入口、分类、常用互不混淆', () => {
    const apps = fixture();
    assert.ok(apps.length >= 18);
    const prefs = readDesktop({pins:[scene, 'unknown.app', writing, scene], order:[scene,map,map],
        tiles:[{id:scene}, {id:scene,label:'时钟'}, {id:'missing.app'}]},apps);
    const arranged = arrangeApps(apps,prefs);
    assert.deepEqual(arranged.apps.slice(0, 2).map(x=>x.id),[scene,map]);
    assert.deepEqual(arranged.favorites.map(x=>x.id),[scene,writing]);
    assert.equal(arranged.tiles.length, 2);
    apps.find(x=>x.id===scene).enabled=false;
    apps.find(x=>x.id===map).compatible=false;
    const remaining=arrangeApps(apps,prefs);
    assert.equal(remaining.apps.length,apps.length-2);
    assert.deepEqual(remaining.favorites.map(x=>x.id),[writing]);
    assert.equal(remaining.tiles.length,0);
    assert.deepEqual(findApps(apps,{filter:'disabled'}).map(x=>x.id),[scene]);
    assert.equal(findApps(apps,{filter:'new'}).length,0);
    assert.equal(findApps(apps,{query:'ＡＭＩＮ．ＳＴＡＴＵＳ'})[0].id,status);
    assert.equal(findApps(apps,{query:'地图',group:'世界'})[0].id,map);
    assert.equal(findApps(apps,{query:'拟写 回复'})[0].id,writing);
    assert.equal(findApps(apps,{query:'ＲＥＡＤＩＮＧ',group:'世界'}).length,0);
});

test('外观偏好兼容新增应用并拒绝无效颜色、缩放、任意类名与重复项目', () => {
    const apps=fixture();
    const prefs=readDesktop({theme:'injected',zoom:1,wide:'true',backdrop:'url()',
        order:[writing,writing,'unknown.app'],pins:null,tiles:Array.from({length:100},()=>({
            id:status,label:'x'.repeat(100),color:'__proto__',size:'url',
        })),overrides:{[scene]:{theme:'dark',zoom:120},[status]:{zoom:45,theme:'constructor'}}},apps);
    assert.equal(prefs.theme,'auto');
    assert.equal(prefs.zoom,100);
    assert.equal(prefs.backdrop,'none');
    assert.equal(prefs.wide,false);
    assert.equal(prefs.order.length,apps.length);
    assert.equal(prefs.tiles.length,tileLimit);
    assert.equal(prefs.tiles[0].label.length,32);
    assert.equal(prefs.tiles[0].color,'');
    assert.equal(prefs.tiles[0].size,'normal');
    assert.deepEqual(prefs.overrides,{[scene]:{theme:'dark',zoom:120}});
    assert.deepEqual(readDesktop(structuredClone(prefs),apps),prefs);
});

test('空平台默认展示选装，只有明确布尔选择才延后推荐或隐藏楼层存档', () => {
    for (const value of [{}, {deferSetup:'true',floorSaves:0}, {deferSetup:1,floorSaves:'false'}]) {
        const prefs = readDesktop(value,fixture());
        assert.equal(prefs.deferSetup,false);
        assert.equal(prefs.floorSaves,true);
    }
    const custom = readDesktop({deferSetup:true,floorSaves:false},fixture());
    assert.equal(custom.deferSetup,true);
    assert.equal(custom.floorSaves,false);
    assert.deepEqual(readDesktop(custom,fixture()),custom);
});

test('移动首尾不改变隐藏应用的位置，错误目标不改顺序', () => {
    const order=[scene,map,writing,status], visible=[scene,writing,status];
    const first=reorder(order,visible,status,scene);
    assert.deepEqual(first,[status,map,scene,writing]);
    assert.deepEqual(reorder(first,visible,status,writing),order);
    assert.equal(reorder(order,visible,scene,map),order);
    assert.equal(reorder(order,visible,scene,scene),order);
});

test('资料磁贴只存应用和条目标识，去重限量，拒绝不兼容、越界或未选中的返回值', () => {
    const apps = fixture();
    const entry = { id: status, key: 'balance', title: '余额', text: '70' };
    const other = { id: map, key: 'current', title: '地点', text: '港口' };
    const draft = readDesktop({live:[entry, entry, {id:writing,key:'draft'}, other, {id:status,key:''}]}, apps);
    assert.deepEqual(draft.live, [{id:status,key:'balance'}, {id:map,key:'current'}]);
    const rows = [other, {id:status,key:'private',title:'未选中',text:'隐藏'}, entry];
    assert.deepEqual(visibleTiles(draft.live, rows, apps).map(item=>item.text), ['70','港口']);
    apps.find(item=>item.id===map).enabled=false;
    apps.find(item=>item.id===status).compatible=false;
    assert.deepEqual(visibleTiles(draft.live, rows, apps), []);
    assert.equal(liveSelection(Array.from({length:9},(_,i)=>({id:map,key:'key-'+i})),apps).length,liveLimit);
});

test('读资料磁贴前需要显式选择，停用后重新启用也不自动恢复授权', async () => {
    const key='desktop-live', life=new AbortController();
    const context={chat:[{mes:'示例'}]};
    const scope={key,label:key,assertActive(){},context:()=>context};
    const models=new Map([[status,{...statusModel,schema:1}]]);
    const fields=[{id:'money',type:'number',name:'余额',value:'70'},
        {id:'other',type:'text',name:'备注',value:'不可越权显示'}];
    const graph=apply(emptyGraph(key),selection(scope).tokens,status,models,{
        type:'edit',head:-1,value:{groups:[{id:'trip',title:'旅行',fields}]},
    });
    const {meta,raw}=encode(graph,key,models);
    let record={...emptyRecord(key),revision:1,token:'first',progress:meta}, reads=0;
    record.apps[status]={instance:'one',enabled:true};
    const storage={
        load:()=>structuredClone(record), rawProgress(){reads++;return raw;},
        commit(before,next,verify){verify();record=structuredClone(next);},
    };
    const session=await openSession({scope,storage,directory,contracts,signal:life.signal,drafts:new Map(),
        confirm:()=>assert.fail('桌面层负责确认选择'), bindServices:()=>assert.fail('不启动应用'),changed(){},report(){}});
    const request={tiles:[{id:status,key:'money'},{id:status,key:'other'}]};
    assert.deepEqual(await session.tileData(request),[]);
    assert.equal(reads,0);
    const choices=await session.tileData({pick:status});
    assert.equal(choices.length,2);
    await session.setAppearance({live:liveSelection([choices[0]],fixture())});
    assert.deepEqual(await session.tileData(request),[choices[0]]);
    assert.deepEqual(record.appearance.live,[{id:status,key:'money'}]);
    await session.manage(status,'disable');
    await session.manage(status,'enable');
    assert.deepEqual(record.appearance.live,[]);
    assert.deepEqual(await session.tileData(request),[]);
    life.abort();
    await assert.rejects(session.tileData({pick:status}),{code:'EXPIRED'});
});

test('搜索只展示已启用且兼容的应用结果，同名候选不覆盖，不接受未知提供方', () => {
    const apps=fixture();
    apps.find(app=>app.id===scene).enabled=false;
    apps.find(app=>app.id===writing).compatible=false;
    const result=groupResults([status,scene,writing,'other.package',status].map((id,i)=>({id,title:'A',text:String(i)})),apps);
    assert.equal(result.length,1);
    assert.equal(result[0].app.id,status);
    assert.deepEqual(result[0].rows.map(row=>row.text),['0','4']);
});

test('搜索词变化、切聊天或停用后，即使旧检索未响应取消也不能显示结果或旧错误', async () => {
    const task=searchTask(), pending=Promise.withResolvers(), later=Promise.withResolvers();
    const log=[], push=result=>log.push(result);
    let signal;
    const first=task.run('旧词',(_,s)=>{signal=s;return pending.promise;},push,push);
    await task.run('新词',async()=>['new'],push,push);
    assert.ok(signal.aborted);
    pending.resolve(['old']);
    await first;
    const last=task.run('其他',()=>later.promise,push,push);
    task.cancel();
    later.reject(Error('旧请求出错'));
    await last;
    assert.deepEqual(log,[['new']]);
});

test('楼层显示常用优先，不为未安装、停用、非楼层工具或单独隐藏项建入口', () => {
    const apps=fixture(), prefs=readDesktop({pins:[scene,map],order:[map,scene],
        latest:[writing,scene,status,scene,'missing.app'],
        floorCount:3,floorAlign:'end',latestOnly:true},apps);
    apps.find(a=>a.id===status).floorVisible=false;
    apps.find(a=>a.id===writing).enabled=false;
    assert.deepEqual(arrangeApps(apps,prefs).latest.map(item=>item.id),[scene]);
    const result=floorLayout(apps,prefs);
    assert.deepEqual(result.apps.slice(0,2).map(a=>a.id),[map,scene]);
    assert.equal(result.limit,3);
    assert.equal(result.align,'end');
    assert.equal(result.latest,true);
    assert.ok(result.apps.every(app=>app.floor && app.id!==status && app.id!==writing));
    assert.equal(floorLayout(apps,{floorCount:-1}).limit,4);
    assert.equal(floorLayout(apps,{}).latest,false);
    assert.equal(floorLayout([],{}).apps.length,0);
});

test('楼层来源标记不写消息，候选日期和标记优先，缺少信息时使用人读序号', () => {
    const marker='ab'.repeat(16);
    const row={send_date:123,swipe_id:1,swipe_info:[{}, {send_date:456,extra:{aminCandidateV1:marker}}]};
    const before=structuredClone(row);
    assert.deepEqual(floorLabels(1,row),{messageId:'456',candidateId:marker});
    assert.deepEqual(floorLabels(1,{}),{messageId:'2',candidateId:1});
    assert.deepEqual(row,before);
});

test('外观按聊天保存，重开恢复，旧会话不能写入，未装应用不激活，桌面调整不创建剧情', async () => {
    const records=new Map();
    const storage={
        load:key=>structuredClone(records.get(key)??emptyRecord(key)),
        commit(previous,next,verify){verify();records.set(previous.key,structuredClone(next));},
    };
    const controller=new AbortController();
    const open=(key, signal=new AbortController().signal)=>openSession({scope:{key,label:key,assertActive(){}},
        signal,storage,directory,contracts,drafts:new Map(),confirm:()=>assert.fail('不触发应用授权'),
        bindServices:()=>assert.fail('不应加载应用'),changed(){},report(){}});
    const session=await open('A',controller.signal);
    const original=readDesktop({theme:'indigo',pins:[map],order:[scene,writing]},session.snapshot().apps);
    await session.setAppearance(original);
    const copy=session.appearance();
    copy.pins.push(writing);
    assert.deepEqual(session.appearance(),original);
    assert.equal(session.snapshot().apps.some(app=>app.running||app.installed),false);
    assert.equal(records.get('A').progress,undefined);
    assert.deepEqual(records.get('A').data,{});
    controller.abort();
    await assert.rejects(async()=>session.setAppearance({}),{code:'EXPIRED'});
    assert.deepEqual((await open('A')).appearance(),original);
    assert.deepEqual((await open('B')).appearance(),{});
    assert.equal(records.size,1);
});
