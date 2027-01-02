import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { activate } from '../apps/linkage/index.js';
import { captureRange, describeRange, validateRangePresets } from '../apps/linkage/range-presets.js';

const status='amin.status', journal='amin.journal';
const fields=[
    {owner:status,key:'s1',title:'隐藏字段',value:'私人值'},
    {owner:status,key:'s2'}, {owner:journal,key:'j1'}, {owner:journal,key:'j2'},
    {owner:'amin.custom-user',key:'other'},
];
const base={
    name:'日常', fields, choices:fields.slice(0,3).map(f=>({...f,mode:'review'})), includeUser:true,
    options:{ origin:'app', delivery:'inline', action:'advanced', position:'after', scene:true, budget:true,
        limit:6000, via:{[status]:'world','amin.custom-user':'app'}, pinned:['s1',status,'amin.custom-user'],
        books:[{text:'世界书原文'}],secret:'临时密码' },
};
test('仅保存内置应用级统一意图，忽略混选、单项固定、扩展标识和运行时资料',()=>{
    const {item,mixed}=captureRange(base);
    assert.deepEqual(item.modes,{[status]:'review'});
    assert.deepEqual(mixed,['剧情档案']);
    assert.deepEqual(item.options.via,{[status]:'world'});
    assert.deepEqual(item.options.pinned,[status]);
    assert.doesNotMatch(JSON.stringify(item),/s1|s2|j1|custom-user|隐藏字段|私人值|世界书原文|临时密码/u);
    assert.match(describeRange(item,[]),/无可用项/u);
    assert.equal(validateRangePresets({items:[item]}),true);
    for (const limit of [1000,78000,1000000])
        assert.equal(validateRangePresets({items:[{...item,options:{...item.options,limit}}]}),true);
    assert.match(describeRange({...item,options:{...item.options,budget:false}},[]),/按连接上下文/u);
    const fresh=structuredClone(base);
    fresh.fields[1].applied=true;
    fresh.choices[0].mode='read';
    assert.equal(captureRange(fresh).item.modes[status],'read');
});

test('模板库双向严格校验，不接受连接、字段、自动授权、畸形参数、凭据或重复名称',()=>{
    const item=captureRange(base).item;
    for(const patch of [
        {name:''},{name:'\n不允许\n分行'}, {name:'Bearer xxxxx'}, {extra:'sk-'+'x'.repeat(20)},
        {extra:'https://host.example'}, {extra:'token'.repeat(500)}, {extra:'["amin.status","private-id"]'},
        {extra:'{"chatId":"private-id"}'}, {fields:[]},{rules:[]},{world:[]},
        {modes:{[status]:'auto'}},{modes:{'amin.private':'read'}},{modes:{[status]:'skip'}},
        {includeUser:'true'}, {options:{...item.options,pinned:['s1']}},{options:{...item.options,limit:999}},
        {options:{...item.options,limit:1000001}}, {options:{...item.options,via:{[status]:'__proto__'}}},
        {options:{...item.options,action:'prototype'}}, {options:{...item.options,position:'between'}},
        {options:{...item.options,secret:'不允许'}},
    ]) assert.throws(()=>validateRangePresets({items:[{...item,...patch}]}));
    assert.throws(()=>validateRangePresets({items:[item,item]}));
    assert.throws(()=>validateRangePresets({items:Array.from({length:31},(_,i)=>({...item,name:String(i)}))}));
    assert.throws(()=>validateRangePresets({items:[],chat:'不保存'}));
});

const dom=await import('jsdom').catch(error=>{if(error.code!=='ERR_MODULE_NOT_FOUND') throw error;});
const ui=dom?test:test.skip;
function account() {
    const state={value:null,version:'0',questions:[],allowed:true,writes:0};
    state.api={
        async read(){return structuredClone({value:state.value,version:state.version});},
        async write(value,version,signal){
            signal.throwIfAborted();
            assert.equal(version,state.version);
            validateRangePresets(value);
            state.value=structuredClone(value);
            state.version=String(++state.writes);
            return {version:state.version};
        },
        async confirm(q){state.questions.push(q);return state.allowed;},
    };
    return state;
}
async function editor(t,shared,key) {
    const win=new dom.JSDOM('<main></main>').window;
    const root=win.document.querySelector('main');
    const controller=new AbortController();
    const target=(id,title='同名')=>({id:key+id,title,kind:'text',value:'聊天私有值'+key});
    const store={version:0,value:null},sent=[];
    const ctx={signal:controller.signal, assertActive(){controller.signal.throwIfAborted();},
        preferences:{read:()=>store,write:async value=>{store.value=value;store.version++;}},
        rangePresets:shared.api,
        batch:{open:async()=>({
            owners:[{id:status,name:'状态',targets:[target('余额'),target('地点')]},
                {id:journal,name:'档案',targets:[target('笔记'),target('任务')]}],
            label:key,version:1,assertActive(){},async verify(){},
            statusRules:()=>({version:1,rows:[{范围:'通用',标题:'状态规则',要求:'不入模板的状态规则'}]}),
        })},
        host:{timeline:()=>[{floor:2,text:'聊天正文'+key,candidate:'1'}],
            listSources:async()=>[{id:'隐私条目',title:'资料',text:'世界书正文',source:'私人书名'}],
            async generate(text){sent.push(text);return '{"events":[]}';}},
    };
    const release=activate(ctx).mount(root);
    t.after(()=>{controller.abort();release();win.close();});
    const get=id=>root.querySelector('[data-testid="link-'+id+'"]');
    const click=async id=>{assert.ok(get(id),id);get(id).click();await tick();};
    const set=(id,value)=>{get(id).value=value;get(id).dispatchEvent(new win.Event('change'));};
    await click('start');
    return {get,click,set,sent,store,controller};
}

ui('同账号跨聊天预览和复制，不凭同名猜字段，不带原件、状态规则、提示或授权',async t=>{
    const shared=account(),a=await editor(t,shared,'甲聊天');
    await a.click('all');
    a.set('field-3','read');
    await a.click('status-load');
    await a.click('status-include');
    await a.click('load-world');
    await a.click('book-0');
    a.get('extra').value='仅在原聊天使用';
    a.set('position','after');
    a.set('action','continuity');
    await a.click('input');
    await a.click('limit-enabled');
    a.get('limit').value='3400';
    await a.click('scene');
    await a.click('pin-1');
    await a.click('pin-app-0');
    a.set('via-1','world');
    a.get('range-name').value='范围一';
    await a.click('range-save');
    assert.equal(shared.writes,1,a.get('notice').textContent);
    assert.match(shared.questions[0].preview,/混选已排除.*剧情档案/u);
    assert.doesNotMatch(JSON.stringify(shared.value),/甲聊天|余额|仅在原聊天|私人书名|隐私条目|状态规则|同名|聊天私有值|世界书正文/u);
    assert.equal(a.store.version,0);
    await a.click('template');
    assert.ok(a.store.value.manual.fields[0].key.includes('甲聊天'));
    const b=await editor(t,shared,'乙聊天');
    await b.click('range-load');
    assert.match(b.get('range-preview').textContent,/状态面板.*本聊天可选 2 项/u);
    assert.equal(b.get('field-0').value,'skip');
    shared.allowed=false;
    await b.click('range-apply');
    assert.equal(b.get('field-0').value,'skip');
    shared.allowed=true;
    await b.click('range-apply');
    assert.equal(b.get('field-0').value,'review',b.get('notice').textContent);
    assert.equal(b.get('field-1').value,'review');
    assert.equal(b.get('field-2').value,'skip');
    assert.equal(b.get('field-3').value,'skip');
    assert.equal(b.get('position').value,'after');
    assert.equal(b.get('action').value,'continuity');
    assert.equal(b.get('limit').value,'3400');
    assert.ok(b.get('scene').checked && b.get('input').checked && b.get('pin-app-0').checked);
    assert.equal(b.get('via-1').value,'world');
    assert.equal(b.get('pin-1').checked,false);
    assert.equal(b.get('status-include').checked,false);
    assert.equal(b.get('extra').value,'');
    assert.equal(b.store.version,0);
    assert.equal(b.sent.length,0);
    await b.click('preview');
    assert.match(b.get('prompt').textContent,/乙聊天/u);
    assert.doesNotMatch(b.get('prompt').textContent,/甲聊天|状态规则|世界书正文/u);
    await b.click('automatic');
    await b.click('start');
    assert.equal(b.get('ranges'),null);
    assert.equal(b.get('field-0').value,'skip');
});

ui('手写提示必须主动勾选和核对，跨窗口修改拒绝覆盖，可另存、删除与取消',async t=>{
    const shared=account(),a=await editor(t,shared,'甲');
    await a.click('all');
    await a.click('range-include');
    a.get('range-extra').value='仅核对原文明示的开支。';
    a.get('range-name').value='第一份';
    shared.allowed=false;
    await a.click('range-save');
    assert.match(shared.questions[0].preview,/仅核对原文明示的开支/u);
    assert.equal(shared.writes,0);
    shared.allowed=true;
    await a.click('range-save');
    const b=await editor(t,shared,'乙');
    await b.click('range-load');
    await b.click('range-apply');
    assert.equal(b.get('extra').value,'仅核对原文明示的开支。');
    a.get('range-name').value='第二份';
    await a.click('range-save');
    assert.equal(shared.value.items.length,2);
    assert.equal(shared.value.items[1].extra,undefined);
    await b.click('range-delete');
    assert.match(b.get('notice').textContent,/模板库已变化/u);
    assert.equal(shared.value.items.length,2);
    await b.click('range-load');
    b.set('range-select','1');
    await b.click('range-delete');
    assert.deepEqual(shared.value.items.map(x=>x.name),['第一份']);
    b.get('range-name').value='第一份';
    await b.click('range-save');
    assert.ok(shared.questions.at(-1).dangerous);
    assert.equal(shared.value.items[0].extra,undefined);
    shared.value.items[0].secret='不展示';
    await b.click('range-load');
    assert.match(b.get('notice').textContent,/只能包含/u);
});

ui('在确认模板时离开手动页会中止写入，未授权的回调不能落到下一页',async t=>{
    const shared=account(),e=await editor(t,shared,'甲');
    const wait=Promise.withResolvers();
    let caller;
    shared.api.confirm=({signal})=>{caller=signal;return wait.promise;};
    e.get('range-name').value='中止';
    await e.click('range-save');
    assert.equal(caller.aborted,false);
    await e.click('automatic');
    assert.equal(caller.aborted,true);
    wait.resolve(true);
    await tick();
    assert.equal(shared.writes,0);
    assert.equal(e.store.version,0);
    assert.equal(e.sent.length,0);
});
