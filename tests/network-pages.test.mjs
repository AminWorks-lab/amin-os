import test from 'node:test';
import assert from 'node:assert/strict';
import { pages } from '../ui/pages.js';
import { mountEditor as info } from '../apps/information/index.js';
import { blank as panel, field, publish } from '../apps/information/model.js';
import { mountEditor as org } from '../apps/organizations/index.js';
import { blank as entry } from '../apps/organizations/model.js';
import { mountEditor as rel } from '../apps/relationships/index.js';
import { empty, edge } from '../apps/relationships/model.js';

const dom=await import('jsdom').catch(e=>{if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;});
const ui=dom?test:test.skip;
function fixture(t,app,mount,value,extra={}) {
    const win=new dom.JSDOM('<main></main>').window,root=win.document.querySelector('main');
    const memory=new Map(),controller=new AbortController(),writes=[],errors=[];
    let release,n=0;
    const render=options=>{
        release?.();
        release=mount(root,{value,saved:structuredClone(value),signal:controller.signal,draftScope:{key:'floor-A'},
            host:{generate(){assert.fail('No automatic request');}},newId:()=>app+(++n),
            change(next){writes.push(structuredClone(next));},confirm:async()=>true,
            pages:(node,config)=>pages(node,config,memory),notice:(message,bad)=>{if(bad)errors.push(message);},
            ...extra,...options});
    };
    render();
    t.after(()=>{controller.abort();release?.();win.close();});
    const get=id=>root.querySelector('[data-testid="'+app+'-'+id+'"]');
    const visible=id=>{const el=get(id);return !!el&&!el.closest('[hidden],[data-amin-offpage],details:not([open])');};
    const click=id=>get(id).onclick();
    const tab=key=>click('tab-'+key);
    function fill(id,text){const node=get(id);node.value=text;node.oninput();}
    return {get,visible,click,tab,render,fill,writes,errors,memory};
}

ui('资料分区 · 取材不破坏手写草稿，摘录确认后回到资料，生效另行操作',async t=>{
    const value={panels:[panel('p')]};
    const u=fixture(t,'information',info,value);
    assert.equal(u.visible('name'),true);
    assert.equal(u.visible('excerpt'),false);
    u.fill('name','码头');
    await u.tab('source');
    u.fill('excerpt','快船尚未返回');
    await u.tab('links');
    assert.equal(u.visible('excerpt'),false);
    await u.tab('source');
    assert.equal(u.get('excerpt').value,'快船尚未返回');
    await u.click('attach');
    assert.equal(u.visible('name'),true);assert.equal(u.get('name').value,'码头');
    assert.equal(value.panels[0].draft.fields[0].value,'快船尚未返回');
    assert.equal(value.panels[0].current,null);
    assert.deepEqual(u.errors,[]);
});

ui('资料分区 · 访问历史对象强制显示资料且不能生成、编辑或删除',async t=>{
    const p=panel('a');
    p.draft.name='清单';p.draft.fields=[{...field('item'),label:'项目',value:'雨具'}];
    const value={panels:[publish(p)]};
    const u=fixture(t,'information',info,value);
    await u.tab('history');
    u.render({focusId:'a',readOnly:true});
    assert.equal(u.visible('focus'),true);
    for(const id of ['delete','new','tab-source','edit','generate-fields'])assert.equal(u.get(id),null);
    assert.deepEqual(u.writes,[]);
});

ui('势力分区 · 从属可跳回资料，评估和批量取材独立保留，保存后保留指标页',async t=>{
    const value={entries:[{...entry('a'),name:'船队',parent:'b'},{...entry('b'),name:'总行'}]};
    const u=fixture(t,'organizations',org,value);
    assert.equal(u.visible('name'),true);assert.equal(u.visible('bulk-memo'),false);
    await u.tab('advice');u.fill('private','评估草稿');
    await u.tab('bulk');u.fill('bulk-memo','待补充的资料');
    await u.tab('advice');assert.equal(u.get('private').value,'评估草稿');
    await u.tab('bulk');assert.equal(u.get('bulk-memo').value,'待补充的资料');
    await u.tab('links');await u.click('go-parent');
    assert.equal(u.visible('name'),true);assert.equal(u.get('name').value,'总行');
    await u.tab('metrics');await u.click('metric');u.render();
    assert.equal(u.visible('metric'),true);
    u.render({focusId:'a',readOnly:true});
    assert.equal(u.visible('focus'),true);
    assert.equal(u.get('tab-bulk'),null);assert.equal(u.get('delete'),null);
    assert.deepEqual(u.errors,[]);
});

const graph=()=>({...empty(),nodes:[{id:'a',name:'甲'},{id:'b',name:'乙'}],edges:[edge('ab','a','b','合作')]});
ui('关系分区 · 人物卡快捷入口显示预填表单，保存重绘不丢输入，提交自动回关系图',async t=>{
    const value=graph(), u=fixture(t,'relationships',rel,value,{shortcut:{id:'relationship',name:'甲'}});
    assert.equal(u.visible('from-id'),true);
    assert.equal(u.get('from-id').value,'a');
    u.fill('type','同行');u.fill('to','丙');
    await u.tab('rules');await u.tab('new');
    u.render({shortcut:null});
    assert.equal(u.get('type').value,'同行');assert.equal(u.get('to').value,'丙');
    assert.equal(u.writes.length,0);
    await u.click('add');
    assert.equal(value.edges.length,2);
    assert.equal(u.visible('edit-type'),true);
    assert.equal(u.get('edit-type').value,'同行');
    assert.equal(u.visible('type'),false);
    assert.deepEqual(u.errors,[]);
});

ui('关系分区 · 未读提醒在首页有入口，已读后消失，深链回到对应记录',async t=>{
    const value=graph();
    value.alerts=[{id:'once',message:'新提醒',title:'合作',before:'1',after:'2',read:false}];
    const u=fixture(t,'relationships',rel,value);
    assert.equal(u.visible('unread'),true);
    await u.click('unread');assert.equal(u.visible('read-0'),true);
    await u.click('read-0');await u.tab('view');
    assert.equal(u.visible('unread'),false);
    await u.tab('rules');u.render({focusId:'ab',readOnly:true});
    assert.equal(u.visible('current'),true);assert.equal(u.get('tab-new'),null);
    assert.equal(u.get('tab-analysis'),null);
});
