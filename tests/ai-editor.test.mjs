import test from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../apps/ai/index.js';
import { createAI, clearAI } from '../services/ai/index.js';

function element() {
    const doc = { createElement: tagName => ({
        tagName, ownerDocument: doc, children: [], dataset: {}, style: {}, value: '', classList: {toggle(){}},
        setAttribute(k,v){this[k]=v;},
        get isConnected(){return this.root || !!this.parent?.isConnected;},
        get options(){return this.children;},
        append(el){el.parent=this;this.children.push(el);},
        remove(){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;},
        replaceChildren(){for(const e of this.children)e.parent=null;this.children=[];},
        *all(){yield this;for(const e of this.children)yield* e.all();},
        querySelectorAll(tag){return [...this.all()].filter(e=>e.tagName===tag);},
    })};
    const root=doc.createElement('main');
    root.root=true;
    return root;
}
function fixture(key) {
    clearAI(key);
    const root=element(), control=new AbortController(), requests=[];
    let version=0, value=null;
    const store={
        read:()=>({version,value:structuredClone(value)}),
        async write(next,v){
            if(v!==version)throw Error('冲突');
            value=structuredClone(next);
            return {version:++version};
        },
    };
    const scope={key,accountKey:'synthetic-account',context:()=>({mainApi:'host',generateRaw:async()=>'原连接'})};
    const bind=id=>createAI({scope,manifest:{id},assertActive(){},signal:control.signal,confirm:()=>true,
        settings:()=>store.read().value,apps:()=>[{id:'amin.writing',name:'写作'}],
        fetchImpl:async(url,init)=>{
            requests.push([url,init]);
            return url.endsWith('/models')?Response.json({data:[{id:'demo'}]}):Response.json({choices:[{message:{content:'独立模型'}}]});
        }});
    const admin=bind('amin.ai').admin;
    const app=activate({store,host:{ai:admin},assertActive(){},signal:control.signal});
    const close=app.mount(root);
    function get(id){
        const el=[...root.all()].find(item=>item.dataset.testid==='ai-'+id);
        assert.ok(el,'找不到 '+id);return el;
    }
    return {control,store,root,close,requests,bind,admin,get,
        click: id=>get(id).onclick(),
        change(id,v){const e=get(id);e.value=v;(e.oninput??e.onchange)();},
    };
}
test('新建连接只复用纯净用户要求，原预设不变，可明确改选',async()=>{
    const f=fixture('新建连接隔离');
    await f.click('presets');
    await f.click('block-add');
    f.change('text-1','旧连接专用文字');
    await f.click('save');
    const original=f.store.read().value;
    await f.click('profiles');
    await f.click('new');
    const clean=f.get('use-preset').value;
    assert.notEqual(clean,original.presets[0].id);
    await f.click('new');
    assert.equal(f.get('use-preset').value,clean);
    f.change('use-preset',original.presets[0].id);
    await f.click('save');
    const {profiles,presets}=f.store.read().value;
    assert.deepEqual(profiles[0],original.profiles[0]);
    assert.deepEqual(profiles.map(p=>p.preset),[original.presets[0].id,clean,original.presets[0].id]);
    assert.equal(presets.length,2);
    assert.deepEqual(presets[0],original.presets[0]);
    assert.deepEqual(presets[1].blocks,[{type:'request',role:'user',enabled:true,text:''}]);
    f.close();
});
test('非用户角色实时提示但可保存，新连接不继承该角色',async()=>{
    const f=fixture('预设角色');
    await f.click('presets');
    const hint=f.get('request-role-hint');
    for(const role of ['assistant','user','system']){
        f.change('role-0',role);
        assert.equal(hint.hidden,role==='user');
    }
    await f.click('save');
    assert.equal(f.get('request-role-hint').hidden,false);
    assert.equal(f.store.read().value.presets[0].blocks[0].role,'system');
    await f.click('profiles');
    await f.click('new');
    await f.click('presets');
    assert.equal(f.get('role-0').value,'user');
    assert.equal(f.get('request-role-hint').hidden,true);
    f.close();
});
test('窗口从新建连接、设置本页密钥、拉取模型到分配应用，全程不把凭据交给存储',async()=>{
    const f=fixture('界面甲');
    await f.click('new');
    f.change('name','专用');
    f.change('mode','direct');
    f.change('base','https://mock.invalid/v1');
    f.change('params','{"temperature":0.3,"top_p":null}');
    await f.click('format');
    await f.click('save');
    const id=f.store.read().value.profiles[1].id;
    assert.equal(f.admin.hasKey(id),false);
    function typeSecret(text) { f.get('secret').value=text; }
    typeSecret('secret-example');
    await f.click('set-key');
    assert.equal(f.get('secret').value,'');
    assert.equal(f.admin.hasKey(id),true);
    await f.click('models');
    f.change('model-list','demo');
    await f.click('routes');
    f.change('route-amin.writing',id);
    await f.click('save');
    const config=f.store.read().value;
    assert.doesNotMatch(JSON.stringify(config),/secret-example/);
    assert.equal(config.defaultId,'host');
    assert.equal(config.profiles[1].model,'demo');
    assert.deepEqual(config.profiles[1].params,{temperature:0.3});
    assert.equal(await f.bind('amin.writing').generate('看模型'),'独立模型');
    assert.equal(await f.bind('amin.other').generate('对照'),'原连接');
    assert.equal(f.requests[1][1].headers.Authorization,'Bearer secret-example');
    await f.click('profiles');
    await f.click('remove');
    assert.match(f.get('notice').textContent,/更换默认/);
    await f.click('clear-key');
    assert.equal(f.admin.hasKey(id),false);
    typeSecret('未应用的密钥');
    const input=f.get('secret');
    f.control.abort();
    assert.equal(input.value,'');
    assert.equal(f.root.children.length,0);
});
test('编辑器管理预设，维护请求块和自定义文字；失效版本不能保存覆盖',async()=>{
    const f=fixture('界面乙');
    await f.click('presets');
    await f.click('preset-copy');
    f.change('preset-name','写作预设');
    await f.click('block-add');
    f.change('text-1','不扩写');
    await f.click('up-1');
    await f.click('save');
    const preset=f.store.read().value.presets.at(-1);
    assert.deepEqual(preset.blocks.map(block=>block.type),['text','request']);
    assert.equal(preset.blocks[0].text,'不扩写');
    await f.click('profiles');
    f.change('use-preset',preset.id);
    await f.click('save');
    await f.click('presets');
    await f.click('preset-delete');
    assert.match(f.get('notice').textContent,/仍被连接使用/);
    f.change('preset-name','旧修改');
    const {value,version}=f.store.read();
    value.presets[1].name='新名称';
    await f.store.write(value,version);
    await f.click('save');
    assert.match(f.get('notice').textContent,/冲突/);
    await f.click('reload');
    assert.equal(f.get('preset-name').value,'新名称');
    f.close();
});

test('设置窗口显式保存模板、移除参数、加密与解锁，另一聊天复制后仍需保存',async()=>{
    const store=new Map();
    const before=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
    Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
        setItem:(k,v)=>store.set(k,v),getItem:k=>store.get(k)??null,removeItem:k=>store.delete(k),
    }});
    try {
        const f=fixture('本机模板一');
        f.change('mode','direct');
        f.change('base','https://mock.invalid/v1');
        f.change('model','demo');
        f.change('params','{"temperature":0.9,"top_p":0.8}');
        f.change('param-name','temperature');
        await f.click('param-delete');
        await f.click('save');
        assert.deepEqual(f.store.read().value.profiles[0].params,{top_p:0.8});
        f.get('secret').value='mock-credential';
        await f.click('set-key');
        const pw='mock passphrase for test';
        f.get('passphrase').value=pw;
        await f.click('remember');
        await f.click('lock');
        assert.equal(f.admin.hasKey('host'),false);
        f.get('passphrase').value=pw;
        await f.click('unlock');
        assert.equal(f.admin.hasKey('host'),true);
        await f.click('defaults');
        await f.click('template-save');
        assert.doesNotMatch(JSON.stringify([...store]),/mock-credential|mock passphrase/);
        const other=fixture('本机模板二');
        await other.click('defaults');
        await other.click('template-copy');
        assert.equal(other.store.read().value,null);
        await other.click('save');
        const next=other.store.read().value;
        assert.equal(next.profiles.length,2);
        assert.equal(other.admin.hasKey(next.defaultId),false);
        assert.equal(other.admin.hasLocal(next.defaultId),false);
        await f.click('erase-all');
        await f.click('template-clear');
        assert.equal(store.size,0);
        f.close();other.close();
    } finally {
        if(before)Object.defineProperty(globalThis,'localStorage',before);
        else delete globalThis.localStorage;
    }
});
