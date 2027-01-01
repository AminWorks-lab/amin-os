import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { activate } from '../apps/linkage/index.js';

const dom=await import('jsdom').catch(error=>{if(error.code!=='ERR_MODULE_NOT_FOUND') throw error;});
const ui=dom?test:test.skip;
const quote='林岚抵达车站。';
const output=JSON.stringify({events:[{quote,reason:'到站',changes:[{field:'F1',after:'车站'}]}]});
function setup(){
    const control=new AbortController();
    const row={floor:4,candidate:'a',revision:'branch',text:quote};
    const env={row,control,active:true,refresh:0,commits:0,grant:{id:'manual-review',fields:[]}};
    const tx={
        assertActive(){if(!env.active) throw Error('已过期');},
        async verify(){tx.assertActive();},
        validate(){tx.assertActive();},
        async commit(commands,label,{verify}){
            await env.confirm?.();
            await verify();
            env.commits++;
            return true;
        },
    };
    env.app=activate({
        host:{timeline:()=>[row]},signal:control.signal,assertActive(){},notify(){},
        analysis:{current:()=>env.grant,refresh(){env.refresh++;}},
    });
    const field={owner:'amin.status',id:'location',key:'location',name:'状态',kind:'text',
        title:'地点',value:'旅店',mode:'review'};
    env.run=(request=async()=>output)=>env.app.afterReply({fields:[field],tx,request});
    return env;
}

test('楼层待核对 · 暴露独立摘要副本，禁止传递交易、命令、回调和可变选择',async()=>{
    const e=setup();
    assert.equal(e.app.suggestions(),null);
    await e.run();
    assert.equal(e.refresh,1);
    const view=e.app.suggestions();
    assert.deepEqual(view,{floor:4,events:[{reason:'到站',quote,descriptions:['地点 · 旅店 → 车站 · 普通变化']}]});
    view.events[0].descriptions[0]='改写';
    assert.match(e.app.suggestions().events[0].descriptions[0],/旅店/);
    e.app.dispose();
    assert.equal(e.app.suggestions(),null);
});

test('楼层待核对 · 同文换候选、祖先变动、改楼、撤权、会话结束和迟到建议永久失效',async()=>{
    for(const mutate of [
        e=>e.row.floor++, e=>e.row.text+='改动',e=>e.row.candidate='b',e=>e.row.revision='other',
        e=>e.active=false,e=>e.control.abort(),e=>e.grant=null,e=>e.grant.id='new',e=>e.grant.paused='暂停',
    ]){
        const e=setup();
        await e.run();
        mutate(e);
        assert.equal(e.app.suggestions(),null);
        Object.assign(e.row,setup().row);
        e.active=true;
        e.grant=setup().grant;
        assert.equal(e.app.suggestions(),null);
    }
    const late=setup();
    await late.run(async()=>{late.row.revision='late';return output;});
    assert.equal(late.refresh,0);
    assert.equal(late.app.suggestions(),null);
});

ui('楼层待核对 · 唯一审核窗口，忽略和采用后通知界面，各一次',async t=>{
    const win=new dom.JSDOM('<main></main><section></section>').window;
    t.after(()=>win.close());
    const [a,b]=win.document.body.children;
    for(const action of ['ignore','save']){
        const e=setup();
        await e.run();
        const old=e.app.mount(a);
        const previous=a.querySelector('[data-testid="link-save"]');
        assert.ok(previous);
        const close=e.app.mount(b);
        assert.equal(a.childElementCount,0);
        old();
        previous.click();
        await tick();
        assert.equal(e.commits,0);
        b.querySelector('[data-testid="link-'+action+'"]').click();
        await tick();
        assert.equal(e.commits,action==='save'?1:0);
        assert.equal(e.refresh,2);
        assert.equal(e.app.suggestions(),null);
        assert.equal(b.querySelector('[data-testid="link-review"]'),null);
        close();
    }
});

ui('楼层待核对 · 确认中换候选或关闭窗口，过期审核不得提交',async t=>{
    const win=new dom.JSDOM('<main></main>').window;
    const root=win.document.querySelector('main');
    t.after(()=>win.close());
    for(const switchCandidate of [true,false]){
        const e=setup();
        await e.run();
        const close=e.app.mount(root);
        e.confirm=()=>{if(switchCandidate) e.row.candidate='replacement';else close();};
        root.querySelector('[data-testid="link-save"]').click();
        await tick();
        assert.equal(e.commits,0);
        assert.equal(root.querySelector('[data-testid="link-review"]'),null);
        assert.equal(Boolean(e.app.suggestions()),!switchCandidate);
        e.app.dispose();
    }
});
