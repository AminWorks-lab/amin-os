import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../apps/writing/index.js';
import { bindServices } from '../host/tavern.js';
import { createFloors } from '../host/floors.js';
import { readDraft, settingsOf } from '../apps/writing/draft.js';
import { sampleDirections } from '../apps/writing/directions.js';
import { buildPrompt, parseChoices } from '../apps/writing/candidates.js';
import { readLibrary, changePreset, exportPresets, mergePresets } from '../apps/writing/library.js';

test('写作两个预设库分别迁移，拒绝掺入授权、密钥或错误分类，保留同名本地条目', () => {
    const source = changePreset(null, 'writing', 'save', { name:'短句', text:'少用长句' }).value;
    source.authorizations = ['秘密'];
    source.writing[0].privateData = '不可分享';
    const json = exportPresets(source, 'writing');
    assert.deepEqual(JSON.parse(json).items, [{ name:'短句', text:'少用长句' }]);
    assert.doesNotMatch(json, /秘密|不可分享|正常模式|preset-/u);
    assert.throws(() => mergePresets(null, 'content', json));
    assert.throws(() => mergePresets(null, 'writing', JSON.stringify({ ...JSON.parse(json), grants:true })));
    assert.throws(() => mergePresets(null, 'writing', json.replace('少用长句', 'sk-' + '1'.repeat(30))), /密钥/u);
    const local = changePreset(null, 'writing', 'save', { name:'短句', text:'限制字数' }).value;
    const result = mergePresets(local, 'writing', json);
    assert.equal(result.added[0].name, '短句 导入 1');
    assert.equal(result.value.writing[0].text, '限制字数');
    assert.equal(local.writing.length, 1);
    assert.equal(mergePresets(result.value, 'writing', json).skipped, 1);
    const content = mergePresets(result.value, 'content', exportPresets(source, 'content'));
    assert.equal(content.skipped, source.content.length);
    assert.equal(content.added.length, 0);
});

test('启用方向每轮无重复，禁用和空行排除，方向与返回位置对应', () => {
    const settings = settingsOf({directions:'[ ] 错误\n去\n去\n回\n', count:6});
    assert.deepEqual(sampleDirections(settings, () => 0), ['去','回','去','回','去','回']);
    assert.throws(() => sampleDirections({...settings, directions:'[ ] 错误\n'}), /启用/);
    assert.deepEqual(parseChoices('["甲","甲","乙"]'), [{text:'甲',index:0},{text:'乙',index:2}]);
    assert.equal(settingsOf({depth:40}).depth, 40);
});

test('两个库分别增删改、复制、恢复，失败不修改原件', () => {
    const original = readLibrary(null);
    const first = changePreset(original, 'writing', 'save', { name:'短句', text:'每句简明。' });
    assert.deepEqual(original.writing, []);
    assert.throws(() => changePreset(first.value, 'writing', 'save', { name:' 短句 ', text:'另版' }), /同名/);
    assert.throws(() => changePreset(first.value, 'writing', 'save', { name:'秘密', text:'sk-' + 'a'.repeat(20) }), /密钥/);
    const copy = changePreset(first.value, 'writing', 'copy', { id:first.id, name:'备份', text:'每句简明。' });
    const renamed = changePreset(copy.value, 'writing', 'save', { id:first.id, name:'简洁', text:'只说重点。' });
    const removed = changePreset(renamed.value, 'writing', 'delete', {id:first.id});
    assert.equal(removed.value.writing.length, 1);
    const restored = changePreset(removed.value, 'writing', 'restore');
    assert.equal(restored.id, first.id);
    assert.equal(restored.value.writing.at(-1).name, '简洁');
    assert.deepEqual(restored.value.content, original.content);
    assert.equal(readLibrary(null).writing.length, 0);
});

test('请求仅带使用中的要求，禁用近文时不静默读取', () => {
    const presets = {writing:'绝句',content:'起承转合'};
    const settings = {replyRole:'店员', replyRequest:'语气热情', authorRole:'编剧', authorRequest:'设置悬念',
        form:'dialogue', writingId:'p', contentId:'c', language:'zh', directions:'问候'};
    const prompt = buildPrompt({settings, presets});
    assert.match(prompt, /仅写对白/);
    assert.match(prompt, /店员/);
    assert.match(prompt, /语气热情/);
    assert.match(prompt, /绝句/);
    assert.match(prompt, /起承转合/);
    assert.doesNotMatch(prompt, /编剧|设置悬念/);
    assert.doesNotMatch(buildPrompt({settings:{}, presets}), /绝句|起承转合/);
    assert.throws(() => buildPrompt({settings:{recent:false,writingId:'sample'},recent:[{text:'隐藏'}]}), /模仿近文/);
});

// The production package is dependency-free. Run the DOM cases where the test host provides jsdom.
const dom = await import('jsdom').catch(error => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
});
const ui = dom ? test : test.skip;
function fixture() {
    const {window} = new dom.JSDOM('<main></main>');
    window.confirm = () => true;
    const root = window.document.querySelector('main');
    const input = { value: '开头', token: 1 };
    const requests = [], speech = [];
    const task = new AbortController();
    function store() {
        let value = null, version = 0;
        return {
            read: () => structuredClone({value, version}),
            async write(next, expected) {
                if (expected !== version) throw Error('版本变化');
                value = structuredClone(next);
                return { version: ++version };
            },
        };
    }
    const ctx = {
        store: store(), preferences: store(), scratch: {}, signal:task.signal, assertActive:()=>task.signal.throwIfAborted(),
        host:{
            input:()=>({...input, body:input.value.replace('固定片段','')}),
            setInput(text, token) {
                if (token !== input.token) throw Error('输入已变化');
                input.token++;
                input.value = text + (input.value.endsWith('固定片段') ? '固定片段' : '');
                return {...input};
            },
            canGenerate:()=>true,
            recent(n, index) { return [{name:'甲',text:index === 0 ? '早期' : '最近'}]; },
            async generate(prompt) { requests.push(prompt); return '["甲","乙","丙"]'; },
        },
        capabilities:{list:()=>['speaker'],linked:()=>false, subscribe:()=>()=>{}, request:(_,data)=>speech.push(data)},
    };
    const app = activate(ctx);
    let close;
    function open(floor) { close?.(); close = app.mount(root,{floor}); }
    const by = id => root.querySelector('[data-testid="writing-' + id + '"]');
    function edit(id,v) {
        const el = by(id);
        if (typeof v === 'boolean') el.checked = v;
        else el.value = v;
        el.dispatchEvent(new window.Event(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input'));
    }
    async function click(id) {
        const el = by(id);
        assert.ok(el && !el.disabled, id);
        el.click();
        await new Promise(resolve => setImmediate(resolve));
    }
    open();
    return {by,edit,click,open,input,ctx,requests,speech,app,window,close:()=>{task.abort();window.close();}};
}

ui('并开的楼层、不同消息、候选和主窗口临时草稿独立，关闭重开和保存不清理其他窗口', async t => {
    const f = fixture();
    t.after(f.close);
    function inline(index, candidateId, messageId) {
        const root = f.window.document.createElement('section');
        f.window.document.body.append(root);
        const floor = { index, candidateId, messageId, text:'旧消息', assertActive() {} };
        const close = f.app.mount(root, { floor, inline:true, action:'reply' });
        const input = root.querySelector('[data-testid="writing-draft"]');
        return { input, close, edit(text) {
            input.value = text;
            input.dispatchEvent(new f.window.Event('input'));
        }, button(id) { return root.querySelector('[data-testid="writing-' + id + '"]'); } };
    }
    f.edit('draft', '主稿');
    const keys = [[0,1,'A'],[1,1,'A'],[0,2,'A'],[0,1,'B']];
    const windows = keys.map(key => inline(...key));
    windows.forEach((item,i) => {
        assert.equal(item.input.value, '');
        item.edit('楼层稿' + i);
    });
    windows.reverse().forEach(item => item.close());
    windows[0].edit('迟到');
    const reopened = keys.map(key => inline(...key));
    reopened.forEach((item,i) => assert.equal(item.input.value,'楼层稿' + i));
    assert.equal(f.ctx.scratch.draft.text,'主稿');
    assert.equal(f.ctx.scratch.floorDrafts.size,4);
    reopened[0].button('save').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.ctx.scratch.floorDrafts.size,3);
    assert.equal(f.ctx.store.read().value.text,'楼层稿0');
    reopened[1].button('save').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.ctx.store.read().value.text,'楼层稿0');
    assert.equal(f.ctx.scratch.floorDrafts.size,3);
    f.open();
    assert.equal(f.by('draft').value,'主稿');
});

function surface(f,t,key='chat'){
    const doc=f.window.document, element=doc.createElement('div');
    element.setAttribute('mesid','1');
    const area=doc.createElement('div');
    area.className='mes_text';
    area.style.opacity='1';
    element.append(area);
    doc.body.append(element);
    let update,participant,source;
    f.window.requestAnimationFrame=fn=>{ update=fn;return 1; };
    f.window.cancelAnimationFrame=()=>{};
    const floors=createFloors(doc,{
        protocolVersion:1,isManagedOwnershipRequired:()=>true,registerParticipant(p){participant=p;return ()=>{};},
    },(_,opts)=>{source=opts.floor;},error=>{throw error;});
    t.after(()=>floors.dispose());
    const row={name:'李',mes:'甲',swipe_id:0,swipes:['甲','乙'],send_date:123};
    const parents=[{mes:'起点'},row];
    let visits=0;
    const chat=new Proxy(parents,{get(items,key){if(key==='0') visits++;return items[key];}});
    const scope={key,assertActive(){},context:()=>({chat})};
    const apps=[{id:'test',name:'编辑器',enabled:true,floorVisible:true,compatible:true,surfaces:['floor'],floor:{label:'打开'}}];
    floors.reset(scope,apps,{});
    participant.didMount({element});
    function read(){
        source=null;
        area.textContent=parents[1].mes;
        floors.reset(scope,apps,{});
        update();
        element.querySelector('.amin-platform-actions button').click();
        return source;
    }
    async function open(){
        const root=doc.createElement('section');
        doc.body.append(root);
        const close=await f.app.mount(root,{floor:read(),inline:true});
        const input=root.querySelector('[data-testid="writing-draft"]');
        return {close,input,root,edit(value){
            input.value=value;
            input.dispatchEvent(new f.window.Event('input'));
        }};
    }
    return {row,parents,read,open,visits:()=>visits,reload(){scope.chatLoad={};}};
}

ui('宿主楼层暂存 · 完整重载时酒馆复用数组并重建消息，按同一聊天的整段候选身份复原',async t=>{
    const f=fixture();t.after(f.close);
    const surfaceA=surface(f,t);
    const {parents,open,reload}=surfaceA;
    const first=await open();
    first.edit('第 2 楼独立暂存');first.close();
    parents.splice(0,parents.length,...structuredClone(parents));
    const replacement=await open();
    assert.equal(replacement.input.value,'');
    replacement.close();
    reload();
    const reloaded=await open();
    assert.equal(reloaded.input.value,'第 2 楼独立暂存');reloaded.close();
    parents[0]={mes:'其他前文'};reload();
    const other=await open();
    assert.equal(other.input.value,'');other.close();
});

ui('宿主楼层暂存 · 同时间重写、候选重排与祖先变化逐项隔离，输入不扫描聊天',async t=>{
    const f=fixture();t.after(f.close);
    const {row,parents,open,visits}=surface(f,t);
    const first=await open();
    const count=visits();
    for(let i=0;i<30;i++) first.edit('原稿'+i);
    assert.equal(visits(),count);
    first.close();
    row.mes=row.swipes[0]='重写';
    const revised=await open();
    assert.equal(revised.input.value,'');
    revised.edit('重写稿');
    revised.close();
    row.swipes=['乙','甲'];
    row.mes='乙';
    const other=await open();
    assert.equal(other.input.value,'');
    other.edit('另一稿');other.close();
    row.swipe_id=1; row.mes='甲';
    const reordered=await open();
    assert.equal(reordered.input.value,'原稿29');
    reordered.close();
    parents[0].mes='新起点';
    const branch=await open();
    assert.equal(branch.input.value,'');
    branch.edit('分支稿');branch.close();
    parents[0].mes='起点';
    const restored=await open();
    assert.equal(restored.input.value,'原稿29');
    assert.equal(f.ctx.scratch.floorDrafts.size,4);
    assert.ok([...f.ctx.scratch.floorDrafts.keys()].every(key=>!key.includes('重写')));
});

ui('宿主楼层暂存 · 标识原位变化拒绝旧操作，同文冲突不默认恢复，可从主窗口手动找回',async t=>{
    const f=fixture();t.after(f.close);
    const {row,open,read}=surface(f,t);
    row.extra={aminCandidateV1:'a'.repeat(32)};
    const floor=read();
    const before=await open();
    before.edit('旧分支手稿');
    row.extra.aminCandidateV1='b'.repeat(32);
    assert.throws(floor.assertActive);
    before.root.querySelector('[data-testid="writing-fill"]').click();
    assert.equal(f.input.value,'开头');
    before.close();
    const changed=await open();
    assert.equal(changed.input.value,'');
    changed.close();
    row.extra={};
    row.swipes=['甲','甲'];
    const uncertain=await open();
    assert.match(uncertain.root.textContent,/无法区分候选/);
    uncertain.edit('无法确认的手稿');
    uncertain.close();
    const second=await open();
    assert.equal(second.input.value,'');
    second.close();
    assert.equal(f.ctx.scratch.floorDrafts.size,2);
    await f.click('recover-refresh');
    assert.doesNotMatch(f.by('floor-recovery').textContent,/旧分支手稿|无法确认的手稿/);
    await f.click('recover-preview-2');
    assert.match(f.by('floor-recovery').textContent,/无法确认的手稿/);
    await f.click('recover-load-2');
    assert.equal(f.by('draft').value,'无法确认的手稿');
    assert.equal(f.ctx.scratch.floorDrafts.size,2);
    await f.click('recover-discard-2');
    assert.equal(f.ctx.scratch.floorDrafts.size,1);
    assert.equal([...f.ctx.scratch.floorDrafts.values()][0].text,'旧分支手稿');
});

ui('宿主楼层暂存 · 关闭期间到达的身份不挂载，旧版暂存不按位置或时间自动套用',async t=>{
    const f=fixture();t.after(f.close);
    const {read,open}=surface(f,t);
    f.ctx.scratch.floorDrafts=new Map([[JSON.stringify([1,1,'123']),{text:'旧版未存草稿',version:0}]]);
    const late=read(),root=f.window.document.createElement('section');
    const controller=new AbortController();
    const mounted=f.app.mount(root,{floor:late,inline:true,viewSignal:controller.signal});
    controller.abort();
    await assert.rejects(mounted);
    assert.equal(root.childElementCount,0);
    const current=await open();
    assert.equal(current.input.value,'');
    current.edit('新稿');
    await assert.rejects(open(),/已有打开/);
    assert.equal(f.ctx.scratch.floorDrafts.size,2);
    current.close();
    await f.click('recover-refresh');
    await f.click('recover-load-1');
    assert.equal(f.by('draft').value,'旧版未存草稿');
});

ui('宿主楼层暂存 · 跨聊天同文不同身份，原聊天同文整行替换不继承，重新生成时间可区分',async t=>{
    const a=fixture(),b=fixture();
    t.after(a.close);t.after(b.close);
    const first=surface(a,t,'A'),second=surface(b,t,'B');
    const aId=await first.read().draftIdentity(),bId=await second.read().draftIdentity();
    assert.notEqual(aId.key,bId.key);
    const original=await first.open();
    original.edit('甲的草稿');original.close();
    const other=await second.open();
    assert.equal(other.input.value,'');
    await b.click('recover-refresh');
    assert.equal(b.by('recover-load-1'),null);
    first.parents[1]=structuredClone(first.row);
    const clone=await first.open();
    assert.equal(clone.input.value,'');
    clone.edit('替换行的稿件');clone.close();
    first.parents[1]=first.row;
    first.row.gen_finished=999;
    const regenerated=await first.open();
    assert.equal(regenerated.input.value,'');
    regenerated.edit('再次生成的稿件');regenerated.close();
    delete first.row.gen_finished;
    const restored=await first.open();
    assert.equal(restored.input.value,'甲的草稿');
    assert.equal(a.ctx.scratch.floorDrafts.size,3);
});

ui('预设交换要先预览，保留当前选择与未存编辑，其他窗口修改阻止覆盖', async t => {
    const a = fixture(), b = fixture();
    t.after(a.close);
    t.after(b.close);
    a.edit('writing-name','日常');
    a.edit('writing-prompt','口语');
    await a.click('writing-save');
    a.edit('writing-prompt','未保存的修改');
    await a.click('writing-export');
    const json = a.by('writing-json').value;
    assert.doesNotMatch(json, /未保存/u);
    b.edit('writing-prompt','本地编辑中');
    b.edit('writing-json', json);
    await b.click('writing-preview-import');
    assert.match(b.by('writing-preview').textContent, /日常.*口语/su);
    assert.equal(b.ctx.preferences.read().version,0);
    await b.click('writing-import');
    assert.equal(b.by('writing-preset').value,'');
    assert.equal(b.by('writing-prompt').value,'本地编辑中');
    assert.equal(b.ctx.preferences.read().value.writing[0].text,'口语');
    assert.equal(b.ctx.store.read().version,0);
    assert.equal(b.speech.length,0);
    b.edit('writing-json',json.replace('日常','新方案'));
    await b.click('writing-preview-import');
    await b.ctx.preferences.write(b.ctx.preferences.read().value,1);
    await b.click('writing-import');
    assert.equal(b.ctx.preferences.read().value.writing.length,1);
    assert.equal(b.by('writing-import').hidden,true);
});

ui('创作设置与预设库界面保存重开，未保存编辑阻断生成，旧楼近文不越界', async t => {
    const f = fixture();
    t.after(f.close);
    const {by,edit,click,ctx,requests} = f;
    edit('role','友善的店员');
    edit('direction-0','提出报价');
    edit('mode','author');
    edit('role','剧作家');
    edit('directions','转折');
    edit('mode','reply');
    assert.equal(by('role').value,'友善的店员');
    assert.equal(by('direction-0').value,'提出报价');
    edit('writing-name','简短');
    edit('writing-prompt','句子要短');
    await click('writing-save');
    assert.equal(ctx.store.read().version,0);
    edit('content-preset','absurd');
    await click('save');
    f.open({index:0,text:'早期',assertActive(){}});
    assert.equal(by('writing-name').value,'简短');
    assert.equal(by('content-preset').value,'absurd');
    edit('writing-prompt','临时修改');
    await click('generate');
    assert.equal(requests.length,0);
    assert.match(by('notice').textContent,/保存或放弃/);
    await click('writing-delete');
    assert.equal(by('writing-preset').value,'');
    await click('writing-restore');
    assert.equal(by('writing-prompt').value,'临时修改');
    await click('writing-discard');
    await click('generate');
    assert.match(requests[0],/句子要短/);
    assert.match(requests[0],/荒诞/);
    assert.doesNotMatch(requests[0],/剧作家|临时修改|对抗过程/);
    edit('writing-preset','sample');
    await click('generate');
    assert.match(requests[1],/早期/);
    assert.doesNotMatch(requests[1],/最近|句子要短/);
    edit('directions','[ ] 禁用');
    await click('generate');
    assert.equal(requests.length,2);
});

ui('扩写仅传正文，换批失败保留可用候选，选择撤销和手改保护', async t => {
    const f = fixture();
    t.after(f.close);
    const {by,click,ctx,input,requests,speech} = f;
    input.value = '我的稿子固定片段';
    await click('expand-input');
    assert.match(requests[0], /我的稿子/);
    assert.doesNotMatch(requests[0], /固定片段/);
    ctx.host.generate = async () => { throw Error('离线'); };
    await click('generate');
    assert.match(by('notice').textContent,/离线/);
    await click('speak-0');
    assert.deepEqual(speech,[{text:'甲'}]);
    await click('fill-0');
    assert.equal(input.value,'甲固定片段');
    await click('fill-1');
    assert.equal(input.value,'乙固定片段');
    await click('undo');
    assert.equal(input.value,'我的稿子固定片段');
    input.value='手改';
    input.token++;
    await click('fill-1');
    assert.equal(input.value,'手改');
    assert.match(by('notice').textContent,/已修改/);
    f.app.clearCandidates();
    assert.equal(by('fill-0'),null);
});

ui('撤权后无法采用旧候选，停止或切楼不接受迟到结果', async t => {
    const f = fixture();
    t.after(f.close);
    const {by,click,ctx} = f;
    let valid = true;
    ctx.references = {available:()=>true,pick:async()=>({items:[{title:'测试',text:'资料'}],assertActive(){},
        async verify(){ if (!valid) throw Error('已撤回'); }})};
    f.open();
    await click('reference');
    await click('generate');
    valid = false;
    await click('choose-0');
    assert.equal(by('choose-0'),null);
    assert.equal(by('draft').value,'');
    const model = Promise.withResolvers();
    ctx.host.generate = () => model.promise;
    await click('generate');
    await click('stop');
    model.resolve('["迟到","丢弃"]');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(by('choose-0'),null);
});

test('旧版留空的自由方向可重新生成，新界面明确清空后保持禁用', () => {
    assert.equal(settingsOf({directions:''}).directions,'');
    assert.equal(sampleDirections(readDraft({text:'',settings:{directions:''}}).settings).length,3);
    assert.throws(() => sampleDirections(settingsOf({directionVersion:1, directions:''})),/启用/);
});

ui('扩写等待期间发生手改、楼层切换，均不能采用迟到的结果', async t => {
    const f = fixture();
    t.after(f.close);
    for (const change of ['input','floor']) {
        let active = true;
        f.open({index:0,text:'早期',assertActive(){if(!active)throw Error('已换楼');}});
        const task = Promise.withResolvers();
        f.ctx.host.generate = () => task.promise;
        await f.click('expand-input');
        if (change === 'input') f.input.value = '用户继续编辑';
        else active = false;
        task.resolve('["迟到","已失效"]');
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(f.by('fill-0'),null);
        assert.match(f.by('notice').textContent,/已换楼|修改/);
    }
});

ui('新一批使用自己的输入快照，追加与撤销不改变上一批的原文', async t => {
    const f = fixture();
    t.after(f.close);
    f.edit('fill-mode','append');
    await f.click('generate');
    await f.click('fill-0');
    assert.equal(f.input.value,'开头\n甲');
    await f.click('generate');
    await f.click('fill-1');
    assert.equal(f.input.value,'开头\n甲\n乙');
    await f.click('undo');
    assert.equal(f.input.value,'开头\n甲');
});

ui('预设保存冲突保留编辑，关闭后不泄漏到另一聊天', async t => {
    const f = fixture(), other = fixture();
    t.after(f.close);
    t.after(other.close);
    f.edit('writing-name','新建');
    f.edit('writing-prompt','自定义行文');
    await f.ctx.preferences.write(readLibrary(null),0);
    await f.click('writing-save');
    assert.match(f.by('library-status').textContent,/预设未保存/);
    assert.equal(f.by('writing-prompt').value,'自定义行文');
    assert.equal(other.by('writing-prompt').value,'');
    assert.equal(other.ctx.preferences.read().version,0);
});

const source = (id, text, title = '材料') => ({id,title,text,source:'不外送的文件名-' + id});

ui('真实来源适配器下人设书按条去重，确认时换同名人设或解绑均阻止发送', async t => {
    const f = fixture();
    t.after(f.close);
    const {ctx,by,click,edit,requests} = f;
    const data = { aminPreview:true, name1:'甲', userAvatar:'private.png', chatMetadata:{},
        worldInfoSettings:{ selected_world_info:[] },
        powerUserSettings:{persona_description_lorebook:'原书名称',persona_description:'不附送人设'},
        readPreviewWorld:()=>({ entries:{ 0:{uid:0,content:'车站验票'}, 1:{uid:1,content:'海运停航'} } }) };
    const scope = {context:()=>data, signal:ctx.signal, assertActive:ctx.assertActive};
    const {host} = await bindServices({permissions:['sources']},scope,scope);
    ctx.host.listSources = host.listSources;
    let mutate = () => {};
    ctx.host.generate = async (prompt,options) => {
        mutate();
        await options.verify?.();
        requests.push(prompt);
        return '["甲","乙"]';
    };
    f.open();
    await click('load-world-persona');
    assert.match(by('originals').textContent,/车站验票/u);
    await click('generate');
    assert.doesNotMatch(requests[0],/车站验票/u);
    async function select() {
        await click('load-world-persona');
        edit('original-world-persona-0',true);
    }
    await select();
    data.chatMetadata.world_info = '原书名称';
    data.worldInfoSettings.selected_world_info = ['原书名称'];
    await click('load-world');
    assert.ok(by('original-world-0').checked);
    await click('load-world-global');
    assert.ok(by('original-world-global-0').checked);
    await click('generate');
    assert.equal(requests[1].split('车站验票').length,2);
    assert.doesNotMatch(requests[1],/海运停航|private.png|原书名称|不附送人设/u);
    await select();
    mutate = () => {data.userAvatar = 'other.png';};
    await click('generate');
    assert.match(by('notice').textContent,/变化/u);
    await select();
    mutate = () => {data.powerUserSettings.persona_description_lorebook = '';};
    await click('generate');
    assert.equal(requests.length,2);
    assert.match(by('notice').textContent,/移除/u);
});

ui('主动选材不预读，选择、撤回、合并应用参考、按次核验与清空均生效', async t => {
    const f = fixture();
    t.after(f.close);
    const {ctx,by,click,edit,requests} = f;
    const reads = [];
    const groups = {
        persona:[source('P','姓名经历')],
        character:[source('C1','甲角色'),source('C2','乙角色')],
        world:[source('W1','铁路发车')],
        'world-global':[source('W1','铁路发车'),source('W2','海运停航')],
    };
    ctx.host.listSources = async (kind,ids) => {
        reads.push([kind,ids]);
        return groups[kind].filter(row => !ids || ids.includes(row.id));
    };
    let progressChecks = 0;
    ctx.references = { available:()=>true, pick:async()=>({
        items:[{title:'余额',text:'应用已选值',secret:'底层标识'}],
        assertActive(){}, async verify(){progressChecks++;},
    })};
    ctx.host.generate = async (prompt,opts) => {
        await opts.verify?.();
        requests.push(prompt);
        return '["甲","乙","丙"]';
    };
    f.open();
    by('originals').open = true;
    await click('generate');
    assert.deepEqual(reads,[]);
    await click('load-persona');
    assert.deepEqual(reads,[['persona',undefined]]);
    await click('generate');
    assert.equal(reads.length,1);
    assert.doesNotMatch(requests[1],/姓名经历/);
    await click('load-persona');
    edit('original-persona-0',true);
    await click('load-character');
    edit('original-character-0',true);
    edit('original-character-1',true);
    edit('original-character-1',false);
    assert.ok(reads.every(([kind])=>kind!=='world-global' && kind!=='world'));
    await click('load-world');
    edit('original-world-0',true);
    await click('load-world-global');
    assert.ok(by('original-world-global-0').checked);
    edit('original-world-global-1',true);
    await click('original-remove-3');
    await click('reference');
    assert.match(by('reference-note').textContent,/已选 4 项/);
    const preview = by('reference-preview').textContent;
    for (const v of ['姓名经历','甲角色','铁路发车','应用已选值']) assert.ok(preview.includes(v));
    assert.doesNotMatch(preview,/乙角色|海运停航|不外送的文件名/);
    reads.length=0;
    await click('generate');
    const prompt = requests.at(-1);
    for (const v of ['姓名经历','甲角色','铁路发车','应用已选值']) assert.ok(prompt.includes(v));
    assert.equal(prompt.match(/铁路发车/g).length,1);
    assert.doesNotMatch(prompt,/乙角色|海运停航|不外送的文件名|底层标识/);
    assert.ok(reads.length>=3 && reads.every(([kind,ids])=>kind!=='world-global' && ids.length===1));
    assert.ok(progressChecks>0);
    assert.equal(by('reference-preview').hidden,true);
    assert.equal(by('originals-selected').textContent,'');
    assert.doesNotMatch(JSON.stringify([ctx.scratch,ctx.store.read(),ctx.preferences.read()]),/姓名经历|甲角色|应用已选值|铁路发车/);
    reads.length=0;
    await click('generate');
    assert.deepEqual(reads,[]);
    assert.doesNotMatch(requests.at(-1),/姓名经历|甲角色|铁路发车|应用已选值/);
    await click('load-persona');
    edit('original-persona-0',true);
    await click('clear-reference');
    await click('generate');
    assert.doesNotMatch(requests.at(-1),/姓名经历/);
});

ui('原件在选择后或确认期间改变，阻止旧材料发送；候选采用前再次核对', async t => {
    const f = fixture();
    t.after(f.close);
    const {ctx,by,click,edit} = f;
    let sent = 0, mutate = false;
    const persona = source('P','旧人设');
    ctx.host.listSources = async () => [persona];
    ctx.host.generate = async (_,opts) => {
        if (mutate) persona.text = '确认时已修改';
        await opts.verify();
        sent++;
        return '["甲","乙"]';
    };
    f.open();
    async function choose() {
        await click('load-persona');
        edit('original-persona-0',true);
    }
    await choose();
    persona.text = '改过的内容';
    await click('generate');
    assert.equal(sent,0);
    assert.match(by('notice').textContent,/变化/);
    await choose();
    mutate = true;
    await click('generate');
    assert.equal(sent,0);
    assert.match(by('notice').textContent,/变化/);
    await choose();
    mutate = false;
    await click('generate');
    assert.equal(sent,1);
    persona.text = '又改变了';
    await click('fill-0');
    assert.equal(f.input.value,'开头');
    assert.equal(by('fill-0'),null);
});

ui('切窗或清空期间迟到的原件列表不显示', async t => {
    const f = fixture();
    t.after(f.close);
    const pending = Promise.withResolvers();
    f.ctx.host.listSources=()=>pending.promise;
    f.open();
    await f.click('load-world');
    await f.click('originals-clear');
    pending.resolve([source('late','以前的文字')]);
    await new Promise(resolve=>setImmediate(resolve));
    assert.doesNotMatch(f.by('originals').textContent,/以前的文字/);
});

ui('宿主确认发送时终止原写作窗口，重开不残留候选、撤销和参考', async t => {
    const { EventEmitter } = await import('node:events');
    const { watchTavern } = await import('../host/tavern.js');
    const f = fixture();
    t.after(f.close);
    const emitter = new EventEmitter();
    const ctx = { user:{handle:'测试'},chatId:'示例',chatMetadata:{integrity:'A'},characterId:0,
        characters:[{avatar:'a.png',name:'甲'}], chat:[{mes:'开场'}],
        eventTypes:{MESSAGE_SENT:'sent'}, eventSource:emitter };
    let phase;
    const watcher = watchTavern(()=>ctx,scope=>{
        if (phase) f.open();
        phase = scope?.reason;
    },{interval:0});
    t.after(()=>{phase=undefined;watcher.dispose();});
    watcher.start();
    await f.click('generate');
    await f.click('fill-0');
    f.input.value='用户改写';
    f.input.token++;
    await f.click('fill-1');
    assert.equal(f.input.value,'用户改写');
    await f.click('undo');
    assert.equal(f.input.value,'用户改写');
    ctx.chat.push({mes:f.input.value,is_user:true});
    emitter.emit('sent',1);
    assert.equal(phase,'message');
    assert.equal(f.by('fill-0'),null);
    assert.equal(f.by('undo').disabled,true);
    assert.equal(f.by('reference-preview').hidden,true);
});
