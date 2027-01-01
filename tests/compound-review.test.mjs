// Real openSession → progress frame → transaction → graph. The replaceable
// parts are the chat, app editors and durable storage, never the commit logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openSession } from '../core/session.js';
import { checkCommit, emptyRecord } from '../core/storage.js';
import { createDirectory } from '../core/directory.js';
import { catalog, contracts } from '../catalog.js';
import { selection } from '../host/selection.js';
import { emptyGraph, applyBatch, apply, locate, encode, decode, content, receipts } from '../services/progress/model.js';
import { exportPoint } from '../services/progress/history.js';
import * as atlas from '../apps/map/model.js';
import { harbor } from '../apps/map/sample.js';
import { travelCommands } from '../apps/map/panels.js';
import * as scene from '../apps/scene/model.js';
import * as status from '../apps/status/model.js';
import * as dice from '../apps/dice/model.js';

const M = 'amin.map', T = 'amin.scene', S = 'amin.status', D = 'amin.dice', L = 'amin.linkage';
const key = 'compound-review', clone = structuredClone;
const models = new Map([[M,atlas],[T,scene],[S,status],[D,dice]].map(([k,v]) => [k,{...v,schema:1}]));
const money = n => ({ groups: [{ id: 'funds', title: '财产', fields: [
    { id: 'coins', type: 'number', name: '余额', value: String(n) },
] }] });
class Element {
    constructor() {
        this.ownerDocument = { createElement: () => new Element() };
        this.children = []; this.dataset = {}; this.classList = { toggle() {} };
    }
    append(node) { this.children.push(node); }
    replaceChildren() { this.children = []; }
    remove() {}
    setAttribute() {}
    contains(n) { return this === n || this.children.some(e => e.contains(n)); }
    find(id) {
        if (this.dataset.testid === 'progress-' + id) return this;
        for (const e of this.children) { const hit = e.find(id); if (hit) return hit; }
    }
}
function initial() {
    let n = 0;
    const map = harbor(() => String(++n)), world = scene.empty();
    const tower = scene.place('tower','钟楼');
    world.places.push(tower); world.current=tower.id; world.clock=0;
    world.events.push({ id:'event', place:tower.id, delay:5, note:'到期', enabled:true });
    const data = {[M]:map,[T]:world,[S]:money(100),[D]:dice.empty()};
    const graph = applyBatch(emptyGraph(key), [], models, { head:-1, values:data, label:'起点' });
    const { raw,meta } = encode(graph,key,models);
    const record = {...emptyRecord(key), token:'seed', revision:1,progress:meta};
    for (const id of [...models.keys(),L]) record.apps[id]={instance:id,enabled:true};
    return { raw,record,commits:0 };
}
async function open(db = initial()) {
    const life = new AbortController(), editors = {}, drafts = new Map(), hooks = {};
    const row = {name:'旅人',mes:'出发',swipe_id:0,swipes:['出发','留在原地']};
    const ctx = { chat:[row] };
    const scope = { key,label:'演练',context:()=>ctx,assertActive(){life.signal.throwIfAborted();} };
    const directory = createDirectory(catalog.map(pkg => {
        const id = pkg.manifest.id;
        return {...pkg,load:async()=>({
            activate: sdk => ({mount(){editors[id]=sdk;}}),
            mountEditor(node,options){editors[id]=options;},
        })};
    }),contracts);
    const storage = {
        load:async()=>clone(db.record),raw:async()=>clone(db.record),rawProgress:async()=>db.raw,
        async commit(previous,next,guard,signal,attachment) {
            guard();
            await hooks.beforeWrite?.();
            checkCommit(previous,next,db.record);
            guard();
            if(attachment) { assert.equal(attachment.previous,db.raw); db.raw=attachment.raw; }
            db.record=clone(next);db.commits++;
            await hooks.beforeAck?.();
        },
    };
    const session = await openSession({scope,directory,storage,contracts,drafts,signal:life.signal,
        confirm:async p=>hooks.confirm ? hooks.confirm(p) : true,report(){},changed(){},committed(){}});
    const mounted = new Map();
    const mount = async id => {
        // Reopening a given app replaces its previous desktop window.
        mounted.get(id)?.();
        delete editors[id];
        const root = new Element();
        const dispose = await session.mount(id,root);
        mounted.set(id,dispose);
        assert.ok(editors[id],root.find('blocked')?.textContent);
        return {root,editor:editors[id],dispose};
    };
    const tx = async id => (await mount(id)).editor.batch.open();
    const graph = ()=>decode(key,db.record.progress,db.raw,models);
    const tokens = ()=>selection(scope).tokens;
    const head = ()=>locate(graph(),tokens()).head;
    const read = id=>content(graph(),head(),id,models.get(id));
    function swipe(i){row.swipe_id=i;row.mes=row.swipes[i];}
    async function click(id,button) {
        const {root}=await mount(id);
        const b=root.find(button);
        assert.ok(b && !b.disabled && !b.hidden, button);
        b.onclick();
        for(let i=0;i<50 && root.find('state').textContent==='处理中…';i++)await new Promise(r=>setImmediate(r));
        assert.ok(!root.find('notice').textContent.includes('失败'),root.find('notice').textContent);
    }
    return {db,scope,hooks,tx,swipe,mount,graph,read,tokens,head,click,session,drafts,life};
}
test('同一候选不能从楼内和桌面开启两个可写编辑器，关闭后可接着编辑原草稿',async()=>{
    const h=await open();
    const first=await h.mount(S);
    first.editor.change(money(73));
    const other = new Element();
    const close = await h.session.mount(S, other, { inline:true, floor:{index:0,assertActive(){}} });
    assert.match(other.find('blocked')?.textContent ?? '',/另一处编辑/);
    assert.ok(h.session.snapshot().apps.find(a=>a.id===S).draft);
    assert.equal(other.find('save'),undefined);
    close();
    first.dispose();
    const next=await h.mount(S);
    assert.deepEqual(next.editor.value,money(73));
    assert.equal(h.db.commits,0);
    h.life.abort();
});
function trip(h) {
    const map=h.read(M),to=atlas.destinations(map).find(o=>o.name==='东港');
    const route=atlas.routes(map,to.id)[0],minutes=atlas.estimate(route,atlas.speedKmh(map.travel));
    return { to,minutes,commands:travelCommands(map,route,to,'',minutes,'') };
}
function debit(tx,after='70',batch='ride') {
    const target=tx.owners.find(o=>o.id===S).targets[0];
    return {owner:S,method:'applyTarget',arg:{id:target.id,before:target.value,after,batch}};
}
function settle(tx,after='70',id='ride') {
    return [debit(tx,after,id),{owner:T,method:'advance',arg:{minutes:10,reason:'乘车'}},
        {owner:D,method:'receipt',arg:{id,name:'乘车',lines:['支付车费'],rollId:null,createdAt:Date.now()}}];
}
test('真实会话 · 联合旅行和结算分别绑定候选，重开后逐批撤销，无重复回执',async()=>{
    const h=await open(), original=h.read(M),{to,minutes,commands}=trip(h);
    const tx=await h.tx(M);
    assert.equal(await tx.commit(commands,'出发'),true);
    assert.equal(h.read(M).current,to.id);
    assert.equal(h.read(T).clock,minutes);
    assert.deepEqual(scene.due(h.read(T)).map(e=>e.note),['到期']);
    h.swipe(1);
    assert.deepEqual(h.read(M),original);assert.equal(h.read(T).clock,0);
    const d=await h.tx(D);
    assert.equal(await d.commit(settle(d),'结算'),true);
    assert.deepEqual(h.read(S),money(70));assert.equal(h.read(T).clock,10);
    assert.equal(h.read(D).actions.length,1);
    const replay=await h.tx(D);
    await assert.rejects(replay.commit(settle(replay,'40')),/已结算/);
    assert.equal(h.db.commits,2);
    const re=await open(h.db);
    await re.click(T,'undo');
    assert.deepEqual(re.read(M),original);assert.equal(re.read(T).clock,0);
    re.swipe(1);assert.deepEqual(re.read(S),money(70));
    await re.click(S,'undo');
    assert.deepEqual(re.read(S),money(100));assert.equal(re.read(T).clock,0);
    assert.equal(re.read(D).actions.length,0);
});
test('真实会话 · 跨窗口迟到、提交前改候选和确认期间出现未存草稿均不允许覆盖',async()=>{
    for(const kind of ['other-window','swipe','draft','disabled']){
        const h=await open(), tx=await h.tx(D), before=h.db.raw;
        const {editor}=await h.mount(S);
        h.hooks.confirm=async()=>{
            if(kind==='other-window'){
                const other=await open(h.db), change=await other.tx(L);
                assert.equal(await change.commit([debit(change,'85')]),true);
            }
            if(kind==='swipe')h.swipe(1);
            if(kind==='draft')editor.change(money(1));
            if(kind==='disabled')await h.session.manage(T,'disable');
            return true;
        };
        await assert.rejects(tx.commit(settle(tx)),e=>['DIRTY','CONFLICT','EXPIRED'].includes(e.code),kind);
        assert.equal(h.read(D).actions.length,0);
        assert.equal(h.read(T).clock,0);
        if(kind==='other-window')assert.deepEqual(h.read(S),money(85));
        else assert.equal(h.db.raw,before);
    }
});
test('真实会话 · 提交前和实际落盘后故障区分，整组提交只记一次',async()=>{
    for(const kind of ['before','ack','mismatch-body','mismatch-token']){
        const h=await open(), tx=await h.tx(D), cmds=settle(tx), previous=h.db.raw;
        if(kind==='before')h.hooks.beforeWrite=()=>{throw Error('拒绝写入');};
        else h.hooks.beforeAck=()=>{
            if(kind==='mismatch-body')h.db.raw=previous;
            if(kind==='mismatch-token')h.db.record.token='another-write';
            throw Error('丢失回执');
        };
        if(kind==='ack'){
            assert.equal(await tx.commit(cmds),true);
            await assert.rejects(tx.commit(cmds),{code:'EXPIRED'});
            assert.equal(h.read(D).actions.length,1);
            assert.equal(h.read(T).clock,10);
            assert.deepEqual(h.read(S),money(70));
        }else await assert.rejects(tx.commit(cmds),/拒绝写入|丢失回执/);
        assert.equal(h.db.commits,kind==='before'?0:1);
        if(kind==='before')assert.equal(h.db.raw,previous);
    }
});

function pin(h,title='离站'){
    return apply(h.graph(),h.tokens(),S,models,{type:'pin',head:h.head(),title});
}
function replace(db,graph) {
    const {raw,meta}=encode(graph,key,models);
    db.raw=raw;db.record.progress=meta;
}
async function analysed(){
    const h=await open(),tx=await h.tx(L),cmd=debit(tx);
    assert.equal(await tx.commit([cmd],'扣费'),true);
    const pinned=pin(h), file=exportPoint(pinned,pinned.pins[0].id,key,models);
    const id=cmd.arg.id;
    assert.ok((await h.tx(L)).applied(S,id));
    assert.ok(receipts(pinned,h.head()).get(S)?.size);
    return {h,file,id};
}
test('真实会话 · 本楼联动回执跟随单份存档读取、撤销和重启，候选各自独立',async()=>{
    const {h,file,id}=await analysed();
    const duplicate=await h.tx(L);
    await assert.rejects(duplicate.commit([debit(duplicate,'40')]),{code:'REPLAY'});
    h.swipe(1);assert.equal((await h.tx(L)).applied(S,id),false);h.swipe(0);
    await h.click(S,'undo');assert.deepEqual(h.read(S),money(100));
    assert.equal((await h.tx(L)).applied(S,id),false);
    await h.session.restoreProgress(new Blob([JSON.stringify(file)]));
    assert.deepEqual(h.read(S),money(100));
    await h.click(S,'load-0');
    assert.deepEqual(h.read(S),money(70));
    const reopened=await open(h.db);
    assert.ok((await reopened.tx(L)).applied(S,id));
    await reopened.click(S,'undo');
    assert.equal((await reopened.tx(L)).applied(S,id),false);
});
test('真实会话 · 收纳时资料恰与根节点相同，也必须保留该候选的联动回执',async()=>{
    const {file,id}=await analysed();
    const db=initial(),g=decode(key,db.record.progress,db.raw,models);
    replace(db,apply(g,[],S,models,{type:'edit',value:money(70),head:0}));
    const h=await open(db);
    const {editor}=await h.mount(S);editor.change(money(90));assert.ok(await editor.save());
    await h.session.restoreProgress(new Blob([JSON.stringify(file)]));
    assert.deepEqual(h.read(S),money(90));
    await h.click(S,'load-0');
    assert.deepEqual(h.read(S),money(70));
    assert.ok((await h.tx(L)).applied(S,id),'金额已恢复但丢失去重回执，下一次可再次扣费');
});
test('真实会话 · 彻底清除只去掉批次中该应用的内容，读旧名称和重装不复活',async()=>{
    const h=await open(),d=await h.tx(D);
    await d.commit(settle(d),'测试专属扣费');
    replace(h.db,pin(h));
    const re=await open(h.db);
    await re.session.manage(S,'uninstall');
    await re.session.manage(S,'clear');
    assert.ok(!re.db.raw.includes('测试专属扣费'));
    assert.ok(!re.graph().values.some(v=>v?.owner===S));
    assert.equal(re.graph().owners[S],undefined);
    await re.session.manage(S,'install');
    await re.click(T,'undo');
    assert.deepEqual(re.read(S),status.empty());assert.equal(re.read(T).clock,0);
    await re.click(T,'load-0');
    assert.deepEqual(re.read(S),status.empty());assert.equal(re.read(T).clock,10);
    assert.equal(re.read(D).actions.length,1);
});
test('真实会话 · 同值读档只切换回执，撤销后还原无回执版本',async()=>{
    const {h,id}=await analysed();
    replace(h.db,pin(h));
    const re=await open(h.db);
    await re.click(S,'undo');
    const {editor}=await re.mount(S);
    editor.change(money(70));assert.ok(await editor.save());
    assert.equal((await re.tx(L)).applied(S,id),false);
    await re.click(S,'load-0');
    assert.ok((await re.tx(L)).applied(S,id));
    await re.click(S,'undo');
    assert.equal((await re.tx(L)).applied(S,id),false);
    assert.deepEqual(re.read(S),money(70));
});
test('真实会话 · 同文候选有不同生成时间，收纳等额快照不混淆回执',async()=>{
    const h=await open(), row=h.scope.context().chat[0];
    row.swipes=['出发','出发'];row.swipe_info=[{gen_started:1},{gen_started:2}];
    const tx=await h.tx(L),cmd=debit(tx),id=cmd.arg.id;
    assert.ok(await tx.commit([cmd]));
    const pinned=pin(h),file=exportPoint(pinned,pinned.pins[0].id,key,models);
    h.swipe(1);
    const other=await h.tx(L);
    assert.equal(other.applied(S,id),false);
    assert.ok(await other.commit([debit(other)]));
    await h.session.restoreProgress(new Blob([JSON.stringify(file)]));
    assert.ok((await h.tx(L)).applied(S,id));
    await h.click(S,'load-0');
    assert.deepEqual(h.read(S),money(70));
    assert.equal((await h.tx(L)).applied(S,id),false);
    await h.click(S,'undo');
    assert.ok((await h.tx(L)).applied(S,id));
    h.swipe(0);assert.ok((await h.tx(L)).applied(S,id));
});
test('真实会话 · 清除后，已收纳单档不保留被清应用的回执和资料',async()=>{
    const {h,file,id}=await analysed();
    await h.click(S,'undo');
    await h.session.restoreProgress(new Blob([JSON.stringify(file)]));
    await h.session.manage(S,'uninstall');
    await h.session.manage(S,'clear');
    await h.session.manage(S,'install');
    const re=await open(h.db);
    for(const change of re.graph().changes){
        assert.equal(change.refs[S],undefined);
        assert.equal(change.claims?.[S],undefined);
    }
    assert.deepEqual(re.read(S),status.empty());
    assert.equal((await re.tx(L)).applied(S,id),false);
});
test('真实会话 · 结算落盘与回执丢失之间另一窗口写入旅行，重开撤销最后一次修改',async()=>{
    const h=await open(),tx=await h.tx(D),original=h.read(M);
    h.hooks.beforeAck=async()=>{
        const other=await open(h.db),move=await other.tx(M);
        assert.ok(await move.commit(trip(other).commands));
        throw Error('回执已丢失');
    };
    await assert.rejects(tx.commit(settle(tx)),/回执已丢失/);
    assert.equal(h.db.commits,2);
    const re=await open(h.db);
    const arrived=re.read(M),minutes=re.read(T).clock;
    assert.notDeepEqual(arrived,original);
    assert.equal(re.read(D).actions.length,1);
    await re.click(M,'undo');
    assert.deepEqual(re.read(M),original);assert.equal(re.read(T).clock,10);
    assert.deepEqual(re.read(S),money(70));
    // An undo appends a revision, so undoing that revision restores the trip.
    await re.click(D,'undo');
    assert.deepEqual(re.read(M),arrived);assert.equal(re.read(T).clock,minutes);
    assert.equal(re.read(D).actions.length,1);
});
test('真实会话 · 确认已接受、存储写锁刚放行前切候选或留下草稿，整组停止',async()=>{
    for(const kind of ['swipe','draft','exit']){
        const h=await open(),tx=await h.tx(D),before=h.db.raw;
        const {editor}=await h.mount(S);
        h.hooks.beforeWrite=()=>{
            if(kind==='swipe')h.swipe(1);
            if(kind==='draft')editor.change(money(2));
            if(kind==='exit')h.life.abort();
        };
        await assert.rejects(tx.commit(settle(tx)),err=>
            ['EXPIRED','DIRTY','CONFLICT'].includes(err.code)||err.name==='AbortError',kind);
        assert.equal(h.db.commits,0);assert.equal(h.db.raw,before);
    }
});
