import assert from 'node:assert/strict';
import test from 'node:test';
import { createFloors } from '../host/floors.js';

// Match the writing editor's optional DOM test environment. No host or browser profile.
const dom=await import('jsdom').catch(error=>{
    if (error.code!=='ERR_MODULE_NOT_FOUND') throw error;
});
const ui=dom ? test : test.skip;

function setup(t, hooks={}) {
    const {window}=new dom.JSDOM('<main id="chat"></main>');
    const {document}=window;
    const desktop=[], mounted=[], closed=[], scrolled=[];
    window.HTMLElement.prototype.scrollIntoView=function(options){scrolled.push([this,options]);};
    let participant,frame;
    window.requestAnimationFrame=fn=>{frame=fn;return 1;};
    window.cancelAnimationFrame=()=>{frame=null;};
    const flush=()=>{const update=frame;frame=null;update?.();};
    const chat=[{mes:'第一楼'},{mes:'最新一楼'},{mes:'提示',is_system:true}];
    const scope={key:'demo',context:()=>({chat})};
    const prefs={floorCount:2};
    const apps=['writing','reading','status'].map(name=>({
        id:'amin.'+name,name,enabled:true,compatible:true,surfaces:['floor'],floorVisible:true,
        floor:{label:name,action:name==='reading'?'play':'shortcut',single:name==='reading'},
        stores:name==='status'?['progress']:['chat'],
    }));
    const session={
        appearance:()=>structuredClone(prefs),
        async setAppearance(next){Object.assign(prefs,next);floors.reset(scope,apps,prefs);},
        async mount(id,root,opts,signal) {
            mounted.push({id,opts});
            root.append(document.createElement('textarea'));
            await hooks.mount?.(id,signal);
            return ()=>{assert.ok(signal.aborted);closed.push(id);};
        },
    };
    const floors=createFloors(document,{
        isManagedOwnershipRequired:()=>true,protocolVersion:1,
        registerParticipant(handler){participant=handler;},
    },(...args)=>desktop.push(args),error=>assert.fail(error.message),{
        styleURL:'mock',session:()=>session,confirm:hooks.confirm,beforeSingle:hooks.beforeSingle,
    });
    t.after(()=>{floors.dispose();window.close();});
    const rows=chat.map((message,index)=>{
        const row=document.createElement('article');
        row.className='mes';
        row.setAttribute('mesid',String(index));
        const area=document.createElement('div');
        area.className='mes_text';
        area.style.opacity='1';
        area.textContent=message.mes;
        row.append(area);
        document.getElementById('chat').append(row);
        return row;
    });
    const release=rows.map(element=>participant.didMount({element}));
    const refresh=()=>{floors.reset(scope,apps,prefs);flush();};
    refresh();
    const key=(name,index=1)=>rows[index].querySelector('[data-amin-app="amin.'+name+'"]');
    const pane=(name,index=1)=>rows[index].querySelector('.amin-floor-stack > [data-floor-window="amin.'+name+'"]');
    const tool=(name,action,index=1)=>pane(name,index).shadowRoot.querySelector('[data-testid="inline-'+action+'"]');
    return {apps,chat,closed,desktop,floors,flush,key,mounted,pane,prefs,refresh,release,rows,scrolled,tool,window};
}

ui('从桌面定位到楼内 · 复用展开、折叠、收起和更多里的面板，不重复执行动作',async t=>{
    const f=setup(t);
    const go=name=>f.floors.openLatest('amin.'+name);
    assert.equal(await go('writing'),true);
    const pane=f.pane('writing');
    const draft=pane.shadowRoot.querySelector('textarea');
    draft.value='本楼草稿';
    f.tool('writing','width').click();
    assert.equal(await go('writing'),true);
    f.tool('writing','fold').click();
    assert.equal(await go('writing'),true);
    await f.key('writing').onclick();
    assert.equal(pane.hidden,true);
    assert.equal(await go('writing'),true);
    assert.equal(pane,f.pane('writing'));
    assert.equal(pane.hidden,false);
    assert.equal(draft.value,'本楼草稿');
    assert.equal(f.scrolled.length,4);
    assert.equal(f.scrolled[3][0].style.width,'75%');
    assert.equal(f.scrolled[3][1].block,'start');
    assert.equal(f.mounted.length,1);
    assert.equal(await go('reading'),true);
    assert.equal(await go('status'),true);
    assert.equal(f.key('status').getAttribute('aria-expanded'),'true');
    assert.ok(!f.key('status').closest('.amin-platform-overflow').hidden);
    assert.ok(f.mounted.every(({opts})=>opts.action===undefined && opts.inline && opts.floor.index===1));
    assert.equal(f.floors.latest('amin.writing').text,'最新一楼');
    assert.deepEqual(f.desktop,[]);
    f.tool('writing','desktop').click();
    assert.deepEqual(f.desktop,[['amin.writing']]);
    assert.equal(draft.value,'本楼草稿');
});

ui('批量收展只作用于本楼已打开面板，更多里点选调序不重挂或启动应用',async t=>{
    const f=setup(t);
    await f.key('writing',0).onclick();
    await f.key('writing').onclick();
    await f.key('reading').onclick();
    const writing=f.pane('writing');
    writing.shadowRoot.querySelector('textarea').value='未保存';
    const panels=()=>f.rows[1].querySelector('[data-testid="floor-panels"]');
    panels().click();
    assert.ok(writing.hidden && f.pane('reading').hidden && !f.pane('writing',0).hidden);
    panels().click();
    assert.ok(!writing.hidden && !f.pane('reading').hidden);
    f.rows[1].querySelector('.amin-platform-more').click();
    const edit=()=>f.rows[1].querySelector('[data-testid="floor-reorder"]');
    edit().click();
    f.key('status').click();
    f.key('status').dispatchEvent(new f.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.equal(edit().getAttribute('aria-pressed'),'false');
    edit().click();
    f.key('status').click();
    await f.key('writing').onclick();
    f.flush();
    assert.deepEqual(f.prefs.floorOrder,['amin.status','amin.writing','amin.reading']);
    assert.equal(f.rows[0].querySelector('[data-amin-app]'),f.key('status',0));
    assert.equal(writing,f.pane('writing'));
    assert.equal(writing.shadowRoot.querySelector('textarea').value,'未保存');
    assert.equal(f.mounted.length,3);
    assert.deepEqual(f.closed,[]);
    f.tool('reading','close').click();
    assert.equal(panels(),null);
});

ui('仅最新楼 · 保留同聊仍有效的旧楼输入，关闭最后一个面板后移除旧楼工具栏',async t=>{
    const f=setup(t);
    await f.key('writing',0).onclick();
    const draft=f.pane('writing',0).shadowRoot.querySelector('textarea');
    draft.value='保留我';
    f.prefs.latestOnly=true;
    f.refresh();
    assert.ok(draft.isConnected);
    assert.equal(draft.value,'保留我');
    f.tool('writing','close',0).click();
    f.flush();
    assert.equal(f.key('writing',0),null);
    assert.ok(f.key('writing'));
});

ui('直达最新楼 · 单窗取消保留旧窗口，确认时切候选禁止关闭原窗口',async t=>{
    let allow=false, change=false;
    const f=setup(t,{
        confirm:()=>allow,
        beforeSingle:async(id,signal,check)=>{
            if (change) f.chat[1].swipe_id=1;
            check();
            return true;
        },
    });
    await f.key('reading',0).onclick();
    const previous=f.pane('reading',0);
    assert.equal(await f.floors.openLatest('amin.reading'),false);
    allow=change=true;
    await assert.rejects(f.floors.openLatest('amin.reading'),{code:'EXPIRED'});
    assert.equal(f.pane('reading',0),previous);
    assert.equal(f.pane('reading'),null);
    assert.deepEqual(f.scrolled,[]);
});

ui('直达最新楼 · 遵守主窗偏好、关闭入口、异步提交期间追加消息及回收',async t=>{
    const wait=Promise.withResolvers();
    const f=setup(t,{mount:()=>wait.promise});
    const go=()=>f.floors.openLatest('amin.writing');
    f.prefs.floorWindows=false;
    f.refresh();
    await assert.rejects(go(),{code:'UNAVAILABLE'});
    f.prefs.floorWindows=true;
    f.apps[0].floorVisible=false;
    f.refresh();
    await assert.rejects(go(),{code:'UNAVAILABLE'});
    assert.deepEqual(f.mounted,[]);
    f.apps[0].floorVisible=true;
    f.refresh();
    const current=go();
    assert.equal(await go(),false);
    f.chat.push({mes:'新来的回复'});
    wait.resolve();
    await assert.rejects(current,{code:'EXPIRED'});
    assert.deepEqual(f.closed,['amin.writing']);
    assert.deepEqual(f.scrolled,[]);
    f.chat.pop();
    f.release[1]();
    await assert.rejects(go(),{code:'MISSING'});
});
