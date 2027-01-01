import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { activate } from '../apps/linkage/index.js';
import { evaluate, fieldsOf, selectedActions } from '../apps/linkage/analysis.js';
import { planRequest } from '../apps/linkage/selection.js';
import { transaction } from '../services/progress/batch.js';
import * as scene from '../apps/scene/model.js';
import * as inventory from '../apps/inventory/model.js';
import * as journal from '../apps/journal/model.js';

const S='amin.scene', J='amin.journal', I='amin.inventory';
const quote='我花了30元买了一张船票，10分钟后抵达码头，拿到了写着三号仓库的纸条。';
const source={ floor:2, candidate:'b', revision:'rev', reply:quote, user:'' };
const f=(owner,id,title,value,mode='read')=>({
    owner,id,title,value,mode,key:JSON.stringify([owner,id]),name:owner,kind:'text',
});
const person=f('amin.people','1','小云 · 爱好','观星','review');
const book={kind:'world',id:'q',title:'码头',text:'在河边',source:'港口'};
const preset={name:'测试',blocks:[{type:'text',enabled:true},{type:'books',enabled:true}]};

test('本楼选材 · 仅按许可令当前场景标题匹配，只读可固定，未选与已处理内容不得复活',()=>{
    const list=[person,f(S,'platform:people','车站 · 确认在场','阿林、明月'),
        f('amin.people','2','阿林 · 衣着','蓝衫'), f('amin.people','3','小林 · 穿戴','雨鞋'),
        f(J,'x:body','线索 · 别处','花瓣'),f('amin.private','5','未选','隐私'),
        {...f('amin.private','6','已处理','不复发'),applied:true}];
    const plan=planRequest(source,list,list.slice(0,5),{scene:true,pinned:[J,'amin.private']});
    assert.deepEqual(plan.issues,[]);
    assert.deepEqual(plan.fields.map(r=>r.id),['1','platform:people','2','x:body']);
    assert.match(plan.report[2].reason,/阿林/);
    assert.match(plan.report[3].reason,/未匹配/);
    assert.match(plan.report[4].reason,/固定/);
    assert.match(plan.report[6].reason,/已处理/);
    assert.doesNotMatch(plan.prompt,/隐私|不复发|雨鞋/);
    assert.ok(planRequest(source,list,list,{scene:true}).issues.length);
    assert.equal(planRequest(source,list,[person,list[3]],{scene:true}).fields.length,2);
});

test('本楼选材 · 按实际序列化字符计费，不截断必选，外部来源只提供一次，规则可后置',()=>{
    const large=f('a','x','长项','海'.repeat(1400));
    const list=[large,person,...Array.from({length:11},(_,i)=>f('a','i'+i,'标题','短'))];
    const options={budget:true,limit:2100,via:{[person.owner]:'world'},world:[book],
        delivery:'preset',preset,position:'after',action:'advanced'};
    const p=planRequest(source,list,list,options);
    assert.deepEqual(p.issues,[]);
    assert.match(p.report[0].reason,/超出/);
    assert.ok(p.prompt.startsWith(p.data));
    assert.doesNotMatch(p.prompt,/观星|在河边/);
    assert.match(p.materials.books,/在河边/);
    assert.match(p.rules,/独立事件拆分/);
    assert.equal(p.total,p.prompt.length+p.materials.books.length);
    assert.equal(p.total,p.overhead+p.report.reduce((n,r)=>n+r.chars,0));
    assert.equal(p.fields[0].key,person.key);
    assert.match(planRequest(source,list,list,{...options,pinned:[large.key]}).issues.join(),/不能截断/);
    assert.match(planRequest(source,list,list,{...options,world:[]}).issues.join(),/选取/);
    assert.match(planRequest(source,list,list,{origin:'preset'}).issues.join(),/预设/);
    assert.match(planRequest(source,list,list,{...options,preset:{blocks:[]}}).issues.join(),/世界书块/);
    assert.doesNotMatch(planRequest(source,list,list,{origin:'preset',preset}).prompt,/观星/);
});

test('本楼选材 · 剧情档案按稳定标识去重，重名的其他档案不受影响',()=>{
    for(const id of ['x:progress','x:body']){
        const list=[person,f(J,id,'同名','内容')];
        const refs=['x','y'].map(ref=>({owner:J,ref,title:'同名',text:'附注'+ref}));
        const plan=planRequest(source,list,list,{references:[...refs,refs[1]]});
        assert.deepEqual(JSON.parse(plan.data).readOnly,[{title:'同名',text:'附注y'}]);
        assert.deepEqual(plan.report.slice(-3).map(r=>r.keep),[false,true,false]);
    }
});

function fixture(background=false){
    const port=scene.place('pier','码头'), station=scene.place('station','车站');
    const entries=new Map([
        [S,{model:scene,value:{...scene.empty(),current:'station',clock:500,places:[station,port]}}],
        [J,{model:journal,value:journal.empty()}],
        [I,{model:inventory,value:inventory.transact(inventory.empty(),{type:'account',id:'w',
            amount:'100.00',data:{owner:'我',name:'钱包',unit:'元'}})}],
    ]);
    const saved=[];
    const frame={ entries,key:'chat',head:2,receipts:new Map(),check(){},async verify(){},
        cite(at,text){assert.equal(quote.slice(at,at+text.length),text);return {floor:2,candidate:'b',revision:'rev'};},
        async submit(data){saved.push(data);return true;} };
    const tx=transaction({source:'amin.linkage',frame,prefs:()=>({}),background,
        list:[...entries.keys()].map(id=>({id,name:id})),assertActive(){}});
    return {tx,saved};
}
const commands=[
    {id:'scene:advance',after:'10'},
    {id:'scene:enter',after:'码头'},
    {id:'station:description',after:'已离开'},
    {id:'w.balance',purchase:{item:'船票',amount:'30',quantity:1}},
    {id:'add-clue',entry:{title:'纸条',body:'三号仓库'}},
];
function evaluateChanges(tx,items){
    const catalogue=fieldsOf(tx);
    const fields=items.map(({id})=>({...catalogue.find(f=>f.id===id),mode:'review'}));
    const changes=items.map(({id,...change},i)=>({field:'F'+(i+1),...change}));
    const event={quote,reason:'购票并抵达',changes};
    return evaluate(JSON.stringify({events:[event]}),source,fields,tx);
}
test('本楼联动 · 同一批核对交易、先改原场景再切换并推进、按原句登记线索',async()=>{
    const {tx,saved}=fixture();
    const events=evaluateChanges(tx,commands);
    const chosen=selectedActions(events);
    assert.deepEqual(chosen.balances,['70.00']);
    assert.equal(saved.length,0);
    await tx.commit(chosen.commands);
    assert.equal(saved.length,1);
    const {values}=saved[0];
    assert.equal(values[S].clock,510);
    assert.equal(values[S].places[0].description,'已离开');
    assert.equal(values[S].current,'pier');
    assert.equal(values[I].accounts[0].balance,7000);
    assert.equal(values[I].items[0].name,'船票');
    assert.equal(values[J].records[0].kind,'clue');
    assert.deepEqual(values[J].records[0].source,[{floor:2,candidate:'b',revision:'rev'}]);
    assert.equal(fieldsOf(fixture(true).tx).some(f=>f.manualOnly),false);
});
test('本楼联动 · 时间倒退、伪造来源或开关、错误目的地与同类重复新增整笔拒绝',async()=>{
    const {tx,saved}=fixture();
    for(const change of [
        {id:'scene:advance',after:'-10'},{id:'scene:enter',after:'客栈'},
        {id:'add-task',entry:{title:'测试',body:'内容',share:true}},
        {id:'add-task',entry:{title:'测试',body:'内容',source:[]}},
    ]) assert.throws(()=>evaluateChanges(tx,[commands[3],change]));
    assert.throws(()=>evaluateChanges(tx,[commands[4],commands[4]]));
    assert.equal(saved.length,0);
    const task=evaluateChanges(tx,[{id:'add-task',entry:{title:'纸条',body:'查看三号仓库'}}]);
    await tx.commit(selectedActions(task).commands);
    assert.equal(saved[0].values[J].records[0].progress,0);
});

const dom=await import('jsdom').catch(error=>{if(error.code!=='ERR_MODULE_NOT_FOUND') throw error;});
const ui=dom?test:test.skip;
async function editor(commit){
    const win=new dom.JSDOM('<main></main>').window, root=win.document.querySelector('main');
    const log=[],sent=[],prefs={version:0,value:null};
    const ctx={assertActive(){},signal:new AbortController().signal,
        preferences:{read:()=>prefs,async write(value){prefs.value=value;}},
        batch:{open:async()=>({owners:[{id:person.owner,name:'人物',targets:[person]}],
            assertActive(){},verify(){},validate(){},commit,label:'当前回复',version:1})},
        host:{timeline:()=>[{...source,text:quote}],analysisPreset:()=>preset,
            async listSources(kind,ids){log.push([kind,ids]);return [{...book}];},
            async generate(prompt,options){await options.verify();sent.push([prompt,options.materials]);return '{"events":[]}';}},
    };
    const get=id=>root.querySelector('[data-testid="link-'+id+'"]');
    const click=async id=>{get(id).click();await tick();};
    const set=(id,value)=>{get(id).value=value;get(id).dispatchEvent(new win.Event('change'));};
    const unmount=activate(ctx).mount(root);
    await click('start');
    await click('all');
    return {ctx,log,sent,prefs,get,click,set,close(){unmount();win.close();}};
}
ui('手动核对 UI · 按次取书，按所选 ID 复检，预览、复制与独立世界书块一致',async t=>{
    const e=await editor(); t.after(()=>e.close());
    const {click,get,set,log,sent}=e;
    assert.equal(log.length,0);
    set('origin','world'); set('delivery','preset'); set('position','after');
    await click('analyze');
    assert.equal(sent.length,0);
    await click('load-world');
    assert.equal(log.length,1);
    await click('book-0');
    await click('preview');
    assert.match(get('prompt').textContent,/在河边/);
    assert.doesNotMatch(get('prompt').textContent,/观星/);
    await click('copy-rules');
    assert.match(get('copy-text').value,/AminOS/);
    await click('analyze');
    assert.equal(sent.length,1);
    assert.doesNotMatch(sent[0][0],/在河边|观星/);
    assert.match(sent[0][1].books,/在河边/);
    assert.ok(log.slice(1).every(([kind,ids])=>kind==='world'&&ids?.length===1&&ids[0]===book.id));
});
ui('手动核对 UI · 世界书变化停止，模板只存偏好，自动分析不沿用手动选项',async t=>{
    const e=await editor(); t.after(()=>e.close());
    const {ctx,click,set,get,sent,prefs}=e;
    await click('load-world-global'); await click('book-0');
    ctx.host.listSources=async()=>[{...book,text:'替换'}];
    await click('analyze');
    assert.equal(sent.length,0);
    assert.match(get('notice').textContent,/变化/);
    await click('pin-0'); set('position','after'); set('action','advanced');
    await click('template');
    assert.deepEqual(prefs.value.manual.options.pinned,[person.key]);
    assert.doesNotMatch(JSON.stringify(prefs),/替换|在河边|观星|纸条/);
    await click('start');
    assert.equal(get('action').value,'advanced');
    assert.equal(get('position').value,'after');
    await click('automatic'); await click('start');
    assert.equal(get('options'),null);
    assert.equal(get('field-0').value,'skip');
});
ui('手动核对 UI · 粘贴结果的最终确认期间撤掉世界书，仍阻止写入',async t=>{
    let committed=false,confirmed=false;
    const e=await editor(async (commands,label,{verify})=>{
        confirmed=true;
        e.ctx.host.listSources=async()=>[];
        await verify();
        committed=true;
        return true;
    });
    t.after(()=>e.close());
    const {click,get,sent}=e;
    await click('load-world'); await click('book-0');
    const pasted=get('json');
    pasted.value=JSON.stringify({events:[{quote,reason:'测试',changes:[{field:'F1',after:'船票'}]}]});
    pasted.oninput();
    await click('paste');
    assert.ok(get('review'));
    await click('save');
    assert.ok(confirmed);
    assert.equal(committed,false);
    assert.equal(sent.length,0);
    assert.match(get('notice').textContent,/变化或停用/);
});
