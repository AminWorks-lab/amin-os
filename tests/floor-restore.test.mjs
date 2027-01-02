import assert from 'node:assert/strict';
import test from 'node:test';
import { createFloors } from '../host/floors.js';
import { readDesktop } from '../ui/home.js';

// Match the writing editor's optional DOM test environment. No host or browser profile.
const dom=await import('jsdom').catch(error=>{
    if (error.code!=='ERR_MODULE_NOT_FOUND') throw error;
});
const ui=dom ? test : test.skip;
const visible=f=>f.rows.flatMap((row,i)=>[...row.querySelectorAll('.amin-floor-window:not([hidden])')]
    .map(host=>i+'/'+host.dataset.floorWindow));

test('面板偏好 · 无设置和未知值默认整聊单开，桌面读写保留显式多开及主窗选项',()=>{
    assert.equal(readDesktop({},[]).floorPanelMode,'single');
    assert.equal(readDesktop({floorWindows:true,floorPanelMode:'invalid'},[]).floorPanelMode,'single');
    const saved=readDesktop({floorPanelMode:'multiple',floorMode:'window'},[]);
    assert.equal(readDesktop(saved,[]).floorPanelMode,'multiple');
    assert.equal(saved.floorWindows,false);
});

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
    f.prefs.floorPanelMode='multiple';
    f.refresh();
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

ui('默认单开 · 不同楼之间互斥，桌面定位复用原面板，保留输入、独立尺寸和原桌面入口',async t=>{
    const f=setup(t);
    await f.key('writing',0).onclick();
    const first=f.pane('writing',0), draft=first.shadowRoot.querySelector('textarea');
    draft.value='旧楼输入';
    f.tool('writing','width',0).click();
    await f.key('writing').onclick();
    assert.deepEqual(visible(f),['1/amin.writing']);
    assert.equal(f.key('writing',0).getAttribute('aria-expanded'),'false');
    assert.ok(first.hidden && first.parentNode.hidden);
    await f.key('reading').onclick();
    assert.deepEqual(visible(f),['1/amin.reading']);
    assert.equal(f.rows[1].querySelector('[data-testid="floor-panels"]'),null);
    await f.key('writing',0).onclick();
    assert.deepEqual(visible(f),['0/amin.writing']);
    assert.equal(f.pane('writing',0),first);
    assert.equal(draft.value,'旧楼输入');
    assert.equal(first.shadowRoot.querySelector('.inline-pane').style.width,'75%');
    f.tool('writing','desktop',0).click();
    assert.deepEqual(f.desktop,[['amin.writing']]);
    assert.deepEqual(visible(f),['0/amin.writing']);
    assert.equal(await f.floors.openLatest('amin.writing'),true);
    assert.deepEqual(visible(f),['1/amin.writing']);
    assert.equal(f.mounted.length,3);
    assert.deepEqual(f.closed,[]);
});

ui('多开 · 等待确认的面板按点击次序插入，再开排到末尾，改回单开保留最后一次定位',async t=>{
    const gate=Promise.withResolvers();
    const f=setup(t,{beforeSingle:async id=>id==='amin.reading'?gate.promise:true});
    f.prefs.floorPanelMode='multiple';
    f.refresh();
    const opening=f.key('reading').onclick();
    await f.key('writing').onclick();
    const input=f.pane('writing').shadowRoot.querySelector('textarea');
    input.value='保留输入';
    gate.resolve(true);
    await opening;
    assert.deepEqual(visible(f),['1/amin.reading','1/amin.writing']);
    await f.key('reading').onclick();
    await f.key('reading').onclick();
    assert.deepEqual(visible(f),['1/amin.writing','1/amin.reading']);
    assert.equal(await f.floors.openLatest('amin.status'),true);
    assert.equal(await f.floors.openLatest('amin.writing'),true);
    assert.deepEqual(visible(f),['1/amin.writing','1/amin.reading','1/amin.status']);
    const batch=f.rows[1].querySelector('[data-testid="floor-panels"]');
    assert.ok(batch);
    f.prefs.floorPanelMode='single';
    f.refresh();
    assert.deepEqual(visible(f),['1/amin.writing']);
    assert.equal(batch.isConnected,false);
    batch.click();
    assert.deepEqual(visible(f),['1/amin.writing']);
    f.prefs.floorPanelMode='multiple';
    f.refresh();
    assert.deepEqual(visible(f),['1/amin.writing']);
    assert.equal(input.value,'保留输入');
    assert.equal(input.isConnected,true);
    assert.deepEqual(f.closed,[]);
});

ui('单开 · 异步挂载失败、再次点击取消和迟到完成都不抢走当前面板',async t=>{
    const slow=Promise.withResolvers(), cancel=Promise.withResolvers();
    let writing=0;
    const f=setup(t,{mount:id=>{
        if (id==='amin.status') throw Error('暂时无法加载');
        if (id==='amin.writing') return ++writing===1?cancel.promise:slow.promise;
    }});
    await f.key('reading').onclick();
    await assert.rejects(f.floors.openLatest('amin.status'),/暂时无法加载/);
    assert.deepEqual(visible(f),['1/amin.reading']);
    const pending=f.key('writing',0).onclick();
    assert.deepEqual(visible(f),['1/amin.reading']);
    await f.key('writing',0).onclick();
    cancel.resolve();
    await pending;
    assert.equal(f.pane('writing',0),null);
    const delayed=f.key('writing',0).onclick();
    assert.equal(await f.floors.openLatest('amin.reading'),true);
    slow.resolve();
    await delayed;
    assert.deepEqual(visible(f),['1/amin.reading']);
    await f.key('writing',0).onclick();
    assert.deepEqual(visible(f),['0/amin.writing']);
});

ui('单窗应用跨楼 · 新实例挂载失败不释放已确认切换的旧面板',async t=>{
    let calls=0;
    const f=setup(t,{confirm:()=>true,mount:()=>{if (++calls>1)throw Error('加载失败');}});
    await f.key('reading',0).onclick();
    const old=f.pane('reading',0);
    await assert.rejects(f.floors.openLatest('amin.reading'),/加载失败/);
    assert.equal(old.isConnected,true);
    assert.deepEqual(visible(f),['0/amin.reading']);
    assert.equal(f.floors.getSingle('amin.reading').host,old);
    assert.deepEqual(f.closed,[]);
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
