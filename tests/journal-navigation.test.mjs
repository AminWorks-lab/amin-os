import test from 'node:test';
import assert from 'node:assert/strict';
import {pages} from '../ui/pages.js';
import {mountEditor} from '../apps/journal/index.js';
import {empty,record} from '../apps/journal/model.js';

const dom=await import('jsdom').catch(error=>{if(error.code!=='ERR_MODULE_NOT_FOUND')throw error;});
const run=(name,body)=>test('档案导航 · '+name,{skip:!dom},body);

function setup(t) {
    const {window}=new dom.JSDOM('<main></main>');
    const root=window.document.querySelector('main'), memory=new Map(), changes=[];
    const value={...empty(),records:[
        {...record('m1','memory','第一条'),person:'甲',body:'旧事'},
        {...record('m2','memory','第二条'),person:'乙',body:'新线索'},
        record('a','task','送信'),
    ]};
    let id=0,close;
    const life=new AbortController();
    t.after(()=>{life.abort();window.close();});
    function render(options={}){
        close?.();
        close=mountEditor(root,{
            value,saved:structuredClone(value),signal:life.signal,
            pages:(parent,settings)=>pages(parent,settings,memory),
            newId:()=>String(++id),change:v=>changes.push(structuredClone(v)),notice(){},...options,
        });
    }
    const get=id=>root.querySelector('[data-testid="journal-'+id+'"]');
    const click=id=>get(id).click();
    const fill=(id,text)=>{
        const input=get(id);
        if(input.type==='checkbox')input.checked=text;
        else input.value=text;
        (input.onchange??input.oninput)();
    };
    return {render,root,value,changes,get,click,fill};
}

run('先显示有内容的分类和条目，选中项跨分类和保存保留，手改不丢失',t=>{
    const {render,get,click,fill,changes,root}=setup(t);
    render();
    assert.equal(root.querySelectorAll('[role="tablist"]').length,1);
    assert.equal(get('tab-memory').getAttribute('aria-selected'),'true');
    assert.equal(get('title').value,'第一条');
    assert.equal(get('body').closest('details'),null);
    assert.equal(get('filter').closest('details').open,false);
    assert.equal(get('share').closest('details').open,false);
    assert.equal(get('learnedFrom').closest('details').open,false);
    click('next-record');
    assert.equal(get('title').value,'第二条');
    fill('body','手改内容');
    click('tab-task');
    assert.equal(get('title').value,'送信');
    click('tab-memory');
    assert.equal(get('body').value,'手改内容');
    render();
    assert.equal(get('title').value,'第二条');
    click('previous');
    assert.equal(get('body').value,'旧事');
    assert.equal(changes.length,1);
});

run('目录筛选中的上一条与下一条只选匹配项，展示取材授权状态',t=>{
    const {render,get,click,fill,value}=setup(t);
    value.records.push({...record('m3','memory','第三条'),person:'甲',body:'记录'});
    render();
    click('catalog-toggle');
    fill('filter-by','by:甲');
    click('result-0');
    click('next-record');
    assert.equal(get('title').value,'第三条');
    assert.equal(get('next-record').disabled,true);
    click('sharing-toggle');
    fill('tool',true);
    assert.match(get('sharing-toggle').textContent,/工具/u);
    click('previous');
    assert.equal(get('title').value,'第一条');
});

run('整理独立于条目编辑，切换不覆盖原草稿，规则按需打开',t=>{
    const {render,get,click,fill}=setup(t);
    render();
    click('tab-chronicle');
    click('add-chronicle');
    fill('body','尚未保存');
    click('organize');
    assert.equal(get('body'),null);
    assert.equal(get('catalog'),null);
    assert.equal(get('rules').open,false);
    click('rules-toggle');
    fill('instruction','简短记录');
    click('organize');
    assert.equal(get('body').value,'尚未保存');
    assert.equal(get('rules'),null);
    click('organize');
    assert.equal(get('instruction').value,'简短记录');
});

run('精确跳转优先于上次分类，历史不可编辑，失效的跳转不自动改选同名记录',t=>{
    const {render,get,click,value}=setup(t);
    value.records[1].tool=true;
    render();
    click('tab-files');
    render({focusId:'m2'});
    assert.equal(get('title').value,'第二条');
    render({focusId:'m1'});
    assert.ok(get('missing-focus'));
    assert.equal(get('body'),null);
    click('back-from-missing');
    assert.ok(get('body'));
    render({readOnly:true,focusId:'m2'});
    assert.equal(get('body').value,'新线索');
    assert.equal(get('body').disabled,true);
    for(const key of ['tab-files','new-memory','add-memory','delete','links-pick','quick-chronicle'])
        assert.equal(get(key),null);
});
