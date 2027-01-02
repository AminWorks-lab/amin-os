import test from 'node:test';
import * as model from '../apps/journal/model.js';
import {emptyGraph,locate,content,encode,decode,apply} from '../services/progress/model.js';

test('档案首个长文本占用第 0 槽，切换候选重新解码仍可完整读取',()=>{
    const key='旅途',owner='amin.journal',models=new Map([[owner,{...model,schema:1}]]);
    let graph=emptyGraph(key);
    const branches=['a','b'].map((mark,i)=>{
        const path=[mark.repeat(64)],text=mark.repeat(256+i);
        const value=empty();
        value.records.push({...record('f','fact'),body:text});
        graph=apply(graph,path,owner,models,{type:'edit',value,head:locate(graph,path).head});
        return {value,path};
    });
    assert.equal(graph.values[0].value.records[0].body,0);
    const {raw,meta}=encode(graph,key,models);
    const restored=decode(key,meta,raw,models);
    for(const {path,value} of branches)
        assert.deepEqual(content(restored,locate(restored,path).head,owner,model),value);
});
import assert from 'node:assert/strict';
import {mount} from './scene-harness.mjs';
import {mountEditor} from '../apps/journal/index.js';
import {generationSpec,applyGeneration} from '../apps/journal/model.js';
import {empty,record,validate,summary,describe,reminders,references,targets,applyTarget,mapText,sourceOf,stillCurrent,nextRange,exportFile,importFile,tasks,settleTask} from '../apps/journal/model.js';
const view=(options={})=>mount('journal',mountEditor,empty(),options);
test('伏笔正文提醒按实际楼层生效，未到、缺楼、关闭、回收或撤回均不泄露',async()=>{
    const d=view();
    await d.click('tab-hook');await d.click('add-hook');
    d.fill('title','密信');d.fill('share',true);d.fill('at','13');
    await d.click('preview-reminders');assert.doesNotMatch(d.el('reminders').textContent,/密信/);
    d.fill('at','12');
    await d.click('preview-reminders');assert.match(d.el('reminders').textContent,/密信/);
    for(const floor of [null,undefined,11,'12',Infinity])assert.deepEqual(reminders(d.value,{},900,floor),[]);
    for(const floor of [12,13])assert.equal(reminders(d.value,{},null,floor).length,1);
    assert.deepEqual(reminders(d.value,{},900,11),[]);
    d.fill('at','0');assert.deepEqual(reminders(d.value,{},900,12),[]);
    d.fill('at','12');d.fill('resolved',true);assert.deepEqual(reminders(d.value,{},900,12),[]);
});
test('完整区间自动提示，只打开选段，不调用模型或改动档案，旧楼不提示',async()=>{
    const d=view();
    d.host.generate=()=>assert.fail('无需生成');
    assert.match(d.el('available-range').textContent,/1–10/);
    await d.click('available-range');assert.ok(d.el('generate'));
    assert.equal(d.changes.length,0);
    assert.ok(!view({readOnly:true}).el('available-range'));
});

test('档案生成要求有效来源，模型不可代为确认或发奖，联合编年史保持待审',async()=>{
    const d=view();
    const data=generationSpec().example,source=sourceOf(d.rows.slice(0,3));
    assert.throws(()=>applyGeneration(empty(),data,{id:'x'}),/楼层/);
    assert.throws(()=>applyGeneration(empty(),{...data,draft:false},{id:'x',source}));
    assert.throws(()=>applyGeneration(empty(),{...data,kind:'task',receipt:'test'},{id:'x',source}));
    const newValue=applyGeneration(empty(),data,{id:'x',source});
    assert.equal(newValue.records[0].draft,true);
    assert.deepEqual(reminders(newValue),[]);
    d.host.generate=async()=>JSON.stringify({...data,kind:'task'});
    await d.click('generate');
    assert.equal(d.value.records[0].title,data.title);
    assert.deepEqual(d.value.records[0].source,sourceOf(d.rows.slice(-3)));
    const gate=Promise.withResolvers(), stale=view({confirm:()=>gate.promise});
    stale.host.generate=d.host.generate;
    const job=stale.click('generate');await Promise.resolve();
    stale.rows.at(-1).revision='new';
    gate.resolve(true);await job;
    assert.equal(stale.changes.length,0);
});

test('各类条目严格校验，任务领取与资料写入分离，同次重试和跨任务重复领取均拒绝',()=>{
    const v=empty();
    const t=record('a','task','寻找项链'), clue={...record('b','clue'),taskId:'a',confidence:60};
    v.records.push(t,clue,record('z','task'));assert.equal(validate(v),true);
    assert.throws(()=>validate({...v,unknown:1}));
    assert.throws(()=>validate({...v,records:[clue]}));
    assert.throws(()=>validate({...v,records:[t,t]}));
    assert.throws(()=>validate({...v,records:[{...clue,confidence:101},t]}));
    assert.throws(()=>settleTask(v,{id:'a',claim:true,receipt:'tx'}));
    const done=settleTask(v,{id:'a',status:'done',progress:100,claim:false,receipt:'tx'});
    assert.equal(tasks(done)[0].rewardClaimed,false);
    const paid=settleTask(done,{id:'a',claim:true,receipt:'tx'});
    assert.equal(tasks(paid)[0].rewardClaimed,true);
    assert.throws(()=>settleTask(paid,{id:'a',claim:true,receipt:'tx2'}));
    assert.throws(()=>settleTask(paid,{id:'z',status:'done',claim:true,receipt:'tx'}));
    assert.equal(t.progress,0);assert.match(summary(v),/2 项进行中/);
});
test('记忆、传闻和事实独立，遗忘、解决和草稿均不提醒，资料选择不展开引用',()=>{
    const v=empty(),fact={...record('fact','fact','真实姓名'),body:'秘密'};
    v.records.push(fact,{...record('a','memory'),factId:'fact',person:'甲',knowledge:'rumor',body:'传闻',share:true,tool:true},
        {...record('b','memory'),factId:'fact',person:'乙',knowledge:'forgotten',body:'忘了',share:true},
        {...record('c','chronicle'),draft:true,body:'草稿'}, {...record('d','hook'),resolved:true,share:true});
    validate(v);
    assert.equal(reminders(v).length,1);assert.doesNotMatch(JSON.stringify(reminders(v)),/秘密|真实姓名|乙|草稿/);
    assert.doesNotMatch(JSON.stringify(references(v).find(r=>r.id==='a')),/秘密|真实姓名/);
    assert.match(describe(v),/秘密/);
    const translated=mapText(v,s=>'译'+s);
    assert.equal(translated.records[1].factId,'fact');assert.equal(translated.records[1].person,'译甲');
    v.records[2].knowledge='known';assert.equal(reminders(v).length,2);
});
test('按修订划分整理区间，遇到重生成或候选变化时不拿旧草稿当确认依据',()=>{
    const d=view(),v=d.value;
    const first=nextRange(v,d.rows);
    assert.equal(first.length,10);
    v.ignored.push(sourceOf(first));assert.deepEqual(nextRange(v,d.rows),[]);
    assert.equal(stillCurrent(v.ignored[0],d.rows),true);
    d.rows[2].revision='edited';
    assert.equal(stillCurrent(v.ignored[0],d.rows),false);
    assert.equal(nextRange(v,d.rows).length,10);
    assert.throws(()=>sourceOf([d.rows[1],d.rows[0]]));
});
test('新档摘录限制导入格式、拒绝授权和执行信息，重建关联编号',()=>{
    const v=empty(),task=record('t','task');
    v.records.push(task,{...record('cl','clue'),taskId:task.id,share:true},
        {...record('c','chronicle'),draft:true},{...record('p','prior'),work:'第一卷'});
    const raw=exportFile(v);
    let i=0;
    const next=importFile(v,raw,()=>String(++i));
    assert.equal(next.records.length,7);assert.equal(next.records[5].taskId,next.records[4].id);
    assert.equal(next.records[5].share,false);assert.equal(next.records[6].work,'第一卷');
    assert.throws(()=>importFile(v,'{"format":"old","records":[]}',()=>''),/二代/);
    assert.throws(()=>importFile(v,raw.replace('"share": false','"share": true'),()=>String(++i)),/授权/);
    assert.throws(()=>importFile(v,raw,()=>'t'),/重复/);
});
test('目标拒绝过期值、未授权更新、错误进度和额外操作',()=>{
    const v=empty();v.records.push({...record('a:b','task'),analysis:true});
    const id='a:b:progress', e={id,before:'0',after:'60'};
    assert.equal(targets(v).filter(t=>!t.manualOnly).length,2);
    assert.equal(applyTarget(v,e).records[0].progress,60);
    for(const patch of [{after:'101'},{before:'10'},{id:'a:b:receipt'},{after:'1.2'}])
        assert.throws(()=>applyTarget(v,{...e,...patch}));
    assert.throws(()=>applyTarget(v,e,{locked:['a:b']}));
});
test('旧档不会自动获得工具和分析权限，导入和导出不携带权限',()=>{
    const v=empty(),r=record('p','memory');
    r.person='甲';r.body='列车';r.share=true;
    delete r.tool;delete r.analysis;v.records.push(r);validate(v);
    assert.equal(reminders(v).length,1);assert.deepEqual(references(v),[]);assert.deepEqual(targets(v).filter(t=>!t.manualOnly),[]);
    r.tool=true;
    assert.deepEqual(model.personOverview(v,'unrelated').map(x=>[x.ref,x.subject]),[['p','甲']]);
    assert.deepEqual(references(v,null,'analysis'),[]);
    r.analysis=true;r.tool=false;
    assert.match(model.restoreNote(empty(),v),/正文、分析/);
    assert.match(describe(v),/取材 正文、分析/);
    assert.equal(targets(v).filter(t=>!t.manualOnly).length,1);assert.equal(references(v,null,'analysis').length,1);
    assert.deepEqual(model.personOverview(v),[]);
    r.tool=true;
    const file=JSON.parse(exportFile(v));
    assert.equal(file.records[0].analysis,false);assert.equal(file.records[0].tool,false);
    file.records[0].analysis=true;
    assert.throws(()=>importFile(empty(),JSON.stringify(file),()=> 'new'),/授权/);
    r.knowledge='forgotten';
    assert.deepEqual(model.personOverview(v),[]);assert.deepEqual(targets(v).filter(t=>!t.manualOnly),[]);assert.deepEqual(references(v),[]);
});
test('手动新增线索与任务只接受当前一楼来源，不附带任何权限、奖励或进度',()=>{
    const v=empty(),source=[{floor:2,candidate:1,revision:'x'}];
    assert.deepEqual(targets(v).map(t=>[t.id,t.manualOnly]),[['add-clue',true],['add-task',true]]);
    assert.deepEqual(targets(v,{locked:['add-clue','add-task']}),[]);
    assert.throws(()=>applyTarget(v,{id:'add-clue',before:'',after:'改写'}));
    for(const kind of ['clue','task']){
        const item={id:'p',kind,title:'找到车票',body:'在码头寻找。',source};
        const next=model.appendJournal(v,item),r=next.records[0];
        assert.equal(r.source[0].candidate,'1');assert.equal(r.share||r.tool||r.analysis,false);
        if(kind==='task'){assert.equal(r.progress,0);assert.equal(r.reward,'');}
        assert.throws(()=>model.appendJournal(next,{...item,id:'q'}),/重复/);
        for(const extra of [{share:true},{analysis:true},{progress:100},{source:[]},{kind:'fact'},{body:'  '}])
            assert.throws(()=>model.appendJournal(v,{...item,...extra}));
    }
    assert.deepEqual(v,empty());
});
test('人物概览按原编号定位记忆，不按同名标题或知情人猜测',()=>{
    const value=empty();
    value.records=['first','second'].map(id=>({...record(id,'memory','同名'),tool:true,person:'甲',body:id}));
    const d=mount('journal',mountEditor,value,{focusId:'second'});
    assert.equal(d.el('body').value,'second');
});
test('正文、工具和分析取材各自预览复制，更改后清空旧预览',async()=>{
    const d=view(),copied=[];
    d.root.ownerDocument.defaultView={navigator:{clipboard:{writeText:s=>copied.push(s)}}};
    for(const [title,key] of [['甲','share'],['乙','tool'],['丙','analysis']]){
        await d.click('add-task');d.fill('title',title);d.fill(key,true);
    }
    for(const id of ['reminders','tool','analysis']){
        await d.click('preview-'+id);await d.click('copy-preview');
    }
    assert.deepEqual(copied.map(s=>s.match(/[甲乙丙]/g)),[['甲'],['乙'],['丙']]);
    d.fill('analysis',false);await d.click('copy-preview');
    assert.equal(copied.length,3);assert.equal(d.el('reminders').hidden,true);
});
test('模拟编辑任务、绑定线索、忘记事实、伏笔、手选前作和文件导出',async()=>{
    const d=view();await d.click('add-task');d.fill('title','找猫');d.fill('progress','30');
    await d.click('bind');assert.equal(d.value.records[0].source[0].floor,12);
    await d.click('add-clue');d.fill('taskId','journal1');d.fill('confidence','40');
    await d.click('tab-memory');await d.click('add-fact');d.fill('body','秘密');await d.click('new-memory');
    d.fill('person','友人');d.fill('knowledge','forgotten');d.fill('share',true);assert.equal(reminders(d.value).length,0);
    await d.click('tab-hook');await d.click('add-hook');d.fill('at','12');
    await d.click('tab-prior');assert.ok(d.el('due-0'));
    await d.click('add-prior');d.fill('work','前作');d.fill('body','前作背景');assert.ok(!d.el('bind'));
    await d.click('tab-files');await d.click('export');assert.match(d.el('file-text').value,/前作背景/);
    await d.click('import');assert.equal(d.value.records.length,12);
    validate(d.value);
});
test('编年史待审、过期、忽略和采纳，选段不会重复生成、不会自动开启引用',async()=>{
    const d=view();await d.click('tab-chronicle');await d.click('organize');await d.click('generate');
    assert.equal(d.value.records[0].draft,true);assert.equal(d.value.records[0].source.length,10);
    assert.equal(references(d.value).length,0);
    d.rows[0].revision='new';await d.click('accept');
    assert.equal(d.value.records[0].draft,true);assert.match(d.notices.at(-1).s,/候选/);
    await d.click('ignore');assert.equal(d.value.ignored.length,1);
    await d.click('organize');await d.click('generate');await d.click('accept');
    assert.equal(d.value.records[0].draft,false);assert.equal(d.value.records[0].share,false);
    validate(d.value);
});
test('仅选定范围发送，飞行期间换候选、关闭编辑器或改草稿均不采用',async()=>{
    for(const kind of ['swipe','dispose','edit']){
        const d=view(),gate=Promise.withResolvers();
        d.host.generate=prompt=>{assert.match(prompt,/消息2/);assert.doesNotMatch(prompt,/消息3/);return gate.promise;};
        await d.click('tab-chronicle');await d.click('organize');d.fill('from',1);d.fill('to',2);
        const job=d.click('generate');
        if(kind==='swipe')d.rows[1].candidate='new';
        else if(kind==='edit')d.fill('instruction','new');
        else d.dispose();
        gate.resolve('测试');await job;assert.equal(d.value.records.length,0);
    }
    const ro=view({readOnly:true});assert.equal(ro.el('add-task'),undefined);assert.equal(ro.changes.length,0);
});
