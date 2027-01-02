import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, prefs, deferred } from './characters-dom.mjs';
import { mountEditor } from '../apps/effects/index.js';
import { defaults, definition, validateSharedLibrary, validatePreferences } from '../apps/effects/library.js';
import { copyDefinitions } from '../apps/effects/shared.js';
import * as model from '../apps/effects/model.js';

const skill=(id,name=id,extra={})=>({...definition(id),name,original:'照亮甲板',mode:'direct',scope:'甲板',...extra});
const library=(...skills)=>({groups:[],skills});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function account(value=null) {
    let version='';
    const writes=[], reads=[];
    const api={
        reads,writes,
        get data(){return structuredClone(value);},
        change(next){value=structuredClone(next); version+='+';},
        async read(signal){
            signal.throwIfAborted();
            reads.push(signal);
            if (api.delay) return api.delay.promise;
            if (api.error) throw Error('读取失败');
            return {value:structuredClone(value),version};
        },
        async write(next,expected,signal){
            signal.throwIfAborted();
            if (expected!==version) throw Error('其他窗口已保存，未覆盖');
            validateSharedLibrary(next);
            writes.push(structuredClone(next));
            api.change(next);
            return {version};
        },
    };
    return api;
}
function mount(t,sharedLibrary,local=defaults(),opts={}) {
    const preferences=prefs(local);
    const ui=fixture('effects',mountEditor,model.empty(),{sharedLibrary,preferences,...opts});
    t.after(()=>ui.dispose());
    return Object.assign(ui,{local:()=>preferences.read().value});
}
async function libraryPage(t,...args) {
    const ui=mount(t,...args);
    await tick();
    await ui.click('library');
    return ui;
}

test('账号库 · 严格验证字段、上限、分组和来源，合并投影不占本聊容量，不泄露提醒偏好',()=>{
    const a=skill('s','灯火',{sourceId:'book-1'});
    const good=library(a);
    assert.equal(validateSharedLibrary(good),true);
    for(const bad of [null,{},[],{...good,enabled:true},{...good,clock:3},{...good,limit:'300'},
        library(a,a),library({...a,id:'id:bad'}),library({...a,group:'不存在'}),library({...a,notify:true}),
        library(a,{...a,id:'other'}),{groups:[{id:'s',name:'重复'}],skills:[a]},
        {groups:Array.from({length:101},(_,i)=>({id:'g'+i,name:'分组'})),skills:[]},
        library(...Array.from({length:501},(_,i)=>skill('s'+i)))]) assert.throws(()=>validateSharedLibrary(bad));
    const local={...defaults(),enabled:true,limit:'70',skills:Array.from({length:500},(_,i)=>skill('s'+i))};
    validatePreferences(local);
    const view=model.desktopPreferences(local,good);
    assert.equal(view.skills.length,501);
    assert.equal(view.enabled,true);
    assert.equal(view.limit,'70');
    assert.equal(local.skills.length,500);
    assert.deepEqual(good,library(a));
});

test('账号库 · 默认新建共用，跨聊天直接发动。已发动快照、时钟、隐私授权和额度不随共用修改',async t=>{
    const shared=account();
    const a=await libraryPage(t,shared);
    await a.click('new');
    for(const [key,value] of Object.entries({name:'灯火',original:'照明',mode:'direct',scope:'甲板',rule:'灯不可熄'}))
        a.fill(key,value);
    await a.click('save-skill');
    const first=shared.data;
    assert.match(first.skills[0].id,/^shared_/);
    assert.deepEqual(Object.keys(first).sort(),['groups','skills']);
    assert.deepEqual(a.local(),defaults());
    const b=mount(t,shared);
    await tick();
    assert.ok(b.find('quick-0'));
    await b.click('quick-0');
    b.fill('use-user','守夜人');
    await b.click('activate');
    assert.equal(b.value.effects[0].skill.name,'灯火');
    assert.equal(b.value.effects[0].notify,true);
    assert.equal(b.value.effects[0].locked,true);
    assert.equal(b.value.clock,null);
    await b.click('preview');
    assert.ok(!b.find('enabled') && !b.find('limit'));
    assert.match(b.root.textContent,/正文记录 · 0 条[\s\S]*当前草稿（未发送） · 1 条/);
    assert.deepEqual(b.local(),defaults());
    assert.deepEqual(shared.data,first);
    assert.deepEqual(a.local(),defaults());
    await a.click('edit-0');
    a.fill('name','新灯');
    await a.click('save-skill');
    assert.equal(shared.data.skills[0].name,'新灯');
    assert.equal(b.value.effects[0].skill.name,'灯火');
    assert.deepEqual(a.changes,[]);
    assert.equal(b.changes.length,1);
    await b.click('library');
    await b.click('launch-0');
    assert.match(b.last(),/重读/);
    assert.ok(!b.find('use-user'));
    await b.click('shared-reload');
    await b.click('launch-0');
    assert.match(b.root.textContent,/发动 · 新灯/);
});

test('账号库 · 同一世界书勾选后直接共用，换聊天判重。另存为本聊副本并单独改名和回收',async t=>{
    const shared=account(), accesses=[];
    const book={key:'book',name:'法术',token:'identity',rows:[{id:'row',title:'灯火',text:'照明',
        source:'世界书 · 法术 · 0',uid:'0',keys:['灯'],enabled:true}]};
    const host={bookLibrary:{async list(){return {books:[{key:'book',name:'法术',sources:[]}],complete:true};},
        async read(key){accesses.push(key);return structuredClone(book);}}};
    const a=await libraryPage(t,shared,defaults(),{host});
    await a.click('books');
    a.fill('book','book');
    await tick();
    a.fill('select-book-0',true);
    await a.click('book-save');
    assert.equal(shared.data.skills[0].sourceId,'row');
    assert.deepEqual(a.local(),defaults());
    assert.deepEqual(accesses,['book','book']);
    const b=await libraryPage(t,shared,defaults(),{host});
    await b.click('books');
    b.fill('book','book');
    await tick();
    assert.ok(b.get('select-book-0').disabled);
    await b.click('library');
    await b.click('copy-local-0');
    const local=b.local().skills[0];
    assert.equal(local.sourceId,'row');
    assert.notEqual(local.id,shared.data.skills[0].id);
    await b.click('edit-0');
    b.fill('name','我的灯');
    await b.click('save-skill');
    assert.equal(b.local().skills[0].name,'我的灯');
    assert.equal(shared.data.skills[0].name,'灯火');
    await b.click('delete-0');
    assert.ok(b.local().skills[0].deleted);
    await b.click('scope-shared');
    await b.click('copy-local-0');
    assert.match(b.last(),/未覆盖/);
    assert.equal(b.local().skills.length,1);
    await b.click('delete-0');
    assert.match(b.confirmations.at(-1).description,/同账号/);
    assert.ok(shared.data.skills[0].deleted);
    b.fill('view','deleted');
    await b.click('restore-0');
    assert.ok(!shared.data.skills[0].deleted);
    assert.ok(b.local().skills[0].deleted);
});

test('账号库 · 本聊天库整批复制只追加可见定义及相关分组，重复、同源和回收站不覆盖',async t=>{
    const first=skill('known','旧名',{sourceId:'book',deleted:true});
    const shared=account(library(first,skill('hand','手写')));
    const local={...defaults(),enabled:true,limit:'500',groups:[{id:'g',name:'甲板'}],skills:[
        skill('a','新名',{sourceId:'book'}),skill('b','手写',{rule:'不同规则'}),skill('c','提灯',{group:'g'}),
        skill('d','隐藏',{hidden:true}),skill('e','回收',{deleted:true}),
    ]};
    const a=await libraryPage(t,shared,local);
    await a.click('scope-local');
    await a.click('publish-library');
    assert.deepEqual(a.local(),local);
    assert.deepEqual(shared.data.skills.map(s=>s.name),['旧名','手写','提灯']);
    assert.deepEqual(shared.data.skills[0],first);
    assert.equal(shared.data.skills[1].rule,'');
    assert.equal(shared.data.groups.length,1);
    assert.equal(shared.data.skills[2].group,shared.data.groups[0].id);
    assert.notEqual(shared.data.skills[2].id,'c');
    assert.match(a.confirmations[0].preview,/跳过.*新名.*手写/s);
    await a.click('scope-local');
    await a.click('publish-library');
    assert.equal(shared.writes.length,1);
    assert.match(a.last(),/未覆盖/);
    const legacy=skill('old','原版',{source:'全局已启用 · 法术 · 0'});
    const incoming=skill('new','改名',{sourceId:'book',source:'世界书 · 法术 · 0'});
    const plan=copyDefinitions(defaults(),{...defaults(),skills:[legacy]},[incoming],()=>assert.fail());
    assert.deepEqual(plan.skipped,['改名']);
});

test('账号库 · 只复制点选的一项，快捷发动保留原标识，规则分歧后分别列出', async t=>{
    const shared=account();
    const local={...defaults(),skills:[skill('a','甲板灯'),skill('b','私用灯')]};
    const a=await libraryPage(t,shared,local);
    await a.click('copy-shared-0');
    assert.deepEqual(shared.data.skills.map(s=>s.name),['甲板灯']);
    assert.doesNotMatch(a.confirmations[0].preview,/私用灯/);
    assert.deepEqual(a.local(),local);
    await a.click('records');
    assert.match(a.get('quick-0').textContent,/甲板灯.*本聊天/);
    assert.ok(!a.find('quick-2'));
    await a.click('quick-0');
    a.fill('use-user','守夜人');
    await a.click('activate');
    assert.equal(a.value.effects[0].skill.id,'a');
    await a.click('library');
    await a.click('scope-shared');
    await a.click('edit-0');
    a.fill('rule','只在新副本中使用');
    await a.click('save-skill');
    await a.click('records');
    assert.match(a.get('quick-2').textContent,/甲板灯.*共用/);
    assert.equal(a.value.effects[0].skill.rule,'');
    assert.deepEqual(a.local(),local);
});

test('账号库 · 在回收站确认单项永久删除，保留本聊原件和发动记录，释放同源条目', async t=>{
    const shared=account(library(skill('one','白灯',{sourceId:'a'}),skill('two','绿灯')));
    const local={...defaults(),skills:[skill('local','原灯',{sourceId:'a'})]};
    const a=await libraryPage(t,shared,local);
    await a.click('scope-shared');
    assert.ok(!a.find('purge-0'));
    await a.click('launch-0');
    a.fill('use-user','守夜人');
    await a.click('activate');
    const prior=structuredClone(a.value);
    await a.click('library');
    await a.click('delete-0');
    await a.click('filter-tools');
    a.fill('view','deleted');
    await a.click('purge-0');
    assert.equal(a.confirmations.at(-1).dangerous,true);
    assert.match(a.confirmations.at(-1).description,/同账号/);
    assert.deepEqual(shared.data.skills.map(s=>s.name),['绿灯']);
    assert.deepEqual(a.value,prior);
    assert.deepEqual(a.local(),local);
    await a.click('scope-local');
    await a.click('copy-shared-0');
    assert.deepEqual(shared.data.skills.map(s=>s.name),['绿灯','原灯']);
});

test('账号库 · 桌面与表单对旧标识冲突使用同一映射，不混用叠层或分组',async t=>{
    const common=skill('same','共用',{policy:'stack',cap:'3',group:'group'});
    const local={...defaults(),groups:[{id:'group',name:'本聊组'}],skills:[{...common,name:'本聊'}]};
    const shared=account({groups:[{id:'group',name:'共用组'}],skills:[common]});
    const view=model.desktopPreferences(local,shared.data);
    const [one,two]=view.skills;
    assert.equal(one.id,'same');
    assert.notEqual(two.id,one.id);
    assert.notEqual(two.group,one.group);
    assert.ok(model.searchEntries(model.empty(),view).some(x=>x.id==='skill:'+two.id&&x.text.includes('共用组')));
    const x=mount(t,shared,local,{focusId:'skill:'+two.id});
    await tick();
    assert.ok(x.get('focused').parentNode.contains(x.get('launch-1')));
    for(const idx of [1,0,1]) {
        await x.click('library');
        await x.click('launch-'+idx);
        x.fill('use-user','甲');
        await x.click('activate');
    }
    assert.deepEqual(x.value.effects.map(r=>[r.skill.id,r.layers]),[[two.id,2],['same',1]]);
    assert.deepEqual(x.local(),local);
    assert.deepEqual(shared.data.skills,[common]);
});

test('账号库 · 两边独立分组、搜索与隐藏，取消整库复制不改变任何一端',async t=>{
    const shared=account();
    const x=await libraryPage(t,shared,defaults(),{confirm:async()=>false});
    await x.click('scope-local');
    await x.click('groups');
    x.fill('group-name','本聊天组');
    await x.click('add-group');
    const localGroup=x.local().groups[0].id;
    x.fill('group-filter',localGroup);
    await x.click('new');
    assert.equal(x.get('group').value,localGroup);
    x.fill('name','私有灯');
    x.fill('original','私有原文');
    await x.click('save-skill');
    const local=x.local();
    await x.click('publish-library');
    assert.equal(shared.writes.length,0);
    await x.click('scope-shared');
    await x.click('groups');
    x.fill('group-name','共用组');
    await x.click('add-group');
    const sharedGroup=shared.data.groups[0].id;
    assert.notEqual(sharedGroup,localGroup);
    x.fill('group-filter',sharedGroup);
    await x.click('new');
    assert.equal(x.get('group').value,sharedGroup);
    x.fill('name','共用灯');
    x.fill('original','共用原文');
    await x.click('save-skill');
    assert.ok(!x.root.textContent.includes('私有灯'));
    await x.click('scope-all');
    x.fill('skill-search','共用原文');
    await x.click('hide-0');
    assert.ok(shared.data.skills[0].hidden);
    assert.deepEqual(x.local(),local);
    assert.ok(!model.tiles(model.empty(),model.desktopPreferences(x.local(),shared.data))
        .some(row=>row.title==='共用灯'));
    x.fill('view','hidden');
    await x.click('hide-0');
    assert.ok(!shared.data.skills[0].hidden);
    assert.equal(x.get('view').value,'visible');
    await x.click('scope-local');
    assert.equal(x.get('group-filter').value,localGroup);
    assert.equal(x.get('skill-search').value,'');
    assert.equal(x.local().skills[0].name,'私有灯');
    assert.deepEqual(x.changes,[]);
});

test('账号库 · 同版本两个窗口修改不同能力，旧版写入冲突时保留编辑和新窗口保存结果',async t=>{
    const shared=account(library(skill('a'),skill('b')));
    const first=await libraryPage(t,shared), second=await libraryPage(t,shared);
    await first.click('edit-0');
    await second.click('edit-1');
    first.fill('name','先保存');
    second.fill('name','仍在编辑');
    await first.click('save-skill');
    await second.click('save-skill');
    assert.equal(second.get('name').value,'仍在编辑');
    assert.match(second.last(),/未覆盖/);
    assert.equal(shared.writes.length,1);
    assert.deepEqual(shared.data.skills.map(s=>s.name),['先保存','b']);
    await second.click('library');
    await second.click('shared-reload');
    assert.match(second.root.textContent,/先保存/);
});

test('账号库 · 同名分组不合并，单项合规也受总 UTF-8 容量约束',()=>{
    const groups=[{id:'a',name:'同名'},{id:'b',name:'同名'}];
    const skills=groups.map(g=>skill('s'+g.id,g.id,{group:g.id}));
    let n=0;
    const target={...defaults(),groups:[{id:'existing',name:'同名'}]};
    const {next}=copyDefinitions({groups,skills},target,skills,()=> 'new'+(++n));
    assert.notEqual(next.skills[0].group,next.skills[1].group);
    assert.equal(next.groups.length,3);
    const original='汉'.repeat(100000);
    const oversized=library(...Array.from({length:113},(_,i)=>skill('k'+i,'测试',{original})));
    assert.throws(()=>validateSharedLibrary(oversized),/32 MiB/);
});

test('账号库 · 共用编辑冲突、确认时被回收、重读迟到和关闭均不覆盖输入',async t=>{
    const shared=account(library(skill('a','原书')));
    const x=await libraryPage(t,shared);
    await x.click('edit-0');
    x.fill('name','本窗口编辑');
    shared.change(library(skill('a','其他窗口编辑')));
    await x.click('save-skill');
    assert.equal(x.get('name').value,'本窗口编辑');
    assert.match(x.last(),/重读/);
    assert.equal(shared.writes.length,0);
    const y=await libraryPage(t,shared,defaults(),{confirm:async()=>{
        shared.change(library(skill('a','已回收',{deleted:true})));
        return true;
    }});
    await y.click('launch-0');
    y.fill('use-user','使用者');
    await y.click('activate');
    assert.deepEqual(y.changes,[]);
    assert.equal(y.get('use-user').value,'使用者');
    const z=await libraryPage(t,shared);
    const delayed=shared.delay=deferred();
    const pending=z.click('shared-reload');
    await z.click('new');
    z.fill('name','保留输入');
    delayed.resolve({value:null,version:'later'});
    await pending;
    assert.equal(z.get('name').value,'保留输入');
    const late=shared.delay=deferred();
    const closed=mount(t,shared);
    closed.controller.abort();
    late.resolve({value:null,version:'next'});
    await tick();
    assert.ok(!closed.find('editor'));
});

test('账号库 · 只读与无 API 沿用本地能力。初次读取失败可恢复，慢读取期间可先操作本聊天',async t=>{
    const shared=account(library(skill('a','共用')));
    const local={...defaults(),skills:[skill('b','本地')]};
    const history=mount(t,shared,local,{readOnly:true});
    assert.equal(shared.reads.length,0);
    assert.ok(!history.find('library')&&!history.find('quick-0'));
    const fallback=await libraryPage(t,undefined,local);
    assert.ok(!fallback.find('scope-shared'));
    assert.ok(fallback.find('launch-0'));
    shared.error=true;
    const x=await libraryPage(t,shared,local);
    assert.match(x.last(),/读取失败/);
    assert.ok(x.find('launch-0'));
    shared.error=false;
    await x.click('scope-shared');
    assert.ok(x.find('copy-local-0'));
    shared.delay=deferred();
    const slow=mount(t,shared,local);
    await slow.click('scope-local');
    await slow.click('new');
    slow.fill('name','未保存');
    shared.delay.resolve({value:shared.data,version:'new'});
    await tick();
    assert.equal(slow.get('name').value,'未保存');
    assert.deepEqual(slow.local(),local);
});
