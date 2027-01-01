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
    const scope={key,context:()=>({mainApi:'host',generateRaw:async()=>'原连接'})};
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
