import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { createAI } from '../services/ai/index.js';
import { blank } from '../services/ai/config.js';
import { activate } from '../apps/ai/index.js';

const disk = new Map();
Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:k=>disk.get(k) ?? null,setItem:(k,v)=>disk.set(k,v),removeItem:k=>disk.delete(k),
}});

function fixture(account=crypto.randomUUID()) {
    const config=blank(), p=config.profiles[0];
    Object.assign(p,{mode:'direct',base:'https://example.invalid/v1',model:'model-1',name:'临时直连',
        params:{temperature:.5,stop:'不要传播的文本'}});
    config.presets[0].blocks.unshift({type:'text',enabled:true,role:'system',text:'静态指令'},
        {type:'chat',enabled:true,role:'user',text:'不能保存的聊天选段'});
    config.routes.push({app:'amin.writing',id:'host'});
    const life=new AbortController(), calls=[], receipts=[];
    const host={mainApi:'openai',chatCompletionSettings:{chat_completion_source:'custom',
        custom_url:'https://example.invalid/v2',custom_model:'demo'}};
    const scope={key:crypto.randomUUID(),accountKey:account,context:()=>host};
    const state={host,scope,life,calls,receipts,value:config,p,version:1,accept:()=>true,
        response:()=>Response.json({data:[{id:'m'}]})};
    const bind=id=>createAI({
        manifest:{id},scope,signal:life.signal,assertActive(){},settings:()=>state.value,
        aiIdentity:()=>({instance:'test',version:state.version}),verifyAI:async()=>state.verify?.(),
        confirm:o=>{receipts.push(o);return state.accept(o);},
        apps:()=>[{id:'amin.writing',name:'写作'}],
        fetchImpl:async(url,init)=>{calls.push({url,init});return state.response();},
    });
    state.admin=bind('amin.ai').admin;
    state.writer=bind('amin.writing');
    state.publish=(options={})=>state.admin.editLibrary({token:state.admin.library().token,op:'new',
        source:'host',name:'配置一',...options});
    return state;
}

test('同账号多配置，改名、更新、删除和应用均不会自动改写原设置或继承密钥',async()=>{
    const f=fixture(), b=fixture(f.scope.accountKey), other=fixture();
    f.admin.setKey('host','synthetic-key');
    await f.admin.publish();
    const {id}=await f.publish();
    f.p.model='model-2';
    const second=await f.publish({name:'配置二'});
    assert.equal(other.admin.library().items.length,0);
    assert.equal(b.admin.library().items.length,2);
    assert.equal(b.admin.template().model,'model-1');
    await assert.rejects(f.publish(),/同名/);
    await f.publish({op:'rename',id,name:'一号'});
    const changed=await f.publish({op:'update',id,name:'一号'});
    assert.equal(changed.library.items[0].profile.model,'model-2');
    const next=await b.admin.applyLibrary({token:changed.library.token,id,asDefault:true},b.value);
    assert.notEqual(next.defaultId,'host');
    assert.equal(next.presets.at(-1).blocks.length,1);
    assert.deepEqual(next.profiles.at(-1).params,{temperature:.5});
    assert.equal(b.value.defaultId,'host');
    b.value=next;
    assert.equal(b.admin.hasKey(next.defaultId),false);
    assert.equal(b.admin.hasLocal(next.defaultId),false);
    await f.publish({id:second.id,op:'remove'});
    assert.equal(f.admin.library().items.length,1);
    assert.equal(b.admin.template().model,'model-1');
    assert.equal(f.calls.length+b.calls.length,0);
    assert.doesNotMatch(JSON.stringify(f.admin.library()),/synthetic-key|静态指令|聊天选段|不要传播|amin\.writing/);
});

test('静态预设和分配分别选择并二次确认，资料块清空，未选择时不覆盖本聊分配',async()=>{
    const f=fixture(), b=fixture(f.scope.accountKey);
    const {id,library}=await f.publish({apps:true,preset:true});
    const options={id,token:library.token};
    assert.deepEqual(library.items[0].apps,['amin.writing']);
    assert.match(JSON.stringify(library),/静态指令/);
    assert.doesNotMatch(JSON.stringify(library),/不能保存的聊天选段|不要传播的文本/);
    const plain=await b.admin.applyLibrary(options,b.value);
    assert.deepEqual(plain.routes,b.value.routes);
    assert.equal(plain.presets.at(-1).blocks.length,1);
    b.accept=()=>false;
    assert.equal(await b.admin.applyLibrary({...options,preset:true,apps:true},b.value),null);
    assert.match(b.receipts.at(-1).preview,/静态指令/);
    assert.match(b.receipts.at(-1).preview,/amin\.writing/);
    b.accept=()=>true;
    const withExtras=await b.admin.applyLibrary({...options,preset:true,apps:true},b.value);
    assert.equal(withExtras.routes[0].id,withExtras.profiles.at(-1).id);
    assert.equal(withExtras.defaultId,'host');
    assert.equal(withExtras.presets.at(-1).blocks[1].text,'');
    assert.notEqual(withExtras.presets.at(-1).id,'basic');
    assert.equal(b.value.routes[0].id,'host');
    assert.equal(b.calls.length,0);
});

test('另一窗口先保存、切换账号、当前聊天版本改变均拒绝迟到操作',async()=>{
    const f=fixture(), b=fixture(f.scope.accountKey);
    const {id,library}=await f.publish();
    f.accept=async()=>{await b.publish({name:'另一窗口'});return true;};
    await assert.rejects(f.publish({op:'remove',id}),{code:'CONFLICT'});
    await assert.rejects(f.admin.applyLibrary({id,token:library.token},f.value),{code:'CONFLICT'});
    assert.equal(b.admin.library().items.length,2);
    f.accept=()=>{f.version++;return true;};
    await assert.rejects(f.publish({op:'rename',id,name:'变化'}),{code:'CONFLICT'});
    f.accept=()=>{f.scope.accountKey='new-account';return true;};
    await assert.rejects(f.publish({op:'remove',id}),{code:'EXPIRED'});
    assert.equal(b.admin.library().items[0].profile.name,'配置一');
});

test('酒馆一键复制仅取公开地址和模型，不读取凭据、代理和额外请求体',async()=>{
    const f=fixture();
    const settings=f.host.chatCompletionSettings;
    Object.defineProperty(settings,'proxy_password',{get(){throw Error('不应读取');}});
    const next=await f.admin.copyHost(f.value);
    assert.equal(next.profiles.at(-1).model,'demo');
    assert.equal(next.profiles.at(-1).base,'https://example.invalid/v2');
    assert.equal(next.defaultId,'host');
    assert.equal(f.calls.length,0);
    settings.reverse_proxy='https://proxy.invalid';
    await assert.rejects(f.admin.copyHost(f.value),/代理/);
    settings.reverse_proxy='';
    f.accept=()=>{settings.custom_model='changed';return true;};
    await assert.rejects(f.admin.copyHost(f.value),{code:'MODEL_CHANGED'});
});

test('新建直连用单次密钥拉取模型，不读原连接的密钥，取消时停止请求',async()=>{
    const f=fixture();
    const draft={base:'https://new.invalid/v1',once:'one-request'};
    f.admin.setKey('host','saved-only');
    f.accept=()=>false;
    await assert.rejects(f.admin.models('host',undefined,draft),{code:'DECLINED'});
    assert.equal(f.calls.length,0);
    f.accept=()=>true;
    assert.deepEqual(await f.admin.models('host',undefined,draft),['m']);
    assert.equal(f.calls[0].init.headers.Authorization,'Bearer one-request');
    assert.equal(f.calls[0].url,draft.base+'/models');
    assert.doesNotMatch(JSON.stringify(f.receipts),/one-request|saved-only/);
    await f.admin.models('host');
    assert.equal(f.calls[1].init.headers.Authorization,'Bearer saved-only');
    const pause=Promise.withResolvers(),control=new AbortController();
    f.response=()=>pause.promise;
    const task=f.admin.models('host',control.signal,draft);
    await tick();
    control.abort();
    await assert.rejects(task,{code:'EXPIRED'});
    assert.ok(f.calls.at(-1).init.signal.aborted);
    pause.resolve(Response.json({data:[{id:'late'}]}));
});

test('清理结束任务不丢在途取消能力，任务摘要没有正文和密钥',async()=>{
    const f=fixture();
    f.admin.setKey('host','saved-only');
    f.response=()=>Response.json({choices:[{message:{content:'OK'}}]});
    await f.writer.generate('用户私有正文');
    const pause=Promise.withResolvers();
    f.response=()=>pause.promise;
    const result=f.writer.generate('用户私有正文');
    await tick();
    assert.equal(f.admin.tasks().length,2);
    f.admin.clearCompleted();
    assert.equal(f.admin.tasks().length,1);
    assert.equal(f.admin.tasks()[0].model,'model-1');
    assert.doesNotMatch(JSON.stringify(f.admin.tasks()),/用户私有正文|saved-only/);
    f.admin.cancel(f.admin.tasks()[0].id);
    await assert.rejects(result,{code:'EXPIRED'});
    pause.resolve(Response.json({}));
});

function mount(f) {
    const doc={createElement:tag=>({
        tag,ownerDocument:doc,children:[],dataset:{},style:{},classList:{toggle(){}},
        setAttribute(k,v){this[k]=v;},
        get isConnected(){return this===root||!!this.parent?.isConnected;},
        append(el){el.parent=this;this.children.push(el);},
        remove(){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;},
        replaceChildren(){for(const child of this.children)child.parent=null;this.children=[];},
        *all(){yield this;for(const child of this.children)yield*child.all();},
        querySelectorAll(type){return [...this.all()].filter(el=>el.tag===type);},
        get options(){return this.children;},
    })};
    const root=doc.createElement('main');
    const store={read:()=>({value:structuredClone(f.value),version:f.version}),async write(value,version){
        assert.equal(version,f.version);
        f.value=structuredClone(value);return {version:++f.version};
    }};
    const close=activate({store,signal:f.life.signal,assertActive(){},host:{ai:f.admin}}).mount(root);
    const get=id=>[...root.all()].find(el=>el.dataset.testid==='ai-'+id);
    return {get,close,click:id=>get(id).onclick(),change(id,value){
        const el=get(id);el.value=value;(el.onchange??el.oninput)?.();
    }};
}

test('两聊天设置界面保存、预览和应用命名配置，首次拉取时改地址使迟到列表失效',async()=>{
    const a=fixture(),b=fixture(a.scope.accountKey);
    const left=mount(a),right=mount(b);
    await left.click('library');
    left.change('library-name','专用模型');
    left.get('library-save-preset').checked=true;
    await left.click('library-new');
    await right.click('library');
    assert.match(right.get('library-preview').textContent,/静态指令/);
    right.get('library-use-preset').checked=true;
    right.get('library-default').checked=true;
    await right.click('library-apply');
    assert.equal(b.value.defaultId,'host');
    await right.click('save');
    assert.notEqual(b.value.defaultId,'host');
    assert.equal(b.value.profiles.at(-1).name,'专用模型');
    await right.click('new');
    right.change('mode','direct');
    right.change('base','https://first.invalid/v1');
    const pause=Promise.withResolvers();
    b.response=()=>pause.promise;
    const request=right.click('models');
    await tick();
    right.change('base','https://other.invalid/v1');
    pause.resolve(Response.json({data:[{id:'late'}]}));
    await request;
    assert.equal(right.get('model-list'),undefined);
    assert.ok(b.calls.at(-1).init.signal.aborted);
    left.close();right.close();
});
