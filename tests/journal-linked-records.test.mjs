import assert from 'node:assert/strict';
import test from 'node:test';
import {mount} from './scene-harness.mjs';
import {mountEditor} from '../apps/journal/index.js';
import * as model from '../apps/journal/model.js';
import {emptyGraph,locate,content,encode,decode,apply} from '../services/progress/model.js';

const links = [
    {kind:'person',id:'p1',label:'温岚'},
    {kind:'person',id:'p2',label:'温岚'},
    {kind:'place',id:'p1',label:'港口'},
    {kind:'item',id:'i3',label:'阿南 · 铜钥匙'},
];
function data() {
    const value=model.empty();
    value.records.push(model.record('a','task','送信'),model.record('b','clue','窗户'));
    return value;
}
function linked() {
    const value=data();
    value.records[0].links=structuredClone(links);
    return value;
}
const editor=(value,references,options={})=>mount('journal',mountEditor,value,{
    saved:structuredClone(value),references,...options,
});

test('档案关联 · 同名和不同类型同编号独立，拒绝重复、越界、未知类型或额外字段',()=>{
    const value=linked();
    assert.equal(model.validate(value),true);
    assert.deepEqual(model.journalLinks(value,'a'),links);
    assert.deepEqual(model.journalLinks(value,'b'),[]);
    assert.deepEqual(model.journalLinks(value,'missing'),[]);
    const first=links[0];
    for(const bad of [
        null,{},[first,{...first,label:'改名'}],[{...first,id:''}],[{...first,id:'x'.repeat(161)}],
        [{...first,label:'\n'}],[{...first,label:'名'.repeat(321)}],[{...first,label:'A\x00B'}],
        [{...first,kind:'__proto__'}],[{...first,share:true}],[{...first,body:'越权正文'}],
        Array.from({length:33},(_,i)=>({...first,id:String(i)})),
    ]){
        value.records[0].links=bad;
        assert.throws(()=>model.validate(value));
    }
    value.records[0]={...model.record('x','chronicle'),draft:true,links};
    assert.throws(()=>model.validate(value),/先审核/u);
});

test('档案关联 · 旧二代记录无须升级，打包恢复按各候选独立取回标签和标识',()=>{
    const owner='amin.journal',models=new Map([[owner,{...model,schema:1}]]);
    const old=data();
    delete old.records[0].analysis;
    delete old.records[0].tool;
    const recent=linked();
    recent.records[0].links[0].label='某'.repeat(300);
    let graph=emptyGraph('本聊天');
    for(const [value,letter] of [[old,'a'],[recent,'b']]){
        const path=[letter.repeat(64)];
        graph=apply(graph,path,owner,models,{type:'edit',head:locate(graph,path).head,value});
    }
    const {raw,meta}=encode(graph,'本聊天',models);
    const restored=decode('本聊天',meta,raw,models);
    for(const [value,letter] of [[old,'a'],[recent,'b']])
        assert.deepEqual(content(restored,locate(restored,[letter.repeat(64)]).head,owner,model),value);
    assert.match(model.restoreNote(old,recent),/关联变化/u);
    assert.match(model.describe(recent),/铜钥匙/u);
});

test('档案关联 · 不进入正文、写作、分析、任务结算投影和便携摘录，不自动授予权限',()=>{
    const value=linked();
    assert.deepEqual(model.reminders(value),[]);
    Object.assign(value.records[0],{share:true,tool:true,analysis:true});
    const plain=structuredClone(value);
    delete plain.records[0].links;
    for(const project of [model.reminders,model.references,v=>model.references(v,null,'analysis'),model.targets,model.tasks,model.personOverview])
        assert.deepEqual(project(value),project(plain));
    const file=model.exportFile(value);
    assert.equal(file,model.exportFile(plain));
    assert.deepEqual(value.records[0].links,links);
    const pasted=JSON.parse(file);
    pasted.records[0].links=links;
    assert.throws(()=>model.readExcerpt(JSON.stringify(pasted)),/关联/u);
    assert.deepEqual(model.settleTask(value,{id:'a',status:'done',progress:100}).records[0].links,links);
});

test('档案关联 · 多选先核验再整批写入草稿，可搜名称、同名区分、逐项解除，未保存不能定位',async()=>{
    let checked=false;
    const ui=editor(data(),{
        pickLinks:async({current})=>{
            assert.deepEqual(current,[]);
            return {links,verify(){checked=true;}};
        },
        openLink:()=>assert.fail('未保存的关联不能跳转'),
    });
    await ui.click('links-pick');
    assert.ok(checked);
    assert.equal(ui.changes.length,1);
    assert.deepEqual(ui.value,linked());
    assert.match(ui.el('link-0').textContent,/温岚.*p1/u);
    assert.match(ui.el('link-1').textContent,/温岚.*p2/u);
    assert.equal(ui.el('link-open-0'),undefined);
    ui.fill('filter','铜钥匙');
    assert.match(ui.el('result-0').textContent,/送信/u);
    assert.equal(ui.el('result-1'),undefined);
    await ui.click('link-remove-3');
    assert.equal(ui.el('result-0'),undefined);
    assert.equal(links.length,4);
    assert.deepEqual(ui.value.records[0].links,links.slice(0,3));
    for(let i=0;i<3;i++)await ui.click('link-remove-0');
    assert.equal(Object.hasOwn(ui.value.records[0],'links'),false);
    assert.deepEqual(ui.value,data());
});

test('档案关联 · 拒绝取消、来源失效和部分无效的返回，选择器不能改原链接',async()=>{
    for(const result of [null,{links:[],verify(){throw Error('来源已变');}},
        {links:[links[0],links[0]],verify(){}}]){
        const ui=editor(linked(),{pickLinks:async({current})=>{current.shift();return result;}},{confirm:async()=>false});
        await ui.click('links-pick');
        await ui.click('link-remove-0');
        assert.deepEqual(ui.value,linked());
        assert.equal(ui.changes.length,0);
    }
});

test('档案关联 · 换记录、改草稿、切聊天或卸载后，不把过期选择交给草稿',async()=>{
    for(const action of ['record','edit','chat','dispose']){
        const gate=Promise.withResolvers();
        let signal,verified=false;
        const ui=editor(data(),{pickLinks:options=>{signal=options.signal;return gate.promise;}});
        const job=ui.click('links-pick');
        if(action==='record')await ui.click('result-1');
        if(action==='edit')ui.fill('body','保留手写');
        if(action==='chat')ui.controller.abort();
        if(action==='dispose')ui.dispose();
        assert.ok(signal.aborted);
        gate.resolve({links,verify(){verified=true;}});
        await job;
        assert.equal(verified,false);
        assert.deepEqual(model.journalLinks(ui.value),[]);
        assert.equal(ui.value.records[0].body,action==='edit'?'保留手写':'');
    }
});

test('档案关联 · 按已保存档案编号及精确链接打开，来源失效仍保留快照，历史只读且不触发取材',async()=>{
    const calls=[];
    const refs={
        pickLinks:()=>assert.fail(),
        openLink:async(link,{recordId})=>{calls.push({recordId,link});throw Error('来源已停用或删除');},
    };
    const ui=editor(linked(),refs);
    await ui.click('link-open-1');
    assert.deepEqual(calls,[{recordId:'a',link:links[1]}]);
    assert.match(ui.notices.at(-1).s,/停用/u);
    assert.equal(ui.changes.length,0);
    assert.deepEqual(ui.value,linked());
    const history=editor(linked(),refs,{readOnly:true});
    assert.match(history.el('link-3').textContent,/铜钥匙/u);
    for(const key of ['links-pick','link-open-0','link-remove-0'])assert.equal(history.el(key),undefined);
    const noSources=editor(linked(),undefined);
    assert.ok(noSources.el('link-remove-0'));
    assert.equal(noSources.el('link-open-0'),undefined);
});

test('档案筛选 · 状态、知情人和关联名称联合检索，只读时不产生草稿',async()=>{
    const value=linked();
    value.records.push({...model.record('c','task','完成任务'),status:'done'},
        {...model.record('d','memory','甲的记忆'),person:'甲'},
        {...model.record('e','memory','乙的记忆'),person:'乙'},
        {...model.record('f','hook','已回收伏笔'),resolved:true},
        {...model.record('g','hook','待回收伏笔'),at:1},
        {...model.record('h','chronicle','草稿编年史'),draft:true},
        model.record('i','chronicle','正式编年史'));
    const ui=editor(value,undefined,{readOnly:true,floor:2});
    ui.fill('filter-by','open');
    ui.fill('filter','铜钥匙');
    assert.match(ui.el('result-0').textContent,/送信/u);
    ui.fill('filter','');
    ui.fill('filter-by','done');
    assert.match(ui.el('result-0').textContent,/完成任务/u);
    for(const [tab,key,title] of [['memory','by:乙','乙的记忆'],['hook','due','待回收伏笔'],['chronicle','draft','草稿编年史']]){
        await ui.click('tab-'+tab);
        ui.fill('filter-by',key);
        assert.ok(ui.el('result-0').textContent.includes(title));
        assert.equal(ui.el('result-1'),undefined);
        await ui.click('result-0');
        assert.equal(ui.el('filter-by').value,key);
        assert.equal(ui.el('title').value,title);
    }
    assert.equal(ui.changes.length,0);
});
