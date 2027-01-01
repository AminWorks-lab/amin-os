import test from 'node:test';
import assert from 'node:assert/strict';
import * as map from '../apps/map/model.js';
import { fieldsOf, evaluate, requestFor, selectedActions } from '../apps/linkage/analysis.js';
import { transaction } from '../services/progress/batch.js';
import { emptyGraph, applyBatch, content, locate, receipts, encode, decode, comparison } from '../services/progress/model.js';

const owner = 'amin.map', source = 'amin.linkage';
const model = { ...map, schema:1 };
const models = new Map([[owner,model]]);
function atlas() {
    const value = map.empty(), parent = map.sheet('town','小镇');
    parent.nodes.push(map.point('a','车站',0,0), map.point('b','河边',2,0),
        map.point('c','村口',3,0), { ...map.point('h','未发现的地标',4,0),found:false });
    parent.edges.push(map.road('ab','a','b'), map.road('bc','b','c'),
        { ...map.road('ah','a','h'),name:'隐蔽的隧道' });
    const child = { ...map.sheet('sub','秘密水道'), parent:'town', gate:'h' };
    child.nodes.push(map.point('d','隐蔽的渡口',0,0));
    value.maps.push(parent,child);
    value.current = 'a';
    map.validate(value);
    return value;
}
const update = (value, operations, mode = 'changes', extra = {}) => map.applyTarget(value,
    { id:'map:town:' + mode, before:'', after:JSON.stringify(operations), batch:'a'.repeat(64), ...extra });
const add = [
    { op:'add_node', id:'@1', name:'码头', description:'小船通行' },
    { op:'add_edge', from:'b', to:'@1', type:'水路', oneWay:true, km:1.5 },
    { op:'update_edge', id:'ab', blocked:true },
    { op:'update_node', id:'b', name:'河岸' },
];
test('可见地图的选择、磁贴与人工核对只发布已发现条目，原位置提醒保持单条', () => {
    const value = atlas(), rows = map.searchEntries(value);
    assert.deepEqual(rows.map(r => r.id), ['current','place:a','place:b','place:c','road:ab','road:bc']);
    assert.match(map.tiles(value).find(r => r.id === 'map:overview').text,/3 个地点 · 2 条道路/);
    assert.doesNotMatch(JSON.stringify([rows,map.tiles(value),map.targets(value),map.describe(value)]),
        /未发现的地标|隐蔽|秘密水道|map:sub/);
    assert.equal(map.references(value).length,1);
    assert.equal(map.reminders({ ...value,remind:true }).length,1);
    value.maps[0].nodes.at(-1).found = true;
    assert.equal(map.searchEntries(value).find(row => row.id === 'place:d').title,'小镇 / 未发现的地标 / 秘密水道 / 隐蔽的渡口');
    value.locked = true;
    assert.deepEqual(map.targets(value),[]);
    assert.throws(() => update(value, add));
});
test('新增点路采用确定性内部标识，别名只在本次有效，错误不改原图', () => {
    const value = atlas(), next = update(value, add), sheet = next.maps[0];
    assert.deepEqual(next,update(value,add));
    assert.equal(next.current,'a');
    assert.equal(sheet.nodes[1].name,'河岸');
    assert.equal(sheet.edges[0].blocked,true);
    assert.equal(sheet.edges.at(-1).to,sheet.nodes.at(-1).id);
    assert.notEqual(sheet.edges.at(-1).to,'@1');
    assert.match(map.restoreNote(value,next),/新增可见地点.*码头/);
    assert.match(map.describe(next),/水路.*1.5 km/);
    assert.throws(() => update(value,add,'changes',{batch:''}));
    for (const op of [
        {op:'update_node',id:'h',name:'试探'}, {op:'update_edge',id:'ah',name:'试探'},
        {op:'add_edge',from:'a',to:'h'}, {op:'add_edge',from:'a',to:'@2'},
        {op:'move',id:'b'}, {op:'update_node',id:'b',x:3}, {op:'add_node',id:'injected',name:'站'},
        {op:'remove_edge',id:'bc'}, {op:'update_edge',id:'bc',oneWay:1}, {op:'update_edge',id:'bc',km:0},
        {op:'update_edge',id:'bc',from:'a'}, {op:'add_edge',from:'b',to:'a'},
        {op:'update_node',id:'b',name:'重改'}, {op:'add_node',id:'@2',name:'码头'},
    ]) assert.throws(() => update(value,[...add,op]));
    assert.throws(() => update(value,add,'changes',{id:'map:sub:changes'}));
    assert.deepEqual(value,atlas());
});
test('删除单独授权，不级联、不能动当前点、固定点、入口或隐藏关联', () => {
    const value=atlas(), cut={op:'remove_edge',id:'bc'}, remove={op:'remove_node',id:'c'};
    assert.throws(() => update(value,[remove],'remove'));
    assert.throws(() => update(value,[{op:'remove_edge',id:'ah'}],'remove'));
    assert.throws(() => update(value,[cut,cut],'remove'));
    const next=update(value,[cut,remove],'remove');
    assert.ok(!next.maps[0].nodes.find(p=>p.id==='c'));
    assert.match(map.restoreNote(value,next),/移出可见道路/);
    assert.doesNotMatch(map.restoreNote(value,next),/隐蔽|秘密水道/);
    for (const modify of [
        v=>{v.current='c';}, v=>{v.maps[0].nodes[2].pinned=true;}, v=>{v.maps[1].gate='c';},
        v=>{v.maps[0].edges.push(map.road('ch','c','h'));},
    ]) {
        const input=atlas();
        modify(input);
        assert.throws(() => update(input,[cut,remove],'remove'));
    }
});
test('剧情分析、审核、回执持久化与候选隔离，不能自动写入或重复移动',async()=>{
    const key='test-chat',tokens=['a'.repeat(64)],reply='车站通往河岸的路封闭了，河岸新增了一条通往码头的水路。';
    const start=atlas();
    let graph=applyBatch(emptyGraph(key),[],models,{head:-1,label:'初始',values:{[owner]:start}});
    let approved=false, shown;
    function open(extra={}) {
        const head=locate(graph,tokens).head;
        const frame={key:'current-reply',head,receipts:receipts(graph,head),check(){},verify(){},
            entries:new Map([[owner,{model,value:content(graph,head,owner,model)}]]),
            cite(at,quote){assert.equal(reply.slice(at,at+quote.length),quote);},
            submit(task){
                assert.equal(task.auto,false);
                const after=applyBatch(graph,tokens,models,{head,...task});
                shown=comparison(graph,head,after,after.changes.length-1,models,()=> '地图');
                if(!approved)return false;
                const {meta,raw}=encode(after,key,models);
                graph=decode(key,meta,raw,models);
                return true;
            }};
        return transaction({source,frame,list:[{id:owner,name:'地图'}],prefs:()=>null,assertActive(){},...extra});
    }
    const tx=open(), chosen=fieldsOf(tx).filter(f=>f.id==='map:town:changes').map(f=>({...f,mode:'review'}));
    assert.match(requestFor({reply},chosen),/add_node/);
    const proposal=JSON.stringify({events:[{quote:reply,reason:'封路与新地点',changes:[{field:'F1',after:JSON.stringify(add)}]}]});
    const {commands}=selectedActions(evaluate(proposal,{reply},chosen,tx));
    await assert.rejects(open({background:true,mayAuto:()=>true}).applyAutomatic(commands),{code:'DENIED'});
    assert.equal(await tx.commit(commands,'地图变化'),false);
    assert.match(shown.preview,/码头/);
    assert.doesNotMatch(JSON.stringify(shown),/秘密水道|隐蔽/);
    assert.equal(graph.changes.length,1);
    approved=true;
    assert.equal(await tx.commit(commands,'地图变化'),true);
    assert.ok(open().applied(owner,'map:town:changes'));
    const move={owner,method:'applyTarget',arg:{id:'current',before:'小镇 / 车站',after:'小镇 / 河岸'}};
    const travel=open();
    assert.throws(()=>travel.validate([move,move]));
    await travel.commit([move],'标记位置');
    assert.equal(content(graph,locate(graph,tokens).head,owner,model).current,'b');
    assert.equal(content(graph,locate(graph,['b'.repeat(64)]).head,owner,model).current,'a');
    const back={...move,arg:{id:'current',before:'小镇 / 河岸',after:'小镇 / 车站'}};
    assert.throws(()=>open().validate([back]),{code:'REPLAY'});
});
