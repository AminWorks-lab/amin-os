import test from 'node:test';
import assert from 'node:assert/strict';
import {setup} from './information-harness.mjs';
import {fixture} from './characters-dom.mjs';
import {mountEditor as info} from '../apps/information/index.js';
import {mountEditor as organizations} from '../apps/organizations/index.js';
import {mountEditor as relationships} from '../apps/relationships/index.js';
import {blank as panel,field} from '../apps/information/model.js';
import {blank as org} from '../apps/organizations/model.js';
import {empty,edge} from '../apps/relationships/model.js';
import {bindSourcePicker} from '../services/progress/index.js';

function tick(ui,id){
    const box=ui.get(id);
    assert.ok(box,id);
    box.checked=true;box.onchange();
}
function sourceHost(){
    const rows=[{id:'a',title:'港口',source:'世界书 · 地理',text:'原书整篇不能自动保存'}];
    return {rows,async listSourceBooks(){return [{name:'地理',key:'east'}];},
        async listSources(){return rows;}};
}
const result={name:'海港',fields:[{group:'气候',label:'风力',value:'微风',source:1},
    {group:'地理',label:'水位',value:'涨潮',source:2}]};

test('信息 · 本页联网引文和世界书独立选择，生成多字段后只采用勾选项，出处来自真实材料',async()=>{
    const value={panels:[panel('a','world')]},host=sourceHost(),calls=[];
    const doc=value.panels[0].draft;
    doc.fields.push({...field('old'),label:'旧字段',value:'保留'});
    host.research=async params=>{
        calls.push(params);
        return {rows:[{title:'预报',text:'晴朗',url:'https://example.invalid/1'},
            {title:'没选',text:'未选网页',url:'https://example.invalid/2'}],omitted:0};
    };
    host.generate=async(prompt,grant)=>{
        await grant.verify();grant.assertActive();calls.push(prompt);
        return JSON.stringify(result);
    };
    const u=setup('information',info,value,{host,sourcePicker:await bindSourcePicker(host)});
    u.set('scope','web');u.set('web-word','海面');u.set('endpoint','https://example.invalid/');
    await u.click('research');
    u.set('include-0','yes');await u.click('use-hits');
    await u.click('load-world');tick(u,'book-pick-0');
    assert.equal(calls.length,1);
    assert.equal(calls[0].query,'海面');
    await u.click('generate-fields');
    assert.match(calls[1],/晴朗/);
    assert.match(calls[1],/原书整篇/);
    assert.doesNotMatch(calls[1],/未选网页/);
    assert.equal(doc.fields.length,1);
    tick(u,'field-pick-0');await u.click('take-fields');
    assert.deepEqual(u.errors,[]);
    assert.equal(doc.name,'海港');
    assert.deepEqual(doc.fields.map(f=>f.value),['保留','微风']);
    assert.equal(doc.fields[1].state,'guess');
    assert.match(doc.fields[1].source,/example.invalid\/1/);
    assert.doesNotMatch(JSON.stringify(value),/原书整篇|涨潮/);
    assert.equal(value.panels[0].current,null);
});

test('信息 · 越界出处、旧引文和编辑期间迟到的结果均不能写入',async()=>{
    const value={panels:[panel('a')]},host=sourceHost();
    host.generate=async()=>JSON.stringify(result);
    const u=setup('information',info,value,{host,sourcePicker:await bindSourcePicker(host)});
    await u.click('load-world');tick(u,'book-pick-0');
    await u.click('generate-fields');
    assert.match(u.errors.at(-1),/来源编号/);
    host.generate=async()=>JSON.stringify({...result,fields:result.fields.slice(0,1)});
    await u.click('generate-fields');await u.click('all-fields');
    host.rows[0].text='有变化';
    await u.click('take-fields');
    assert.match(u.errors.at(-1),/世界书/);
    assert.deepEqual(value.panels[0].draft.fields,[]);
    await u.click('books-clear');
    u.set('excerpt','摘录');
    const start=Promise.withResolvers(),gate=Promise.withResolvers();
    host.generate=async()=>{start.resolve();return gate.promise;};
    const running=u.click('generate-fields');await start.promise;
    u.set('name','用户改名');
    gate.resolve(JSON.stringify(result));await running;
    assert.equal(u.get('take-fields'),undefined);
    assert.equal(value.panels[0].draft.name,'用户改名');
});

test('信息 · 选人复用同名面板，同名多人手选，定位保留现有草稿',async()=>{
    const value={panels:[]}, references={canPickNames:()=>true,pickNames:async()=>['青鸟']};
    const u=setup('information',info,value,{references});
    await u.click('pick-person');await u.click('pick-person');
    assert.equal(value.panels.length,1);
    assert.equal(value.panels[0].draft.name,'青鸟');
    await u.click('new');u.set('name','青鸟');
    await u.click('pick-person');
    assert.equal(value.panels.length,2);
    assert.equal(u.get('filter-name').value,'青鸟');
    await u.click('found-0');
    assert.equal(u.get('select').value,value.panels[0].id);
});

test('关联目录 · 仅带已核对的原应用与唯一编号打开来源',async()=>{
    const left={owner:'amin.scene',ref:'place:one'},right={owner:'amin.organizations',ref:'two'};
    const value={panels:[],links:[{id:'L',left,right,note:''}]},opened=[];
    const u=setup('information',info,value,{saved:structuredClone(value),references:{
        resolve:async()=>({verify(){},assertActive(){},open:(...args)=>opened.push(args),
            items:[left,right].map(v=>({...v,title:'同名',text:'资料',missing:false}))})}});
    await u.click('check-L');await u.click('open-L-right');
    assert.deepEqual(opened,[[right.owner,right.ref]]);
});

const entry={kind:'organization',name:'港务',situation:'平稳',date:'今',source:1};
for(const app of ['information','organizations']){
    test(app+' · 原卡和发言按需勾选，可和引文、世界书合并，发送和采纳都检查选中来源',async()=>{
        const infoApp=app==='information',host=sourceHost(), calls=[],prompts=[];
        const value=infoApp?{panels:[panel('p')]}:{entries:[]};
        const cards=[{id:'c1',title:'向导',source:'原卡甲',text:'向导原文'},
            {id:'c2',title:'船长',source:'原卡乙',text:'非选中角色'}];
        const recent=[{isUser:true,text:'未选中发言'},{name:'船长',text:'到达码头'}];
        const world=host.listSources;
        host.listSources=async(kind,ids,key)=>{
            calls.push({kind,ids});
            if(kind!=='character')return world(kind,ids,key);
            return cards.filter(c=>!ids||ids.includes(c.id));
        };
        host.recent=(limit,end)=>{
            assert.equal(limit,20);assert.equal(end,4);
            calls.push({kind:'recent'});return recent;
        };
        host.generate=async(prompt,grant)=>{
            await grant.verify();grant.assertActive();prompts.push(prompt);
            return JSON.stringify(infoApp?result:[entry]);
        };
        const references={pick:async()=>({items:[{title:'参考',text:'本地引文'}],verify(){},assertActive(){}})};
        const u=setup(app,infoApp?info:organizations,value,{host,references,floor:{index:4},
            sourcePicker:await bindSourcePicker(host)});
        await u.click(infoApp?'pick':'bulk-pick');
        assert.deepEqual(calls,[]);
        const prefix=infoApp?'':'bulk-';
        await u.click(prefix+'load-world');tick(u,prefix+'book-pick-0');
        await u.click('bulk-load-character');tick(u,'bulk-character-0');
        await u.click('bulk-load-recent');tick(u,'bulk-recent-1');
        assert.equal(u.get('bulk-character-0').checked,true);
        assert.equal(u.get(prefix+'book-pick-0').checked,true);
        assert.deepEqual(prompts,[]);
        const generate=infoApp?'generate-fields':'bulk-generate';
        cards[0].text='撤回';
        await u.click(generate);
        assert.match(u.errors.at(-1),/原卡已变化/);
        assert.equal(prompts.length,0);
        cards[0].text='向导原文';await u.click(generate);
        for(const word of ['向导原文','原书整篇','到达码头','本地引文'])assert.ok(prompts[0].includes(word),word);
        assert.doesNotMatch(prompts[0],/非选中角色|未选中发言/);
        assert.deepEqual(calls.filter(c=>c.kind==='character').at(-1).ids,['c1']);
        await u.click(infoApp?'all-fields':'bulk-all');
        recent[1].text='更改';
        const take=infoApp?'take-fields':'bulk-take';
        await u.click(take);
        assert.match(u.errors.at(-1),/发言已变化/);
        assert.equal(u.snapshots.length,0);
        recent[1].text='到达码头';
        await u.click(take);
        assert.equal(u.snapshots.length,1);
        assert.doesNotMatch(JSON.stringify(u.snapshots),/向导原文|原书整篇|到达码头/);
    });
}

test('关系 · 角色卡入口唯一同名自动复用，多个同名必须选择或明确另建',async()=>{
    const nodes=[{id:'a',name:'甲'},{id:'b',name:'乙'},{id:'c',name:'乙'}];
    const references={canPickNames:()=>true,pickNames:async()=>['乙']};
    const make=()=>fixture('relationships',relationships,{...empty(),nodes:structuredClone(nodes)},
        {shortcut:{id:'relationship',name:'甲'},references});
    const u=make();
    assert.equal(u.get('from-id').value,'a');
    await u.click('pick-to');
    u.fill('type','支持');
    await u.click('add');
    assert.match(u.last(),/同名/);assert.equal(u.changes.length,0);
    await u.click('reuse-to-2');await u.click('add');
    assert.equal(u.value.nodes.length,3);
    assert.equal(u.value.edges[0].to,'c');
    const alt=make();await alt.click('pick-to');await alt.click('distinct-to');
    alt.fill('type','合作');await alt.click('add');
    assert.equal(alt.value.nodes.length,4);
});

test('势力 · 单项与评估可取原卡、发言，不继承批量选择，独立复查原件',async()=>{
    const host=sourceHost(),prompts=[];
    const value={entries:[{...org('a'),name:'商行'}]};
    const messages=[{name:'甲',text:'批量选择的旧发言'},{name:'乙',text:'单项选择的新发言'}];
    const cards=[{id:'0',title:'甲',source:'角色卡',text:'批量用卡'},
        {id:'1',title:'乙',source:'角色卡',text:'单项用卡'}];
    const world=host.listSources;
    host.listSources=async(kind,ids,key)=>kind==='character'?cards.filter(r=>!ids||ids.includes(r.id)):world(kind,ids,key);
    host.recent=()=>messages;
    host.generate=async(prompt,grant)=>{
        await grant.verify();prompts.push(prompt);
        if(prompt.includes('从编号材料'))return JSON.stringify([entry]);
        if(prompt.includes('独立评估'))return '评估';
        return JSON.stringify([{id:'a:situation',after:'迁移',reason:'搬家'}]);
    };
    const u=setup('organizations',organizations,value,{host,sourcePicker:await bindSourcePicker(host)});
    await u.click('bulk-load-world');tick(u,'bulk-book-pick-0');
    for(const key of ['recent','character']){
        await u.click('bulk-load-'+key);tick(u,'bulk-'+key+'-0');
        await u.click('single-load-'+key);tick(u,'single-'+key+'-1');
    }
    await u.click('bulk-generate');await u.click('generate');
    assert.match(prompts[0],/批量用卡/);assert.match(prompts[0],/批量选择的旧发言/);
    assert.doesNotMatch(prompts[0],/单项用卡|单项选择的新发言/);
    assert.match(prompts[1],/单项用卡/);assert.match(prompts[1],/单项选择的新发言/);
    assert.doesNotMatch(prompts[1],/批量用卡|批量选择的旧发言|原书整篇/);
    messages[1].text='发生变化';
    await u.click('take-a:situation');
    assert.match(u.errors.at(-1),/发言已变化/);
    assert.equal(value.entries[0].situation,'');
    messages[1].text='单项选择的新发言';
    u.set('mode','assess');await u.click('generate');
    assert.match(prompts[2],/单项用卡/);assert.doesNotMatch(prompts[2],/原书整篇|批量用卡/);
    cards[1].text='新角色卡';
    await u.click('assess');
    assert.match(u.errors.at(-1),/原卡已变化/);
    assert.equal(value.entries[0].assessment,null);
});
test('筛选 · 同窗口保存重绘保留当前对象和筛选，切换候选清空过滤条件',()=>{
    for(const [app,mount,value] of [
        ['information',info,{panels:[panel('first'),panel('second')]}],
        ['organizations',organizations,{entries:[{...org('first'),name:'甲'},{...org('second'),name:'乙'}]}],
    ]){
        const signal=new AbortController().signal;
        const u=setup(app,mount,value,{signal,draftScope:{key:'A'}});
        u.set('select','second');u.set('filter-name','乙');u.stop();
        const draw=key=>mount(u.root,{value,signal,draftScope:{key},change(){},newId:()=>app});
        const close=draw('A');
        assert.equal(u.get('select').value,'second');
        assert.equal(u.get('filter-name').value,'乙');
        close();
        const other=draw('B');
        assert.equal(u.get('select').value,'first');
        assert.equal(u.get('filter-name').value,'');
        other();
    }
});
test('势力 · 空白页选书补齐、同类同名跳过，不复制原文，三个规则与检索范围按聊保存',async()=>{
    const value={entries:[]},host=sourceHost(),prompts=[];
    host.generate=async(prompt,grant)=>{
        prompts.push(prompt);
        await grant.verify?.();grant.assertActive();
        if(prompt.startsWith('从编号材料'))return JSON.stringify({items:[entry,entry,{...entry,name:'第二项'}]});
        if(prompt.includes('独立评估'))return '评估结果';
        return '[]';
    };
    const u=setup('organizations',organizations,value,{host,sourcePicker:await bindSourcePicker(host)});
    u.set('scope','港口周边');u.set('detail','详细');u.set('scope-alliance','no');
    u.set('rule-create','整理要求');u.set('rule-update','变动要求');u.set('rule-assess','风险要求');
    await u.click('save-rules');await u.click('bulk-load-world');tick(u,'bulk-book-pick-0');
    await u.click('bulk-generate');
    assert.deepEqual(value.entries,[]);
    assert.match(prompts[0],/港口周边/);assert.match(prompts[0],/整理要求/);
    assert.doesNotMatch(prompts[0],/变动要求|风险要求/);
    assert.equal(u.get('bulk-pick-2'),undefined);
    tick(u,'bulk-pick-0');await u.click('bulk-take');
    assert.deepEqual(u.errors,[]);
    assert.equal(value.entries.length,1);assert.equal(value.entries[0].name,'港务');
    assert.match(value.entries[0].source,/地理/);
    assert.doesNotMatch(JSON.stringify([value,u.preferences.read()]),/原书整篇/);
    await u.click('generate');assert.match(prompts[1],/变动要求/);
    u.set('mode','assess');await u.click('generate');assert.match(prompts[2],/风险要求/);
    assert.deepEqual(u.preferences.read().value.generation.groups,['organization','region']);
});

test('势力 · 确认时原件变化或规则排除的分类不得加入',async()=>{
    const host=sourceHost(),value={entries:[]};
    host.generate=async()=>JSON.stringify([entry]);
    const u=setup('organizations',organizations,value,{host,sourcePicker:await bindSourcePicker(host)});
    await u.click('bulk-load-world');tick(u,'bulk-book-pick-0');
    await u.click('bulk-generate');await u.click('bulk-all');
    host.rows.length=0;
    await u.click('bulk-take');
    assert.match(u.errors.at(-1),/世界书/);
    await u.click('bulk-books-clear');u.set('bulk-memo','首页');u.set('scope-organization','no');
    await u.click('save-rules');await u.click('bulk-generate');
    assert.match(u.errors.at(-1),/分类/);
    assert.deepEqual(value.entries,[]);
});

test('势力 · 由上级和联盟查找成员，双向定位仍保留手写评估和筛选',async()=>{
    const value={entries:[{...org('a'),name:'商行',parent:'b',links:[{type:'member',to:'c'}]},
        {...org('b'),name:'总行'},{...org('c'),name:'工会',kind:'alliance'}]};
    const u=setup('organizations',organizations,value);
    u.set('private','未采用的评估');u.set('filter-kind','organization');u.set('filter-name','工会');
    assert.ok(u.get('found-0'));assert.equal(u.get('found-2'),undefined);
    await u.click('go-0');assert.equal(u.get('select').value,'c');
    await u.click('from-0');assert.equal(u.get('private').value,'未采用的评估');
    assert.equal(u.get('filter-name').value,'工会');
    await u.click('go-parent');assert.equal(u.get('select').value,'b');
    assert.deepEqual(u.snapshots,[]);
});

test('关系 · 方向和文字查找同时过滤图及结果，复用同名端点需要主动选择',async()=>{
    const value={...empty(),nodes:[{id:'a',name:'甲'},{id:'b',name:'乙'}],
        edges:[edge('one','a','b','合作','靠岸'),edge('two','b','a','信任','归航')]};
    const ui=fixture('relationships',relationships,value);
    ui.fill('focus','a');ui.fill('filter-direction','in');
    assert.equal(ui.get('select').value,'two');
    ui.fill('search','归航');
    assert.equal(ui.get('matches').children.length,2);
    assert.equal(ui.get('graph').flatten().filter(n=>n.tagName==='polygon').length,1);
    ui.fill('search','无人');assert.equal(ui.get('matches').disabled,true);
    ui.fill('search','归航');ui.fill('matches','two');
    assert.equal(ui.get('search').value,'归航');
    await ui.click('new-from');assert.equal(ui.get('from-id').value,'a');
    ui.fill('to','乙');await ui.click('reuse-to-1');
    assert.equal(ui.get('to-id').value,'b');assert.equal(value.nodes.length,2);
    assert.deepEqual(ui.changes,[]);
});
