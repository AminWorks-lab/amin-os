import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/effects/index.js';
import { defaults, definition, exportSkills, importSkills, validateDefinition } from '../apps/effects/library.js';
import { bookRows, appendSkills, verifyBook } from '../apps/effects/book-import.js';
import * as effects from '../apps/effects/model.js';
import { createBookLibrary } from '../host/worldbooks.js';
import { apply, emptyGraph, encode, decode, content, locate } from '../services/progress/model.js';
import { sha256HexSync } from '../services/progress/digest.js';
import { setup } from './information-harness.mjs';

const key = name => JSON.stringify(['file', name]);
const sourceId = (name, uid) => JSON.stringify(['world', name, 'id', String(uid)]);
const row = i => ({ uid:i, comment:'法术 ' + i, key:['Key-' + i], content:' 正文\n第 ' + i + ' 项 ' });
const wait = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { resolve, promise };
};

async function fixture({ skills = [], count = 3, generate } = {}) {
    const files = { 海岛:{ entries:Array.from({length:count}, (_, i) => row(i)) }, 其他:{ entries:[row(0)] } };
    const reads = [], writes = [];
    const ctx = { aminPreview:true, worldNames:['其他','海岛'], chatMetadata:{ integrity:'chat', world_info:'海岛' },
        worldInfoSettings:{ selected_world_info:['海岛'] },
        readPreviewWorld(name) {
            reads.push(name);
            return h.onRead ? h.onRead(name) : files[name];
        } };
    const bookLibrary = createBookLibrary({ context:() => ctx, assertActive() {} });
    let prefs = { ...defaults(), groups:[{ id:'group', name:'通用' }], skills };
    const h = { ctx, files, reads, writes, bookLibrary, prefs:() => prefs };
    const ui = setup('effects', mountEditor, effects.empty(), {
        host:{ bookLibrary, listSources:() => assert.fail('应仅读取所选书'), canGenerate:()=>!!generate,
            generate:generate??(()=>assert.fail('不需要模型')) },
        preferences:{ read:() => ({value:prefs, version:0}), async write(next, version) {
            if (h.fail) throw Error('磁盘已满');
            assert.equal(version,writes.length);
            writes.push(next);
            prefs=next;
            return { version:writes.length };
        } },
    });
    function set(name,value) {
        const el=ui.get(name);
        assert.ok(el && !el.disabled,name);
        if (el.type === 'checkbox') el.checked=value;
        else el.value=value;
        return (el.oninput ?? el.onchange)();
    }
    await ui.click('library');
    return Object.assign(h,ui,{ set, check:(i,tick=true)=>set('select-book-'+i,tick),
        async open(name='海岛') { await ui.click('books');await set('book',key(name)); } });
}

test('能力库 · 只列书名，选中后只读该书，跨页筛选勾选和停用项一起提交到本聊天分组', async () => {
    const x = await fixture({count:25});
    const entries=x.files.海岛.entries;
    entries[1].disable=true;
    entries[2].content='';
    entries[3].comment=entries[0].comment;
    const original=structuredClone(x.files);
    x.set('group-filter','group');
    await x.click('books');
    assert.deepEqual(x.reads,[]);
    assert.equal(x.get('book').children.length,3);
    assert.match(x.get('book').children[1].textContent,/海岛.*聊天.*全局/);
    await x.set('book',key('海岛'));
    assert.deepEqual(x.reads,['海岛']);
    assert.equal(x.get('book-group').value,'group');
    assert.ok(x.get('book-save').disabled);
    assert.ok(x.get('select-book-2').disabled);
    x.check(1);
    x.check(3);
    await x.click('book-next');
    assert.ok(x.get('book-next').disabled);
    x.check(21);
    x.set('filter','key-0');
    assert.match(x.get('book-count').textContent,/筛选外 3/);
    await x.click('book-select-all');
    assert.ok(x.get('book-select-all').disabled);
    x.set('filter','第 21 项');
    assert.ok(x.get('select-book-21').checked);
    await x.click('book-save');
    assert.deepEqual(x.reads,['海岛','海岛']);
    assert.equal(x.writes.length,1);
    assert.deepEqual(x.prefs().skills.map(s=>s.sourceId),[0,1,3,21].map(i=>sourceId('海岛',i)));
    assert.ok(x.prefs().skills.every(s=>s.group==='group'&&!s.hidden&&!s.deleted));
    assert.equal(x.prefs().skills[1].original,entries[1].content);
    assert.equal(x.prefs().enabled,false);
    assert.deepEqual([x.dialogs,x.errors,x.snapshots],[[],[],[]]);
    assert.deepEqual(x.files,original);
    assert.ok(x.get('edit-3'));
    await x.open();
    assert.equal(x.get('select-book-0').disabled,true);
    assert.ok(!x.get('copy-0'));
    x.stop();
});

test('能力库 · 全选只包含启用的匹配条目，跨页清空勾选，无法识别及重号项禁选',async()=>{
    const x=await fixture({count:24});
    const entries=x.files.海岛.entries;
    entries[2].disable=true; entries[3].content='<script>bad()</script>';
    entries[5].uid=6;
    await x.open();
    assert.ok([3,5,6].every(i=>x.get('select-book-'+i).disabled));
    await x.click('book-select-all');
    assert.match(x.get('book-count').textContent,/已勾选 20/);
    assert.equal(x.get('select-book-2').checked,false);
    await x.click('book-next');
    assert.equal(x.get('select-book-23').checked,true);
    await x.click('book-clear');
    assert.ok(x.get('book-save').disabled && x.get('book-clear').disabled);
    await x.click('book-prev');
    assert.equal(x.get('select-book-0').checked,false);
    assert.deepEqual(x.writes,[]);
    x.stop();
});

test('能力库 · 回收站、隐藏、旧全局来源以书和编号判重，同名异书异编号保持独立',async()=>{
    const skills=[
        {...definition('one'),name:'改名',original:'编辑后',source:'全局已启用 · 海岛 · 0'},
        {...definition('two'),name:'隐藏',original:'原文',sourceId:sourceId('海岛',1),hidden:true},
        {...definition('three'),name:'回收',original:'原文',sourceId:sourceId('海岛',2),deleted:true},
    ];
    const x=await fixture({skills,count:4});
    x.files.海岛.entries[3].comment='改名';
    await x.open();
    assert.ok([0,1,2].every(i=>x.get('select-book-'+i).disabled));
    assert.match(x.text(),/已在回收站/);
    assert.equal(x.get('select-book-3').disabled,false);
    await x.set('book',key('其他'));
    assert.equal(x.get('select-book-0').disabled,false);
    await x.click('book-select-all');
    await x.click('book-save');
    assert.equal(x.prefs().skills.length,4);
    assert.equal(x.prefs().skills[3].sourceId,sourceId('其他',0));
    assert.deepEqual(x.prefs().skills.slice(0,3),skills);
    x.stop();
});

test('能力库 · 跨聊天导入遇到库内或文本内部重复的世界书条目整批拒绝，手写同名可导入', () => {
    const a = { ...definition('a'), name:'水', original:'原文', sourceId:sourceId('海岛', 0) };
    const other = { ...a, id:'other', sourceId:sourceId('海岛', 1) };
    const prefs = { ...defaults(), skills:[a] };
    const raw = exportSkills(prefs, ['a']);
    const mixed = exportSkills({ ...defaults(), skills:[other, a] }, ['other', 'a']);
    const cannotAllocate = () => assert.fail('冲突时不应分配标识');
    assert.throws(() => importSkills(prefs, raw, cannotAllocate), /已入库/);
    for (const flag of ['hidden', 'deleted']) {
        const stored = { ...defaults(), skills:[{ ...a, name:'新名称', [flag]:true }] };
        const before = structuredClone(stored);
        assert.throws(() => importSkills(stored, mixed, cannotAllocate), /已入库/);
        assert.deepEqual(stored, before);
    }
    const repeated = JSON.parse(mixed);
    repeated.skills[0].sourceId = a.sourceId;
    assert.throws(() => importSkills(defaults(), JSON.stringify(repeated), cannotAllocate), /来源重复/);
    const handwritten = { ...definition('x'), name:'水', original:'原文' };
    const manual = { ...defaults(), skills:[handwritten] };
    const imported = importSkills(manual, exportSkills(manual, ['x']), () => 'y');
    assert.equal(imported.skills.length, 2);
});

test('能力库 · 原书变化、请求和事务失败均保留勾选，重试只写一次',async()=>{
    const x=await fixture();
    await x.open();
    x.check(0);x.check(1);
    x.files.海岛.entries[1].content='已更新';
    await x.click('book-save');
    assert.match(x.errors.at(-1),/已变化/);
    assert.ok(x.get('select-book-0').checked && x.get('select-book-1').checked);
    x.onRead=()=>{throw Error('失败');};
    await x.set('book',key('其他'));
    assert.equal(x.get('book').value,key('海岛'));
    assert.equal(x.get('select-book-1').checked,true);
    await x.click('book-save');
    assert.ok(x.get('select-book-0').checked);
    x.onRead=null;
    x.check(1,false);
    x.fail=true;
    await x.click('book-save');
    assert.match(x.errors.at(-1),/磁盘已满/);
    assert.equal(x.get('select-book-0').checked,true);
    assert.equal(x.writes.length,0);
    x.fail=false;
    await x.click('book-save');
    assert.equal(x.writes.length,1);
    assert.equal(x.prefs().skills.length,1);
    x.stop();
});

test('能力库 · 先后选书乱序返回、确认前变更勾选、关闭窗口，均不接收迟到结果',async()=>{
    const x=await fixture();
    await x.click('books');
    const pending=wait(),started=wait();
    x.onRead=name=>{ if(name==='海岛'){started.resolve();return pending.promise;}return x.files[name]; };
    const old=x.set('book',key('海岛'));
    await started.promise;
    await x.set('book',key('其他'));
    pending.resolve(x.files.海岛);
    await old;
    assert.equal(x.get('book').value,key('其他'));
    assert.ok(!x.get('select-book-1'));
    x.check(0);
    const late=wait();
    x.onRead=()=>late.promise;
    const submit=x.click('book-save');
    assert.ok(x.get('book-save').disabled);
    x.check(0,false);
    late.resolve(x.files.其他);
    await submit;
    assert.equal(x.get('book-save').disabled,true);
    x.check(0);
    const closing=wait();
    x.onRead=()=>closing.promise;
    const again=x.click('book-save');
    x.abort();
    closing.resolve(x.files.其他);
    await again;
    assert.equal(x.writes.length,0);
});

test('能力库 · 从世界书复制后起草和采用都需原条目仍然有效，草稿可改但不可超长',async()=>{
    let sent=0;
    const x=await fixture({async generate(prompt,options) {
        await options.verify();
        sent++;
        await options.verify();
        return JSON.stringify({text:'注意潮水'});
    }});
    await x.open();
    await x.click('copy-0');
    x.set('rule','保留');
    await x.click('draft');
    assert.equal(x.get('candidate').value,'注意潮水');
    x.set('candidate','海'.repeat(8001));
    await x.click('adopt');
    assert.equal(x.get('rule').value,'保留');
    x.set('candidate','涨潮才有效');
    x.files.海岛.entries[0].disable=true;
    await x.click('adopt');
    assert.equal(x.get('rule').value,'保留');
    await x.click('draft');
    assert.equal(sent,1);
    x.files.海岛.entries[0].disable=false;
    await x.click('adopt');
    assert.equal(x.get('rule').value,'涨潮才有效');
    assert.equal(x.writes.length,0);
});

test('能力库 · 单条可改名改文并校验来源，导出、重分配和候选快照保留来源标识',async()=>{
    const x=await fixture();
    await x.open();
    await x.click('copy-0');
    x.set('name','我的能力');
    x.set('original','我的原文');
    x.files.海岛.entries[0].disable=true;
    await x.click('save-skill');
    assert.equal(x.writes.length,0);
    assert.equal(x.get('original').value,'我的原文');
    x.files.海岛.entries[0].disable=false;
    await x.click('save-skill');
    const skill=x.prefs().skills[0];
    assert.equal(skill.name,'我的能力');
    assert.equal(skill.original,'我的原文');
    assert.equal(skill.sourceId,sourceId('海岛',0));
    const copy=importSkills(defaults(),exportSkills(x.prefs(),[skill.id]),()=> 'another');
    assert.equal(copy.skills[0].sourceId,skill.sourceId);
    const owner='amin.effects',models=new Map([[owner,{...effects,schema:1}]]),path=[sha256HexSync('a')];
    const value=effects.launch(effects.empty(),skill,{...effects.activation(skill),user:'甲',target:'乙',scope:'范围'},'use');
    const graph=apply(emptyGraph('c'),path,owner,models,{type:'edit',value,head:-1});
    const {meta,raw}=encode(graph,'c',models), after=decode('c',meta,raw,models);
    assert.deepEqual(content(after,locate(after,path).head,owner,effects),value);
    await x.open();
    assert.ok(x.get('select-book-0').disabled);
    x.stop();
});

test('能力库 · 复读校验绑定、身份、标题、内容、关键词与开关，容量、重复和非法 sourceId 整批拒绝',async()=>{
    const x=await fixture();
    const book=await x.bookLibrary.read(key('海岛'));
    const selected=book.rows.slice(0,2);
    for (const action of [
        b=>b.token+='x', b=>b.name='其他', b=>b.rows[1].title='改名', b=>b.rows[1].text+='x',
        b=>b.rows[0].keys.push('词'), b=>b.rows[1].enabled=false, b=>b.rows.pop()&&b.rows.pop(),
        b=>b.rows.push(b.rows[0]), b=>b.rows[0].problem='无效', b=>b.rows[0].source='别处',
    ]) {
        const changed=structuredClone(book);
        action(changed);
        await assert.rejects(verifyBook({read:()=>changed},book,selected,()=>{}),/已变化/);
    }
    const skill=definition('s',selected[0]);
    assert.throws(()=>validateDefinition({...skill,sourceId:42}),/标识/);
    assert.ok(bookRows({skills:[skill]},selected)[0].block);
    assert.throws(()=>appendSkills(defaults(),[selected[0],selected[0]],'',()=> 's'),/未入库/);
    const full=Array.from({length:499},(_,i)=>({...definition('s'+i),name:'能力',original:'原文'}));
    assert.throws(()=>appendSkills({...defaults(),skills:full},selected,'',()=> 'new'),/500/);
    assert.equal(full.length,499);
    x.stop();
});
