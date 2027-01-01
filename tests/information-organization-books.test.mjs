import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './information-harness.mjs';
import { bindSourcePicker, createProgress } from '../services/progress/index.js';
import { createDirectory } from '../core/directory.js';
import { catalog, contracts } from '../catalog.js';
import { fixture as workspace } from './characters-dom.mjs';
import { mountEditor as org } from '../apps/organizations/index.js';
import { mountEditor as info } from '../apps/information/index.js';
import { blank as entity } from '../apps/organizations/model.js';
import { blank as panel } from '../apps/information/model.js';

test('进度工作区 · 只向具有两种宿主读取接口的编辑器提供选书器，不预读资料', async()=>{
    const unused=()=>assert.fail('初始化不得预读');
    for(const host of [{},{listSources:unused},{listSourceBooks:unused},{listSources:unused,listSourceBooks:unused}]) {
        const {root,controller}=workspace('workspace',()=>{},null);
        const {signal}=controller, context={chat:[{mes:'靠岸',name:'旅客'}]};
        const service=createProgress({
            scope:{key:'甲',context:()=>context,assertActive(){}},signal,drafts:new Map(),
            directory:createDirectory(catalog,contracts),storage:{async rawProgress(){}},
            current:()=>undefined,confirm:unused,
        });
        let fields;
        const editor=service.activate('amin.information',{mountEditor(_root,options){fields=options;}},
            {host,signal,scratch:{},assertActive(){}});
        const stop=await editor.mount(root);
        assert.ok(fields,root.textContent);
        assert.equal(typeof fields.sourcePicker,host.listSources&&host.listSourceBooks?'function':'undefined');
        stop();
    }
});

async function fixture(app) {
    const isOrg=app==='organizations';
    const value=isOrg?{entries:[{...entity('a'),name:'码头'}]}:{panels:[panel('p')]};
    const books=[{key:'left',name:'左岸'},{key:'right',name:'右岸'}];
    const row=id=>({id,title:'站点',source:'源 '+id,text:'原文'+id});
    const data={world:[row('a'),row('b'),row('skip')],'world-global':[row('g')],
        'world-persona':[{...row('p'),binding:'first'}]};
    const calls=[],prompts=[];
    const host={
        async listSourceBooks(kind){return kind==='world'?books:[books[0]];},
        async listSources(kind,ids,key) {
            calls.push({kind,ids,key});
            if(ids)return data[kind].filter(r=>ids.includes(r.id));
            if(kind!=='world')return data[kind];
            return key==='left'?data.world.slice(0,1):data.world.slice(1);
        },
        async generate(prompt,grant) {
            grant.assertActive();await grant.verify();grant.assertActive();
            prompts.push(prompt);
            if(!isOrg)return '推演结果';
            if(prompt.includes('输出一段独立评估'))return '评估结果';
            return JSON.stringify([{id:'a:situation',after:'开航',reason:'核实'}]);
        },
    };
    const references={pick:async()=>({items:[{title:'日志',text:'本地摘录'}],verify:async()=>{}})};
    const ui=setup(app,isOrg?org:info,value,{host,references,sourcePicker:await bindSourcePicker(host)});
    if(!isOrg)ui.set('question','推演影响');
    const pick=()=>{
        const tick=ui.get('book-pick-0');
        tick.checked=true;tick.onchange();
    };
    return {...ui,pick,host,data,value,calls,prompts,generate:isOrg?'generate':'simulate',take:isOrg?'take-a:situation':'take'};
}

for(const app of ['information','organizations']) {
    test(app+' · 多本先选书，可跨来源勾选并合用本地资料，只传选项，采纳不保存原文', async()=>{
        const u=await fixture(app);
        await u.click('pick');
        await u.click('load-world');
        assert.deepEqual(u.calls,[]);
        await u.click('book-open-0');u.pick();
        await u.click('book-open-1');u.pick();
        await u.click('load-world-persona');u.pick();
        await u.click('load-world-global');u.pick();
        assert.deepEqual(u.calls.map(c=>c.key),['left','right','left','left']);
        await u.click(u.generate);
        assert.deepEqual(u.errors,[]);
        for(const word of ['本地摘录','原文a','原文b','原文p','原文g'])assert.ok(u.prompts[0].includes(word));
        assert.doesNotMatch(u.prompts[0],/原文skip/);
        assert.deepEqual(u.calls.slice(-3).map(c=>c.ids),[['a','b'],['g'],['p']]);
        u.data['world-persona'][0].binding='second';
        await u.click(u.take);
        assert.match(u.errors.at(-1),/绑定已变化/);
        u.data['world-persona'][0].binding='first';
        await u.click(u.take);
        assert.match(JSON.stringify(u.value),/推演结果|开航/);
        assert.doesNotMatch(JSON.stringify(u.snapshots),/原文/);
    });
    test(app+' · 发送前及请求确认期间原文变化均拦截',async()=>{
        const u=await fixture(app);
        await u.click('load-world-global');u.pick();
        u.data['world-global'][0].text='变动';
        await u.click(u.generate);
        assert.deepEqual(u.prompts,[]);
        assert.match(u.errors.at(-1),/世界书/);
        u.data['world-global'][0].text='原文g';
        const generate=u.host.generate;
        u.host.generate=(prompt,grant)=>{
            u.data['world-global']=[];
            return generate(prompt,grant);
        };
        await u.click(u.generate);
        assert.equal(u.errors.length,2);
        assert.deepEqual(u.prompts,[]);
    });
    test(app+' · 聊天失效后迟到目录不能继续读取正文',async()=>{
        const u=await fixture(app), gate=Promise.withResolvers();
        u.host.listSourceBooks=()=>gate.promise;
        const reading=u.click('load-world');
        u.abort();gate.resolve([{key:'left',name:'左岸'}]);await reading;
        assert.deepEqual(u.calls,[]);
        assert.equal(u.get('book-pick-0'),undefined);
    });
}
test('势力私人评估单独确认后也必须复核原书',async()=>{
    const u=await fixture('organizations');
    u.set('mode','assess');
    await u.click('load-world-global');u.pick();await u.click('generate');
    u.data['world-global']=[];
    await u.click('assess');
    assert.match(u.errors.at(-1),/世界书/);
    assert.equal(u.value.entries[0].assessment,null);
});
