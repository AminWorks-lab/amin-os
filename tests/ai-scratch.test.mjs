import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { checkCommit, emptyRecord } from '../core/storage.js';
import { createShell } from '../ui/shell.js';
import { bindServices } from '../host/tavern.js';
import { blank } from '../services/ai/config.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const run = (name,body) => test('AI 临时草稿 · '+name,{skip:!dom},body);
const id='amin.ai';
const directory=createDirectory(catalog,contracts);
const diskCache=new Map();
Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>diskCache.get(key)??null,setItem:(key,value)=>diskCache.set(key,value),removeItem:key=>diskCache.delete(key),
}});

async function fixture(t) {
    const {window}=new dom.JSDOM('<main></main>',{pretendToBeVisual:true});
    const shell=createShell({document:window.document,directory});
    const shadow=window.document.getElementById('amin-platform').shadowRoot;
    let session,controller,current;
    const slots=new Map();
    const find=name=>Array.from(shadow.querySelectorAll('[data-testid="'+name+'"]')).find(n=>!n.closest('.desk-stash'));
    const get=name=>{const el=find(name);assert.ok(el,name);return el;};
    const edit=(name,value)=>{
        const el=get('ai-'+name);
        el.value=value;
        el.dispatchEvent(new window.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
    };
    async function open(key='A',reason='message') {
        controller?.abort();
        controller=new AbortController();
        const signal=controller.signal;
        const scope={key,label:key,reason,context:()=>({mainApi:'mock',chat:[{mes:'合成'}]}),
            assertActive(){signal.throwIfAborted();}};
        shell.setScope(scope,null,signal);
        if(!slots.has(key)) {
            const disk={...emptyRecord(key),revision:1,token:'initial',apps:{[id]:{enabled:true,instance:'i-'+key}}};
            slots.set(key,{disk,drafts:new Map()});
        }
        const slot=current=slots.get(key);
        const storage={
            async load(){return structuredClone(slot.disk);},
            async commit(previous,next,verify){verify();checkCommit(previous,next,slot.disk);slot.disk=structuredClone(next);},
        };
        session=await openSession({scope,directory,contracts,storage,signal,drafts:slot.drafts,
            changed:shell.changed,report:shell.report,confirm:shell.confirm,committed(){},bindServices});
        shell.setScope(scope,session,signal);
        await shell.openApp(id);
    }
    t.after(()=>{controller?.abort();shell.dispose();window.close();});
    await open('A','chat');
    return {find,get,edit,open,slot:()=>current,scratch:()=>current.drafts.get(id)?.memory.draft,
        click:name=>get(name).onclick(),refresh:()=>shell.openApp(id,{reload:true}),
        manage:op=>session.manage(id,op),snapshot:()=>session.snapshot().apps.find(app=>app.id===id)};
}

run('连接页直达，参数与诊断默认收起，切页清除密钥输入但保留修改',async t=>{
    const h=await fixture(t);
    assert.equal(h.get('ai-tabs').querySelectorAll('[role=tab]').length,5);
    assert.equal(h.get('ai-tab-view').getAttribute('aria-selected'),'true');
    h.edit('mode','direct');
    h.edit('base','https://qa.invalid/v1');
    h.edit('model','dev');
    assert.equal(h.get('ai-advanced').open,false);
    await h.click('ai-save');
    assert.equal(h.get('ai-diagnostics').open,false);
    h.edit('secret','mock-value');
    const input=h.get('ai-secret');
    h.edit('name','临时');
    await h.click('ai-tab-library');
    assert.equal(input.value,'');
    assert.equal(h.get('ai-defaults').open,false);
    await h.click('ai-tab-view');
    assert.equal(h.get('ai-name').value,'临时');
    assert.equal(h.find('ai-secret'),undefined);
    await h.click('ai-save');
    assert.equal(h.get('ai-secret').value,'');
});

run('暂放后同聊 message 重建找回名称，未写入业务设置，显式放弃后不复活',async t=>{
    const h=await fixture(t);
    h.edit('name','CUSTOM');
    await h.click('park-app');
    await h.open();
    assert.equal(h.get('ai-name').value,'CUSTOM');
    assert.ok(h.snapshot().draft);
    assert.equal(h.slot().disk.data[id],undefined);
    assert.match(h.get('ai-state').textContent,/保存/);
    await h.click('ai-reload');
    assert.equal(h.scratch(),undefined);
    await h.click('park-app');
    await h.open();
    assert.equal(h.get('ai-name').value,'酒馆默认');
});

run('切聊天隔离，恢复新增连接、分配与消息块，显式保存后清除临时信息',async t=>{
    const h=await fixture(t);
    await h.click('ai-new');
    h.edit('name','AI A');
    h.edit('mode','direct');
    h.edit('base','https://qa.invalid/v1');
    h.edit('model','dev');
    h.edit('params','{"temperature":0.4}');
    const profile=h.get('ai-profile').value;
    await h.click('ai-tab-routes');
    h.edit('route-amin.writing',profile);
    await h.click('ai-tab-presets');
    await h.click('ai-block-add');
    h.edit('text-1','仅合成测试');
    await h.open('B','chat');
    assert.equal(h.get('ai-name').value,'酒馆默认');
    await h.open('A','chat');
    assert.equal(h.get('ai-text-1').value,'仅合成测试');
    await h.click('ai-tab-view');
    assert.equal(h.get('ai-name').value,'AI A');
    assert.equal(h.get('ai-model').value,'dev');
    await h.click('ai-save');
    assert.equal(h.scratch(),undefined);
    const {value}=h.slot().disk.data[id];
    assert.equal(value.routes[0].id,profile);
    assert.equal(value.profiles[1].params.temperature,0.4);
    assert.equal(value.presets[0].blocks[1].text,'仅合成测试');
});

run('口令、密钥、含凭据地址和可疑参数不进入临时草稿，仍可找回其他编辑',async t=>{
    const h=await fixture(t);
    h.edit('mode','direct');
    h.edit('base','https://qa.invalid/v1');
    h.edit('model','qa');
    await h.click('ai-save');
    h.edit('secret','mock-remember-key');
    await h.click('ai-set-key');
    h.edit('secret','another-test-key');
    h.edit('passphrase','private-passphrase');
    h.edit('name','安全字段');
    const hidden=/hidden-password|test-secret|sensitive-value|another-test-key|mock-remember-key|private-passphrase|one-use-secret/;
    assert.doesNotMatch(JSON.stringify(h.scratch()),hidden);
    h.edit('base','https://user:hidden-password@qa.invalid/v1?token=test-secret');
    h.edit('params','{"Authorization":"Bearer sensitive-value"}');
    assert.doesNotMatch(JSON.stringify(h.scratch()),hidden);
    await h.click('park-app');
    await h.open();
    assert.equal(h.get('ai-name').value,'安全字段');
    assert.doesNotMatch(h.get('ai-base').value+h.get('ai-params').value,hidden);
    assert.match(h.get('ai-state').textContent,/未暂存|未保留|重新填写/);
    h.edit('model-once','one-use-secret');
    assert.doesNotMatch(JSON.stringify(h.scratch()),hidden);
    h.edit('timeout','45');
    assert.doesNotMatch(JSON.stringify(h.scratch()),hidden);
});

run('恢复过的草稿不参与宿主生成，只有保存后才会改变配置',async t=>{
    const h=await fixture(t);
    h.edit('mode','direct');
    h.edit('base','https://qa.invalid/v1');
    h.edit('model','draft-model');
    await h.click('park-app');
    await h.open();
    const calls=[];
    const owner=new AbortController();
    t.after(()=>owner.abort());
    const {host}=await bindServices({id:'amin.writing',permissions:['generate']},{
        key:'A',context:()=>({mainApi:'mock',generateRaw:async request=>{calls.push(request.prompt);return '模拟回答';}}),
    },{signal:owner.signal,assertActive(){},confirm:()=>true,settings:()=>h.slot().disk.data[id]?.value??null});
    assert.equal(await host.generate('测试'),'模拟回答');
    assert.deepEqual(calls,['测试']);
    await h.click('ai-save');
    assert.equal(h.slot().disk.data[id].value.profiles[0].model,'draft-model');
    assert.equal(h.scratch(),undefined);
});

run('收到其他页面的新版本时保留旧草稿供核对并禁止覆盖，重载后丢弃',async t=>{
    const h=await fixture(t);
    h.edit('name','OLD');
    const fresh=blank();
    fresh.profiles[0].name='NEW';
    h.slot().disk.data[id]={schema:1,version:1,value:fresh};
    await h.click('park-app');
    await h.open();
    assert.equal(h.get('ai-name').value,'OLD');
    assert.equal(h.get('ai-save').disabled,true);
    assert.match(h.get('ai-state').textContent,/核对/);
    await h.refresh();
    assert.equal(h.get('ai-name').value,'NEW');
    assert.equal(h.scratch(),undefined);
    assert.equal(h.slot().disk.data[id].value.profiles[0].name,'NEW');
});

run('卸载与重新安装清除原安装的草稿，不污染同一聊天的新实例',async t=>{
    const h=await fixture(t);
    h.edit('name','OLD');
    assert.ok(h.scratch());
    await h.manage('uninstall');
    await h.manage('install');
    await h.open();
    assert.equal(h.get('ai-name').value,'酒馆默认');
    assert.equal(h.scratch(),undefined);
});

run('提交落盘后窗口才重建，已提交的同一版本不再显示为陈旧草稿',async t=>{
    const h=await fixture(t);
    h.edit('name','已保存的连接');
    const committed=blank();
    committed.profiles[0].name='已保存的连接';
    h.slot().disk.data[id]={schema:1,version:1,value:committed};
    await h.click('park-app');
    await h.open();
    assert.equal(h.get('ai-name').value,'已保存的连接');
    assert.equal(h.scratch(),undefined);
    assert.equal(h.snapshot().draft,false);
});
