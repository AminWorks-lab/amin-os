// Synthetic managed chat surface and clock, no browser profile or host access.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFloors } from '../host/floors.js';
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
    get textContent(){return this.children.map(c=>c.textContent??c.nodeValue).join('');}
    set textContent(text){this.children=[{nodeType:3,nodeValue:text}];}
    matches(){return false;}
    append(...nodes){for (const n of nodes){this.children.push(n);n.parentNode=this;}}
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

function setup(summary=({index})=>index===1,openHistory,openApp=()=>assert.fail('不应打开主窗')) {
    let participant,n=0;
    const callbacks=new Map(), timers=new Map();
    function tick(queue=callbacks){for(const [id,fn] of queue){queue.delete(id);fn();}}
    const add=(queue,fn)=>{queue.set(++n,fn);return n;};
    const doc={
        createElement(tag){return new El(this,tag);},positions:{'amin.dice':0,'amin.scene':60,'amin.status':120},
        defaultView:{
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
        openHistory,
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
    return {apps,prefs,errors,opened,closed,summaries,runs,floors,messages,rows,toolbar,button,windows,unmount,
        tick,hold:()=>tick(timers),session,doc,scope};
}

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

test('单窗口应用 · 开启楼层多窗仍走主窗口，缺少存档回调不显示历史',()=>{
    const opened=[];
    const f=setup(undefined,undefined,(id,{floor})=>opened.push([id,floor.index]));
    f.apps[1].stores=['progress'];
    f.apps[1].floor.single=true;
    f.floors.reset(f.scope,f.apps,f.prefs);f.tick();
    assert.ok(!f.toolbar(1).find('floor-history'));
    f.button(0,'amin.scene').onclick();
    f.button(1,'amin.scene').onclick();
    assert.deepEqual(opened,[['amin.scene',0],['amin.scene',1]]);
    assert.deepEqual(f.opened,[]);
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

test('模拟托管楼层 · 多窗按打开次序保留，每个尺寸和折叠独立，关闭和单独停用不抹除其余草稿',async()=>{
    const f=setup();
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
