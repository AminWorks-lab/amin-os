import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { emptyRecord,checkCommit } from '../core/storage.js';
import { createProgress } from '../services/progress/index.js';
import { checkpoints, inspectBackup, settings } from '../services/progress/checkpoints.js';
import { branchFile, filterHistory, historyDetails } from '../services/progress/history.js';
import { applyBatch, emptyGraph, encode } from '../services/progress/model.js';
import { sha256HexSync } from '../services/progress/digest.js';
import * as status from '../apps/status/model.js';
import { mountWorkspace } from '../ui/progress.js';
import { quickSaveTitle } from '../ui/checkpoints.js';
import { selection } from '../host/selection.js';

const S = 'amin.status';
const file = (data, name = '本机文件.json', lastModified = 1) =>
    new File([JSON.stringify(data)], name, { lastModified });
const money = value => ({ groups: [{ id:'cash', title:'零钱', fields:[
    { id:'coin', type:'number', name:'金币', value:String(value) },
] }] });
function workspace(chat = '当前') {
    const signal = new AbortController().signal;
    const message = { name:'甲', mes:'出门', swipe_id:0, swipes:['出门','回家'] };
    const key = JSON.stringify([['user', 'local'], 'character', 'A.png', chat, 'id-' + chat]);
    const ctx = { chat:[message] };
    const scope = { key, label:chat, assertActive(){}, context:()=>ctx };
    const db = { writes:0, allow:()=>true };
    const confirm = async prompt => db.allow(prompt);
    const drafts = new Map();
    const draft = ()=>drafts.set(S,{memory:{draft:{entries:{[selection(scope).key]:{value:money(9)}}}}});
    const progress = createProgress({ scope, directory:createDirectory(catalog, contracts), signal, confirm,
        drafts, current:()=>db.meta, checkpoints:()=>db.config,
        setCheckpoints:async(config,check)=>{check();db.config=structuredClone(config);},
        storage:{ rawProgress:()=>db.raw, load:()=>({progress:db.meta}) },
        async commit(change,verify,after) {
            verify();db.beforeWrite?.();verify();assert.equal(change.previous,db.raw);
            db.meta=change.meta;db.raw=change.raw;db.writes++;
            after();
        },
    });
    const open=()=>progress.open(S,{assertActive(){},signal,scratch:{}});
    const swipe=i=>{message.swipe_id=i;message.mes=message.swipes[i];};
    return {db,open,swipe,signal,confirm,draft,ctx};
}
const edit = (view, n) => view.run({type:'edit',head:view.read().head,value:money(n)});
const recent = (view, mode, limit) => {
    const {versions,history}=view.read();
    return checkpoints(versions,history,{mode,limit}).map(r=>r.version);
};
test('按候选和恢复前自动列出，来源独立、同版本去重，修改显示范围不丢历史',async()=>{
    const w=workspace(),a=await w.open();
    await edit(a,100);await edit(a,90);
    await a.run({type:'pin',head:1,title:'手动'});
    w.swipe(1);
    const b=await w.open();
    await edit(b,80);await edit(b,70);
    await b.run({type:'load',pin:b.read().pins[0].id,head:3});
    assert.deepEqual(recent(b,'candidate'),[4,1]);
    assert.deepEqual(recent(b,'before'),[3]);
    for(let i=0;i<8;i++)await b.run({type:'recover',head:4+i,version:i%2?1:0});
    const original=w.db.raw;
    assert.deepEqual(recent(b,'before',5),[11,10,9,8,7]);
    assert.deepEqual(recent(b,'all',5),[11,12,10,9,8]);
    assert.equal(b.read().pins[0].title,'手动');
    assert.equal(b.read().versions.length,13);
    assert.equal(original,w.db.raw);
    assert.deepEqual(settings({mode:'__proto__',limit:999}),{mode:'all',limit:10});
});
test('检查点导出只含所选版本，无其他历史和手动名称。收纳后刷新视图且不会创建虚假候选',async()=>{
    const w=workspace(),v=await w.open();
    await edit(v,9527);await edit(v,7321);
    await v.run({type:'pin',head:1,title:'另一个名称'});
    assert.throws(()=>v.exportVersion(-1));
    assert.throws(()=>v.exportVersion(2));
    const data=v.exportVersion(0);
    assert.ok(data.progress.raw.includes('"9527"'));
    assert.ok(!data.progress.raw.includes('"7321"'));
    assert.ok(!data.progress.raw.includes('另一个名称'));
    const single=file(data);
    assert.equal((await inspectBackup(single)).kind,'单份存档');
    assert.equal((await inspectBackup(file(branchFile(data)))).kind,'分支副本');
    assert.equal((await inspectBackup(file(v.exportAll()))).kind,'全部进度');
    const wrong=workspace('其他');
    await assert.rejects((await wrong.open()).restoreFile(single));
    assert.equal(wrong.db.writes,0);
    w.db.allow=()=>false;
    assert.equal(await v.restoreFile(single),'');
    assert.equal(v.read().pins.length,1);
    w.db.allow=()=>true;
    assert.match(await v.restoreFile(single),/收纳/);
    assert.deepEqual(v.read().saved,money(7321));
    assert.deepEqual(recent(v,'all'),[1]);
    assert.equal(v.read().pins.length,2);
    await v.run({type:'load',head:1,pin:v.read().pins[0].id});
    assert.deepEqual(v.read().saved,money(9527));
    assert.deepEqual(recent(v,'before'),[1]);
});
test('整档恢复前生成快捷入口，换候选和取消均不写',async()=>{
    const w=workspace(),v=await w.open();
    await edit(v,100);
    const backup=file(v.exportAll());
    await edit(v,200);
    w.db.allow=p=>p.choices?[0]:false;
    assert.equal(await v.restoreFile(backup),'');
    assert.deepEqual(recent(v,'before'),[]);
    w.db.allow=p=>p.choices?[0]:true;
    await v.restoreFile(backup);
    assert.deepEqual(recent(v,'before'),[1]);
    assert.deepEqual(v.read().saved,money(100));
    await edit(v,300);
    const writes=w.db.writes;
    w.db.allow=p=>{if(p.choices)return [0];w.swipe(1);return true;};
    await assert.rejects(v.restoreFile(backup),{code:'EXPIRED'});
    assert.equal(w.db.writes,writes);
});
test('本机预检拒绝损坏、缺项和超限文件，不读取超大文件内容',async()=>{
    const v=await workspace().open();
    await edit(v,100);
    const data=v.exportAll();
    await assert.rejects(inspectBackup(file({...data,omitted:true})));
    data.progress.raw=data.progress.raw.replace('"100"','"999"');
    await assert.rejects(inspectBackup(file(data)),/摘要/);
    await assert.rejects(inspectBackup(new Blob(['{'])),/JSON/);
    let read=false;
    await assert.rejects(inspectBackup({size:32*1024*1024+1,text(){read=true;}}),/32 MiB/);
    assert.equal(read,false);
});

test('预览检查点和等待写锁期间新增本候选草稿，均应停止恢复',async()=>{
    for(const stage of ['preview','write']){
        const w=workspace(),v=await w.open();
        await edit(v,10);await edit(v,20);
        const before=w.db.raw;
        if(stage==='preview')w.db.allow=()=>{w.draft();return true;};
        else w.db.beforeWrite=w.draft;
        await assert.rejects(v.run({type:'recover',head:1,version:0}),{code:'DIRTY'},stage);
        assert.equal(w.db.raw,before);
    }
});

class Node {
    constructor() {
        this.children=[];this.dataset={};this.classList={toggle(){}};
        this.ownerDocument={createElement:()=>new Node()};
    }
    append(el){this.children.push(el);}
    contains(el){return el===this||this.children.some(c=>c.contains(el));}
    replaceChildren(){this.children=[];}
    remove(){}
    setAttribute(){}
    find(id){
        if(this.dataset.testid==='progress-'+id)return this;
        for(const c of this.children){const found=c.find(id);if(found)return found;}
    }
}
async function click(root,id){
    root.find(id).onclick();
    for(let i=0;i<50&&root.find('state').textContent==='处理中…';i++)await new Promise(r=>setImmediate(r));
    assert.notEqual(root.find('state').textContent,'处理中…');
}
test('真实会话只在本聊天记住显示范围，重开仍有效，不创建进度或存储文件信息',async()=>{
    const records=new Map();
    const directory=createDirectory(catalog.map(pkg=>({...pkg,load:async()=>({mountEditor(){}})})),contracts);
    const storage={
        async load(key){
            if(!records.has(key)){
                const state=emptyRecord(key);
                state.apps[S]={instance:S,enabled:true};
                records.set(key,state);
            }
            return structuredClone(records.get(key));
        },
        async rawProgress(){return undefined;},
        async commit(previous,next,verify,signal,attachment){
            verify();checkCommit(previous,next,records.get(previous.key));
            assert.equal(attachment,undefined);
            records.set(next.key,structuredClone(next));
        },
    };
    async function mount(key){
        const ctx={chat:[{mes:'问候'}]};
        const scope={key,label:key,context:()=>ctx,assertActive(){}};
        const session=await openSession({scope,directory,contracts,storage,signal:new AbortController().signal,
            drafts:new Map(),confirm:async()=>true,changed(){},committed(){},report(){}});
        const root=new Node();
        await session.mount(S,root);
        return root;
    }
    const a=await mount('甲');
    a.find('checkpoint-limit').value='20';
    a.find('checkpoint-mode').value='candidate';
    await click(a,'checkpoint-save');
    assert.deepEqual(records.get('甲').checkpoints,{mode:'candidate',limit:20});
    assert.equal(records.get('甲').progress,undefined);
    assert.equal((await mount('乙')).find('checkpoint-limit').value,'10');
    assert.equal((await mount('甲')).find('checkpoint-limit').value,'20');
});
test('工作台可记住范围、预览恢复，临时本机列表按日期排序，关闭后不再读取下一文件',async()=>{
    const w=workspace(),v=await w.open(),root=new Node();
    await edit(v,10);await edit(v,20);
    await v.run({type:'recover',head:1,version:0});
    const point=file(v.exportVersion(0),'较新.json',99);
    const release=mountWorkspace(root,{view:v,signal:w.signal,confirm:w.confirm,mountEditor(){}});
    const mode=root.find('checkpoint-mode');
    mode.value='before';mode.onchange();
    await click(root,'checkpoint-save');
    assert.deepEqual(w.db.config,{mode:'before',limit:10});
    w.db.allow=()=>false;
    await click(root,'checkpoint-recover-1');
    assert.deepEqual(v.read().saved,money(10));
    w.db.allow=()=>true;
    await click(root,'checkpoint-recover-1');
    assert.deepEqual(v.read().saved,money(20));
    const panel=root.find('backup-list'),picker=root.find('backup-picker');
    panel.open=true;
    let reads=0;
    const spy={name:'无关',lastModified:1,size:1,text(){reads++;return '{}';}};
    picker.files=Array(21).fill(spy);
    await picker.onchange();
    assert.equal(reads,0);
    picker.files=[spy,point];
    const pending=picker.onchange();
    panel.open=false;panel.ontoggle();
    await pending;
    assert.equal(reads,0);
    assert.equal(root.find('backup-results').children.length,0);
    panel.open=true;
    picker.files=[file({},'损坏.json'),point];
    const writes=w.db.writes;
    await picker.onchange();
    assert.equal(w.db.writes,writes);
    assert.ok(root.find('backup-open-0'));
    assert.ok(!root.find('backup-open-1'));
    await click(root,'backup-open-0');
    assert.equal(v.read().pins.length,1);
    assert.deepEqual(v.read().saved,money(20));
    assert.equal(root.find('backup-results').children.length,0);
    release();
});

test('旧档无备注可读，备注独立修改不建候选、不改版本、整档和单档及分支保留纯文本',async()=>{
    const w=workspace(),a=await w.open();
    await edit(a,123);
    await a.run({type:'pin',title:'旧档',head:0});
    const original=JSON.parse(w.db.raw);
    assert.equal(Object.hasOwn(original.pins[0],'note'),false);
    w.swipe(1);
    const b=await w.open(),pin=b.read().pins[0].id;
    const note='第一行\n<a href="https://example.invalid/">手工备注</a>';
    for(const text of [null,1,'a'.repeat(501),'a\0b']){
        await assert.rejects(b.run({type:'annotate',note:text,pin,head:-1}),{code:'PROGRESS_NOTE'});
    }
    await b.run({type:'annotate',note,pin,head:-1});
    const changed=JSON.parse(w.db.raw);
    assert.deepEqual(changed.nodes,original.nodes);
    assert.deepEqual(changed.changes,original.changes);
    assert.deepEqual(changed.pins[0],{...original.pins[0],note});
    const single=b.exportPoint(pin);
    for(const [data,chat] of [[single,'当前'],[branchFile(single),'分支'],[b.exportAll(),'当前']]){
        const target=await workspace(chat).open();
        await target.restoreFile(file(data));
        assert.equal(target.read().pins[0].note,note);
        assert.ok(!data.progress.raw.includes('出门'));
    }
    await b.run({type:'annotate',note:'',pin,head:-1});
    assert.deepEqual(JSON.parse(w.db.raw).pins,original.pins);
});

test('按当前路径发言人筛选，区分同名角色和用户，保留核对通过的依据，不将正文及发言人写入进度',()=>{
    const models=new Map([[S,{...status,schema:1}]]);
    const a='a'.repeat(64),b='b'.repeat(64),c='c'.repeat(64);
    const chat=[{is_system:true,mes:'不计入'}, {is_user:true,name:'甲乙',mes:'准备渡河'}, {name:'甲乙',mes:'扣除船资'}];
    let graph=applyBatch(emptyGraph('k'),[a],models,{head:-1,values:{[S]:money(2)},label:'准备'});
    const evidence=[{at:0,length:4,digest:sha256HexSync('扣除船资')}];
    graph=applyBatch(graph,[a,b],models,{head:0,values:{[S]:money(1)},label:'扣款',evidence});
    graph=applyBatch(graph,[a,c],models,{head:0,values:{[S]:money(0)},label:'另选',evidence});
    const {raw,meta}=encode(graph,'k',models);
    assert.doesNotMatch(raw,/甲乙|扣除船资|准备渡河/);
    const info=historyDetails(graph,id=>id,meta,[a,b],chat);
    const rows=graph.changes.map((_,version)=>({version}));
    assert.deepEqual(filterHistory(rows,info,{speaker:'用户 · 甲乙'}),[rows[0]]);
    assert.deepEqual(filterHistory(rows,info,{speaker:'角色 · 甲乙',floor:'3'}),[rows[1]]);
    assert.deepEqual(info.versions[1].quotes,['扣除船资']);
    assert.equal(info.versions[2].quotes,undefined);
    assert.equal(info.versions[2].speaker,undefined);
    chat[2].mes='免费过河';
    assert.equal(historyDetails(graph,id=>id,meta,[a,b],chat).versions[1].quotes,undefined);
});

test('快速存档按当前楼层和候选命名，同秒重复时不覆盖，不收集聊天内容',async()=>{
    const now = new Date(2027, 0, 2, 3, 4, 5), label = '第 1 楼 · 候选 1/2';
    const first = quickSaveTitle({label,pins:[]},now);
    assert.equal(first, label+' · 1月2日 03:04:05');
    assert.equal(quickSaveTitle({label,pins:[{title:first},{title:first+' (2)'}]},now),first+' (3)');
    const w=workspace(), v=await w.open(), root=new Node();
    const mount=()=>mountWorkspace(root,{view:v,signal:w.signal,confirm:w.confirm,mountEditor(){},historyOnly:true});
    let release=mount();
    assert.ok(root.find('pin').disabled);
    release();root.replaceChildren();
    await edit(v,71);
    release=mount();
    assert.equal(root.find('pin').textContent,'快速存档');
    root.find('note').value='站台';
    await click(root,'pin');
    const saved=v.read();
    assert.equal(saved.pins.length,1);
    assert.equal(saved.pins[0].version,saved.head);
    assert.equal(saved.pins[0].note,'站台');
    assert.ok(saved.pins[0].title.startsWith(label));
    assert.ok(!saved.pins[0].title.includes('出门'));
    root.find('name').value='另存';root.find('name').oninput();
    assert.equal(root.find('pin').textContent,'新建存档');
    await click(root,'pin');
    assert.equal(v.read().pins[0].title,'另存');
    assert.equal(v.read().versions.length,1);
    const before=w.db.raw;
    w.draft();
    await click(root,'pin');
    assert.match(root.find('notice').textContent,/未保存/);
    assert.equal(w.db.raw,before);
    w.swipe(1);
    await click(root,'pin');
    assert.equal(w.db.raw,before);
    release();
});

test('工作台在筛选结果中前后浏览和回到最新不写进度，备注可编辑，复制需主动确认',async()=>{
    const w=workspace(),a=await w.open();
    await edit(a,90);await edit(a,80);await edit(a,70);
    w.ctx.chat.push({name:'乙',mes:'猫头鹰'});
    const v=await w.open(),root=new Node();
    await edit(v,60);
    const copied=[];
    root.ownerDocument.defaultView={navigator:{clipboard:{writeText:async text=>copied.push(text)}}};
    const release=mountWorkspace(root,{view:v,signal:w.signal,confirm:w.confirm,mountEditor(){}});
    const before=w.db.raw, speaker=root.find('filter-speaker');
    speaker.value='角色 · 甲';speaker.onchange();
    assert.ok(root.find('recover-2'));
    assert.ok(root.find('latest').disabled);
    await click(root,'previous');
    assert.ok(!root.find('recover-2'));assert.ok(root.find('recover-1'));
    await click(root,'next');assert.ok(root.find('recover-2'));
    await click(root,'previous');await click(root,'previous');
    assert.ok(root.find('previous').disabled);
    await click(root,'latest');assert.ok(root.find('recover-2'));
    await click(root,'back-editor');
    assert.equal(w.db.raw,before);
    root.find('name').value='到达';
    root.find('note').value='第一份备注';
    await click(root,'pin');
    assert.equal(root.find('saved-note-0').textContent,'第一份备注');
    root.find('edit-note-0').value='<b>保存为纯文本</b>';
    await click(root,'update-note-0');
    assert.equal(root.find('saved-note-0').textContent,'<b>保存为纯文本</b>');
    w.db.allow=()=>false;
    await click(root,'copy-0');assert.equal(copied.length,0);
    w.db.allow=()=>true;
    await click(root,'copy-0');
    assert.equal(copied.length,1);
    const data=JSON.parse(copied[0]);
    assert.equal(data.progress.point,true);
    assert.equal(JSON.parse(data.progress.raw).pins[0].note,'<b>保存为纯文本</b>');
    assert.ok(!data.progress.raw.includes('猫头鹰'));
    w.db.allow=()=>{w.swipe(1);return true;};
    await click(root,'copy-0');assert.equal(copied.length,1);
    release();
});
