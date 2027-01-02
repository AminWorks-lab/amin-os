// Synthetic managed chat surface and clock, no browser profile or host access.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFloors } from '../host/floors.js';
import { selection } from '../host/selection.js';
import { quickPanel,quickChoices } from '../ui/quick-actions.js';

class El {
    constructor(doc,tag) {
        this.ownerDocument=doc;
        this.tagName=tag.toUpperCase();
        this.children=[];this.dataset={};this.style={};this.attrs={};
        this.nodeType=1;this.isConnected=true;
    }
    setAttribute(k,v){this.attrs[k]=v;}
    getAttribute(k){return this.attrs[k];}
    removeAttribute(k){delete this.attrs[k];}
    get childElementCount(){return this.children.length;}
    get childNodes(){return this.children;}
    get firstChild(){return this.children[0];}
    get lastElementChild(){return this.children.at(-1);}
    get textContent(){return this.children.map(c=>c.textContent??c.nodeValue).join('');}
    set textContent(text){this.children=[{nodeType:3,nodeValue:text}];}
    matches(){return false;}
    append(...nodes){for (const n of nodes){this.children.push(n);n.parentNode=this;}}
    insertBefore(node,next){
        this.children=this.children.filter(n=>n!==node);
        this.children.splice(next?this.children.indexOf(next):this.children.length,0,node);
        node.parentNode=this;
    }
    after(node){this.parentNode.append(node);}
    replaceChildren(){for(const n of this.children)n.isConnected=false;this.children=[];}
    remove(){this.isConnected=false;this.parentNode.children=this.parentNode.children.filter(n=>n!==this);}
    contains(el){return this===el || this.children.some(c=>c.contains?.(el));}
    attachShadow(){this.shadowRoot=new El(this.ownerDocument,'shadow');return this.shadowRoot;}
    flatten(){return [this,...this.children.flatMap(n=>n.flatten?.()??[])];}
    find(key){return this.flatten().find(n=>n.dataset.testid===key);}
    querySelector(sel){return this.flatten().find(n=>'.'+n.className===sel);}
    querySelectorAll(){return this.flatten().filter(n=>n.dataset.aminApp);}
    focus(){this.ownerDocument.focus=this;}
    getBoundingClientRect(){
        const left=this.ownerDocument.positions[this.dataset.aminApp];
        return {left,right:left+50,top:0,bottom:40,width:50};
    }
}

function setup(summary=({index})=>index===1,openHistory,openApp=()=>assert.fail('不应打开主窗'),services={}) {
    let participant,n=0;
    const callbacks=new Map(), timers=new Map(), watchers=new Set();
    function tick(queue=callbacks){for(const [id,fn] of queue){queue.delete(id);fn();}}
    const add=(queue,fn)=>{queue.set(++n,fn);return n;};
    const doc={
        createElement(tag){return new El(this,tag);},positions:{'amin.dice':0,'amin.scene':60,'amin.status':120},
        defaultView:{
            MutationObserver:class {
                constructor(callback){this.callback=callback;}
                observe(target){this.target=target;watchers.add(this);}
                disconnect(){watchers.delete(this);}
            },
            requestAnimationFrame:fn=>add(callbacks,fn),cancelAnimationFrame:id=>callbacks.delete(id),
            setTimeout:fn=>add(timers,fn),clearTimeout:id=>timers.delete(id),
            getComputedStyle:()=>({display:'block',opacity:'1'}),
        },
    };
    const surface={protocolVersion:1,isManagedOwnershipRequired:()=>true,
        registerParticipant(handler){participant=handler;return ()=>{};}};
    const messages=[{mes:'第一层'},{mes:'第二层'},{mes:'内部',is_system:true}];
    const scope={key:'chat',context:()=>({chat:messages})};
    const errors=[],opened=[],closed=[],summaries=[],runs=[];
    const names=['amin.dice','amin.scene','amin.status'];
    const apps=names.map(id=>({id,name:id,enabled:true,floorVisible:true,compatible:true,surfaces:['floor'],floor:{label:id}}));
    let prefs={floorWindows:true,floorCount:2,quickActions:['d20','advance10']};
    const session={
        appearance:()=>structuredClone(prefs),
        async setAppearance(next){prefs=next;floors.reset(scope,apps,prefs);},
        async mount(id,root,options,signal){
            opened.push([id,options.floor.index,options.floor.text]);
            assert.equal(options.inline,true);
            const input=doc.createElement('textarea');input.dataset.testid='draft';
            root.append(input);
            return ()=>{assert.ok(signal.aborted);closed.push([id,options.floor.index]);};
        },
        async quick(owner,key,{floor}){floor?.assertActive();runs.push([owner,key,floor?.index]);return {message:'完成'};},
    };
    const floors=createFloors(doc,surface,openApp,err=>errors.push(err.message),{
        openHistory,...services,
        session:()=>session, styleURL:'mock', summary, openSummary:f=>summaries.push(f.index),
    });
    floors.reset(scope,apps,prefs);
    const unmount=[];
    const rows=messages.map((m,i)=>{
        const el=doc.createElement('div'),area=doc.createElement('div');
        el.setAttribute('mesid',String(i));area.className='mes_text';area.textContent=m.mes;
        el.append(area);unmount.push(participant.didMount({element:el}));return el;
    });
    tick();
    const toolbar=i=>rows[i].querySelector('.amin-platform-actions');
    const button=(i,id)=>toolbar(i).querySelectorAll().find(n=>n.dataset.aminApp===id);
    const windows=i=>rows[i].querySelector('.amin-floor-stack')?.children??[];
    function rendered(i) {
        for (const watcher of watchers) if (watcher.target===rows[i]) watcher.callback();
        tick();
    }
    function remount(i) {unmount[i]();unmount[i]=participant.didMount({element:rows[i]});tick();}
    return {apps,prefs,errors,opened,closed,summaries,runs,floors,messages,rows,toolbar,button,windows,unmount,
        tick,hold:()=>tick(timers),session,doc,scope,watchers,rendered,remount};
}

test('同聊切候选早于正文渲染 · 旧按钮、重新挂载和最新楼入口都不能交付旧正文',async()=>{
    const f=setup();
    const id='amin.reading';
    f.apps[0].id=id;
    f.apps[0].floor.single=true;
    f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
    const old=f.button(1,id);
    const previous=f.floors.latest(id);
    Object.assign(f.messages[1],{mes:'New candidate',swipe_id:1});
    const scope={...f.scope,reason:'message'};
    f.floors.reset(scope,f.apps,f.prefs);f.tick();
    await old.onclick();
    assert.throws(previous.assertActive,{code:'EXPIRED'});
    assert.throws(()=>f.floors.latest(id),{code:'MISSING'});
    assert.ok(!f.toolbar(1) && f.toolbar(0));
    f.remount(1);
    assert.ok(!f.toolbar(1));
    assert.equal(f.watchers.size,1);
    assert.deepEqual(f.opened,[]);
    f.rows[1].querySelector('.mes_text').textContent='经过酒馆过滤的正文';
    f.rendered(1);
    assert.equal(f.watchers.size,0);
    await f.button(1,id).onclick();
    assert.deepEqual(f.opened,[[id,1,'经过酒馆过滤的正文']]);
    assert.equal(f.floors.latest(id).candidateId,2);
    f.floors.dispose();
});

test('静默编辑和换楼 · 原节点内容更新后恢复；跨聊天等到相同文本重新渲染才恢复',async()=>{
    const f=setup(), id='amin.scene';
    const area=f.rows[1].querySelector('.mes_text');
    f.messages[1].mes='原文修改';
    await f.button(1,id).onclick();
    f.tick();
    assert.ok(!f.toolbar(1));
    assert.deepEqual(f.opened,[]);
    area.firstChild.nodeValue='显示文本';
    f.rendered(1);
    assert.equal(f.floors.latest(id).text,'显示文本');
    f.rows[1].setAttribute('mesid','0');
    f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
    assert.ok(!f.toolbar(1));
    area.textContent='显示文本';
    f.rendered(1);
    await f.button(1,id).onclick();
    assert.deepEqual(f.opened,[[id,0,'显示文本']]);
    f.floors.reset({...f.scope,key:'other'},f.apps,f.prefs);f.tick();
    assert.ok(!f.toolbar(1));
    area.textContent='显示文本';
    f.rendered(1);
    assert.ok(f.toolbar(1));
    f.floors.dispose();
    assert.equal(f.watchers.size,0);
});

test('同文候选 · 等待嵌套正文重绘，纯元数据更新无需重复渲染',()=>{
    const f=setup(), area=f.rows[1].querySelector('.mes_text');
    const text=f.doc.createElement('p');
    text.textContent='相同显示';
    area.replaceChildren();area.append(text);
    f.floors.latest('amin.scene');
    f.messages[1].swipe_id=1;
    f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
    assert.ok(!f.toolbar(1));
    text.textContent='相同显示';
    f.rendered(1);
    assert.equal(f.floors.latest('amin.scene').candidateId,2);
    f.messages[1].gen_finished=123;
    f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
    assert.ok(f.toolbar(1));
    f.floors.dispose();
});

test('存档与历史 · 只从最新非系统楼直达，旧回调在新楼到来后失效',async()=>{
    const opened=[];
    const f=setup(undefined,floor=>opened.push(floor));
    const get=i=>f.toolbar(i)?.find('floor-history');
    const reset=()=>{f.floors.reset(f.scope,f.apps,f.prefs);f.tick();};
    assert.ok(!get(1));
    const app=f.apps[1];
    app.stores=['progress'];
    reset();
    assert.ok(!get(0) && get(1) && !get(2));
    await get(1).onclick();
    assert.equal(opened[0].index,1);
    assert.equal(opened[0].text,'第二层');
    for (const [owner,key] of [[f.prefs,'floorSaves'],[app,'enabled'],[app,'compatible'],[app,'floorVisible']]) {
        owner[key]=false;reset();
        assert.ok(!get(1));
        owner[key]=true;reset();
        assert.ok(get(1));
    }
    f.messages.push({mes:'新楼'});
    await get(1).onclick();
    assert.equal(opened.length,1);
    assert.throws(opened[0].assertActive,/最新楼层/);
    reset();
    assert.ok(!get(1));
    f.floors.dispose();
});

test('单窗口应用 · 仅明确选择主窗时走主窗口，缺少存档回调不显示历史',()=>{
    const opened=[];
    const f=setup(undefined,undefined,(id,{floor})=>opened.push([id,floor.index]));
    f.apps[1].stores=['progress'];
    f.apps[1].floor.single=true;
    f.prefs.floorWindows=false;
    f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
    assert.ok(!f.toolbar(1).find('floor-history'));
    f.button(0,'amin.scene').onclick();
    f.button(1,'amin.scene').onclick();
    assert.deepEqual(opened,[['amin.scene',0],['amin.scene',1]]);
    assert.deepEqual(f.opened,[]);
    f.floors.dispose();
});

test('默认楼内展开 · 按钮切换保留草稿和尺寸，朗读不自动播放，回收楼层同时释放面板',async()=>{
    const f=setup();
    delete f.prefs.floorWindows;
    f.apps[0].floor.action='play';
    f.apps[0].floor.single=true;
    const mount=f.session.mount;
    f.session.mount=(id,root,opts,signal)=>{
        assert.equal(opts.action,undefined);
        return mount(id,root,opts,signal);
    };
    f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
    const key=f.button(1,'amin.dice');
    await key.onclick();
    assert.equal(key.getAttribute('aria-expanded'),'true');
    const [pane]=f.windows(1);
    const draft=pane.shadowRoot.find('draft');
    draft.value='不丢失';
    pane.shadowRoot.find('inline-width').onclick();
    await key.onclick();
    assert.equal(key.getAttribute('aria-expanded'),'false');
    assert.ok(pane.hidden && pane.parentNode.hidden);
    await f.button(1,'amin.scene').onclick();
    assert.ok(pane.hidden && !pane.parentNode.hidden);
    await key.onclick();
    assert.equal(pane.hidden,false);
    assert.equal(pane.shadowRoot.find('draft').value,'不丢失');
    assert.equal(pane.shadowRoot.querySelector('.inline-pane').style.width,'75%');
    assert.equal(f.opened.length,2);
    assert.equal(f.floors.latest('amin.dice').text,'第二层');
    f.unmount[1]();
    assert.equal(f.closed.length,2);
    assert.deepEqual(f.errors,[]);
    f.floors.dispose();
});

test('单窗跨楼 · 拒绝保留旧面板，同意后释放，主窗也能要求释放',async()=>{
    let allow=false, desktop=true;
    const f=setup(undefined,undefined,undefined,{
        confirm:async()=>allow,beforeSingle:async()=>desktop,
    });
    const id='amin.scene';
    f.apps[1].floor.single=true;
    f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
    await f.button(0,id).onclick();
    assert.ok(f.floors.hasSingle(id));
    await f.button(1,id).onclick();
    assert.equal(f.windows(1).length,0);
    allow=true;desktop=false;
    await f.button(1,id).onclick();
    assert.equal(f.windows(0).length,1);
    desktop=true;
    await f.button(1,id).onclick();
    assert.equal(f.windows(0).length,0);
    assert.equal(f.windows(1).length,1);
    assert.ok(f.floors.closeSingle(id));
    assert.ok(!f.floors.hasSingle(id));
    assert.deepEqual(f.closed,[[id,0],[id,1]]);
    assert.deepEqual(f.errors,[]);
    f.floors.dispose();
});

test('面板打开失败只在当前楼提示，重试后可以正常打开',async()=>{
    const f=setup();
    const mount=f.session.mount;
    f.session.mount=async()=>{throw Error('本楼面板暂时不可用');};
    const key=f.button(0,'amin.scene');
    await key.onclick();
    const alert=f.toolbar(0).querySelector('.amin-floor-result');
    assert.equal(alert.textContent,'本楼面板暂时不可用');
    assert.equal(key.getAttribute('aria-expanded'),'false');
    assert.equal(f.windows(0).length,0);
    assert.deepEqual(f.errors,[]);
    f.session.mount=mount;
    await key.onclick();
    assert.equal(alert.hidden,true);
    assert.equal(f.windows(0).length,1);
    f.floors.dispose();
});

test('切聊天时取消挂载，迟到的清理函数只释放过期面板',async()=>{
    const f=setup();
    let finish,signal,closed=0;
    f.session.mount=(id,root,opts,s)=>{
        signal=s;
        return new Promise(resolve=>{finish=resolve;});
    };
    const pending=f.button(0,'amin.scene').onclick();
    f.floors.reset({...f.scope,key:'other'},f.apps,f.prefs);f.tick();
    assert.ok(signal.aborted);
    assert.equal(f.windows(0).length,0);
    assert.ok(!f.toolbar(0));
    finish(()=>closed++);
    await pending;
    assert.equal(closed,1);
    assert.deepEqual(f.errors,[]);
    f.floors.dispose();
});

test('单窗跨楼 · 等待确认期间回收目标楼层不应关闭原来的草稿',async()=>{
    let finish;
    const f=setup(undefined,undefined,undefined,{
        confirm:()=>new Promise(resolve=>{finish=resolve;}),
    });
    const id='amin.scene';
    f.apps[1].floor.single=true;
    f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
    await f.button(0,id).onclick();
    const pending=f.button(1,id).onclick();
    f.unmount[1]();
    finish(true);
    await pending;
    assert.equal(f.windows(0).length,1);
    assert.deepEqual(f.closed,[]);
    f.floors.dispose();
});

test('全聊天单开 · 历史和变更与应用互斥，加载失败不误收起已打开的面板',async()=>{
    const f=setup(undefined,()=>assert.fail('不应打开主窗'));
    f.apps[1].stores=['progress'];
    let fail=true;
    f.session.mountHistory=async()=>{if(fail)throw Error('历史尚未就绪');};
    f.session.turnSummaries=async()=>({detail:()=>fail?null:{versions:[]}});
    f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
    const visible=()=>[...f.windows(0),...f.windows(1)].filter(w=>!w.hidden).map(w=>w.dataset.floorWindow);
    const open=type=>f.toolbar(1).find('floor-'+type).onclick();
    await f.button(0,'amin.scene').onclick();
    await open('history');
    await open('summary');
    assert.deepEqual(visible(),['amin.scene']);
    assert.equal(f.windows(1).length,0);
    fail=false;
    await open('history');
    assert.deepEqual(visible(),['history']);
    assert.equal(f.button(0,'amin.scene').getAttribute('aria-expanded'),'false');
    await open('summary');
    assert.deepEqual(visible(),['summary']);
    assert.equal(f.toolbar(1).find('floor-history').getAttribute('aria-expanded'),'false');
    assert.equal(f.toolbar(1).find('floor-panels'),undefined);
    await f.floors.openLatest('amin.dice');
    assert.deepEqual(visible(),['amin.dice']);
    assert.equal(f.toolbar(1).find('floor-summary').getAttribute('aria-expanded'),'false');
    await open('history');
    assert.deepEqual(visible(),['history']);
    assert.deepEqual(f.errors,[]);
    f.floors.dispose();
});

test('楼内历史和变更 · 同楼并列，新楼或切换候选后回收相应面板',async()=>{
    const f=setup(undefined,()=>assert.fail('不应打开主窗'));
    f.prefs.floorPanelMode='multiple';
    f.apps[1].stores=['progress'];
    let source,closed=false;
    f.session.mountHistory=(host,floor,signal)=>{
        source=floor;
        return ()=>{closed=signal.aborted;};
    };
    f.session.turnSummaries=async()=>({detail:()=>({versions:[]})});
    const refresh=()=>{f.floors.reset(f.scope,f.apps,f.prefs);f.tick();};
    refresh();
    await f.toolbar(1).find('floor-history').onclick();
    await f.toolbar(1).find('floor-summary').onclick();
    assert.deepEqual(f.windows(1).map(w=>w.dataset.floorWindow),['history','summary']);
    assert.ok(f.windows(1).every(w=>!w.hidden));
    assert.deepEqual(f.summaries,[]);
    assert.ok(f.windows(1)[1].shadowRoot.find('turn-view'));
    f.messages.push({mes:'新楼'});
    refresh();
    assert.throws(source.assertActive,/最新楼层/);
    assert.ok(closed);
    assert.equal(f.windows(1).length,1);
    f.messages[1].swipe_id=1;
    refresh();
    assert.equal(f.windows(1).length,0);
    assert.deepEqual(f.errors,[]);
    f.floors.dispose();
});

test('本楼变更异步出现、改名或消失时，原历史和快捷按钮保持可用',async()=>{
    let label=false;
    const f=setup(({index})=>index===1 && label,()=>assert.fail('不应打开主窗'));
    f.apps[1].stores=['progress'];
    f.session.mountHistory=()=>()=>{};
    const refresh=()=>{f.floors.reset(f.scope,f.apps,f.prefs);f.tick();};
    refresh();
    const history=f.toolbar(1).find('floor-history');
    const quick=f.toolbar(1).find('floor-quick-d20');
    await history.onclick();
    const [panel]=f.windows(1);
    for (label of ['变更 · 1','变更 · 2',false]) {
        refresh();
        assert.equal(f.toolbar(1).find('floor-history'),history);
        assert.equal(f.toolbar(1).find('floor-quick-d20'),quick);
        assert.equal(f.windows(1)[0],panel);
        await history.onclick();
        assert.equal(panel.hidden,true);
        await history.onclick();
        assert.equal(panel.hidden,false);
    }
    assert.deepEqual(f.errors,[]);
    f.floors.dispose();
});

test('本楼变更 · 同一聊天刷新按钮标题和数量，不打断快捷操作',async()=>{
    let label=true;
    const f=setup(({index})=>index===1 && label);
    const get=()=>f.toolbar(1).find('floor-summary');
    assert.equal(get().textContent,'本楼变更');
    for (label of ['变更 · 2','变更 · 1',false]) {
        f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
        if (label) {
            assert.equal(get().title,label);
            assert.equal(get().textContent,label);
            await get().onclick();
        } else assert.equal(get(),undefined);
    }
    assert.deepEqual(f.summaries,[1,1]);
    await f.toolbar(1).find('floor-quick-d20').onclick();
    assert.deepEqual(f.runs,[['amin.dice','d20',1]]);
    f.floors.dispose();
});

test('模拟托管楼层 · 仅最新非系统楼有快捷动作，按需挂只读变更入口和回收验证',async()=>{
    const f=setup();
    assert.ok(!f.toolbar(2) && !f.toolbar(0).find('floor-quick-d20'));
    await f.toolbar(1).find('floor-quick-d20').onclick();
    await f.toolbar(1).find('floor-summary').onclick();
    assert.deepEqual(f.runs,[['amin.dice','d20',1]]);
    assert.deepEqual(f.summaries,[1]);
    const old=f.floors.latest('amin.scene');
    f.messages[1].swipe_id=1;
    assert.throws(old.assertActive,/变化/);
    await f.toolbar(1).find('floor-summary').onclick();
    assert.equal(f.summaries.length,1);
    f.unmount[1]();
    assert.ok(!f.toolbar(1));
    f.floors.dispose();
    assert.ok(!f.toolbar(0));
});

test('托管楼层 · 静默删除和追加只回收身份变化的进度面板，独立工具不重挂',async()=>{
    const f=setup();
    const modes=[];
    const mount=f.session.mount;
    const id='amin.scene';
    f.apps[1].stores=['progress'];
    f.scope.assertActive=()=>{};
    f.session.mount=(owner,root,opts,signal)=>{
        if (owner===id) modes.push(selection(f.scope,opts.floor).readOnly);
        return mount(owner,root,opts,signal);
    };
    await f.button(0,'amin.dice').onclick();
    const [independent]=f.windows(0);
    independent.shadowRoot.find('draft').value='保留输入';
    await f.button(0,id).onclick();
    assert.deepEqual(modes,[true]);
    // The host revokes a row lease, without emitting MESSAGE_DELETED or resetting the scope.
    f.messages.splice(1);
    f.unmount[1]();
    f.tick();
    assert.deepEqual(f.closed,[[id,0]]);
    assert.equal(f.button(0,id).getAttribute('aria-expanded'),'false');
    await f.button(0,id).onclick();
    assert.deepEqual(modes,[true,false]);
    // The next click can arrive before the new row is projected.
    f.messages.push({mes:'新楼'});
    await f.button(0,id).onclick();
    assert.deepEqual(modes,[true,false,true]);
    assert.deepEqual(f.closed,[[id,0],[id,0]]);
    assert.equal(f.windows(0)[0],independent);
    assert.equal(independent.shadowRoot.find('draft').value,'保留输入');
    assert.deepEqual(f.errors,[]);
    f.floors.dispose();
});

test('模拟托管楼层 · 多窗按打开次序保留，每个尺寸和折叠独立，关闭和单独停用不抹除其余草稿',async()=>{
    const f=setup();
    f.prefs.floorPanelMode='multiple';
    f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
    f.button(0,'amin.scene').onclick();
    f.button(1,'amin.dice').onclick();
    f.button(1,'amin.scene').onclick();
    await Promise.resolve();
    const [first,second]=f.windows(1);
    assert.deepEqual(f.opened,[['amin.scene',0,'第一层'],['amin.dice',1,'第二层'],['amin.scene',1,'第二层']]);
    const draft=second.shadowRoot.find('draft');draft.value='未保存的第二楼草稿';
    second.shadowRoot.find('inline-width').onclick();
    second.shadowRoot.find('inline-height').onclick();
    second.shadowRoot.find('inline-align').onclick();
    second.shadowRoot.find('inline-fold').onclick();
    assert.equal(second.shadowRoot.querySelector('.inline-pane').style.width,'75%');
    assert.equal(first.shadowRoot.querySelector('.inline-pane').style.width,'100%');
    assert.equal(second.shadowRoot.querySelector('.inline-content').hidden,true);
    f.button(1,'amin.scene').onclick();
    assert.equal(f.windows(1).length,2);
    assert.equal(second.shadowRoot.querySelector('.inline-content').hidden,false);
    first.shadowRoot.find('inline-close').onclick();
    assert.equal(f.windows(1).length,1);
    assert.equal(f.windows(1)[0].shadowRoot.find('draft').value,draft.value);
    assert.equal(f.windows(0).length,1);
    f.apps[1].enabled=false;
    f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
    assert.deepEqual(f.closed,[['amin.dice',1],['amin.scene',0],['amin.scene',1]]);
    assert.equal(f.windows(1).length,0);
    f.floors.dispose();
});

test('模拟托管楼层 · 长按跨更多排序和键盘恢复，排序不重挂窗口，拖动不误开',async()=>{
    const f=setup();
    const key=f.button(1,'amin.dice');
    f.button(1,'amin.scene').onclick();
    const pane=f.windows(1)[0];
    const event={pointerId:1,button:0,clientX:25,clientY:12,preventDefault(){},stopPropagation(){}};
    key.onpointerdown(event);f.hold();
    key.onpointermove({...event,clientX:132});
    key.onpointerup(event);key.onclick({detail:1});
    await Promise.resolve();
    assert.deepEqual(f.session.appearance().floorOrder,['amin.scene','amin.status','amin.dice']);
    assert.equal(f.opened.length,1);
    assert.equal(f.windows(1)[0],pane);
    const current=f.button(1,'amin.dice');
    current.onkeydown({...event,key:'Home',altKey:true});
    await Promise.resolve();
    assert.deepEqual(f.session.appearance().floorOrder,['amin.dice','amin.scene','amin.status']);
    assert.equal(f.button(0,'amin.dice'),f.toolbar(0).children[0]);
    assert.equal(f.windows(1)[0],pane);
    assert.deepEqual(f.errors,[]);
    f.floors.dispose();
});

test('模拟托管楼层 · 首页和楼层共享动作回执，防止并行重复提交',async()=>{
    const f=setup();
    const home=f.doc.createElement('div');
    const off=quickPanel(home,f.session,quickChoices(f.apps,['d20']));
    const promise=home.find('home-quick-d20').onclick();
    await f.toolbar(1).find('floor-quick-d20').onclick();
    await promise;
    assert.equal(f.runs.length,1);
    assert.match(f.toolbar(1).textContent,/完成/);
    off();f.floors.dispose();
});
