import test from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../apps/writing/index.js';
import { changeShared, validateSharedLibrary, openShared } from '../apps/writing/library.js';

const dom = await import('jsdom').catch(error => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
});
const ui = dom ? test : test.skip;

function store(shared = false) {
    let value = null, version = shared ? '' : 0;
    return {
        read: () => structuredClone({ value, version }),
        async write(next, expected) {
            if (version !== expected) throw Error('版本冲突');
            value = structuredClone(next);
            version = shared ? String(Number(version) + 1) : version + 1;
            return { version };
        },
    };
}

test('共用库不继承本聊内置项、设置、草稿或额外条目属性', async () => {
    const { value: empty } = await openShared(store(true));
    assert.deepEqual(empty.content, []);
    const { value } = changeShared(empty, 'writing', 'save', { name: '甲', text: '短句', creative: {} });
    const id = value.writing[0].id;
    assert.match(id,/^shared-w-[a-f0-9]{32}-1$/u);
    assert.deepEqual(value.writing, [{ id, name:'甲', text:'短句' }]);
    const other = changeShared(empty, 'writing', 'save', { name:'甲', text:'短句' });
    assert.notEqual(other.id, id);
    for (const bad of [
        { ...value, creative:{} }, { ...value, draft:'' }, { ...value, format:'unknown' },
        { ...value, writing:[{ ...value.writing[0], input:'秘密' }] },
        { ...value, trash:{ writing:{ ...value.writing[0], extra:'秘密' } } },
        { ...value, next:1 }, { ...value, writing:[{ ...value.writing[0], id:'preset-1' }] },
    ]) assert.throws(() => validateSharedLibrary(bad));
});

async function chat(t, sharedLibrary) {
    const { window } = new dom.JSDOM('<body></body>');
    window.confirm = () => true;
    const control = new AbortController(), prompts = [];
    const ctx = {
        signal: control.signal, assertActive: () => control.signal.throwIfAborted(),
        store: store(), preferences: store(), scratch:{}, sharedLibrary,
        capabilities:{ subscribe:()=>()=>{}, list:()=>[], linked:()=>false },
        host:{
            recent:()=>[], input:()=>({ value:'单聊输入' }), canGenerate:()=>true,
            async generate(prompt, options) {
                await ctx.onConfirm?.();
                await options.verify?.();
                options.assertActive();
                prompts.push(prompt);
                return '["甲","乙","丙"]';
            },
        },
    };
    const app = activate(ctx);
    const root = window.document.body;
    let close = await app.mount(root);
    const by = id => root.querySelector('[data-testid="writing-' + id + '"]');
    t.after(() => { close(); control.abort(); window.close(); });
    return { ctx, by, prompts,
        async reopen() { close(); root.replaceChildren(); close = await app.mount(root); },
        click(id) { assert.ok(by(id) && !by(id).disabled, id); return by(id).onclick(); },
        edit(id, value) {
            const el = by(id);
            el.value = value;
            el.dispatchEvent(new window.Event(el.tagName === 'SELECT' ? 'change' : 'input'));
        },
    };
}

ui('两聊天可选共用文风、内容风格，选择与临时草稿不共享，本聊同名和内置项保留', async t => {
    const api = store(true);
    const a = await chat(t, api);
    a.edit('draft', '不可共享草稿');
    a.edit('count', '6');
    for (const key of ['writing', 'content']) {
        assert.equal(a.by(key + '-scope').value, 'shared');
        a.edit(key + '-name', '简洁');
        a.edit(key + '-prompt', '简短' + key);
        await a.click(key + '-save');
    }
    await a.click('remember');
    assert.doesNotMatch(JSON.stringify(api.read()), /不可共享|单聊输入|creative|recentStyles|count/);
    const b = await chat(t, api);
    assert.equal(b.by('writing-preset').value, '');
    assert.equal(b.by('draft').value, '');
    assert.equal(b.by('count').value, '3');
    assert.match(b.by('content-preset').textContent, /正常模式/);
    b.edit('writing-preset', api.read().value.writing[0].id);
    b.edit('content-preset', api.read().value.content[0].id);
    await b.click('generate');
    assert.match(b.prompts[0], /简短writing/);
    assert.match(b.prompts[0], /简短content/);
    a.edit('content-prompt', '另窗改动内容风格');
    await a.click('content-save');
    await b.click('restyle');
    assert.doesNotMatch(b.prompts[1], /简短content|另窗改动内容风格/);
    await b.click('generate');
    assert.equal(b.prompts.length, 2);
    await b.click('refresh-shared');
    await b.click('writing-transfer');
    assert.equal(b.by('writing-preset').value, 'preset-1');
    await b.click('writing-transfer');
    assert.equal(api.read().value.writing.length, 2);
    assert.equal(api.read().value.writing[0].name, '简洁');
    await b.click('writing-new');
    b.edit('writing-scope','local');
    b.edit('writing-name','专用');
    b.edit('writing-prompt','本聊天专属');
    await b.click('writing-save');
    assert.equal(b.by('writing-preset').value, 'preset-2');
    await a.reopen();
    assert.equal(a.by('draft').value, '不可共享草稿');
    assert.equal(a.by('writing-preset').value, api.read().value.writing[0].id);
    assert.doesNotMatch(a.by('writing-preset').textContent, /专用/);
});

ui('共用库读取失败时不覆盖原库，仍可使用本聊天预设，恢复后可刷新', async t => {
    const api = store(true);
    const read = api.read;
    api.read = async () => { throw Error('读取失败'); };
    const a = await chat(t, api);
    assert.match(a.by('library-status').textContent, /读取失败/);
    a.edit('writing-name', '专用');
    a.edit('writing-prompt', '简明');
    await a.click('writing-save');
    assert.equal(a.by('writing-preset').value, 'preset-1');
    assert.equal(read().value, null);
    api.read = read;
    await a.click('refresh-shared');
    await a.click('writing-transfer');
    assert.equal(a.by('writing-preset').value, api.read().value.writing[0].id);
    assert.equal(api.read().value.writing[0].text, '简明');
});

ui('发送确认期间另一窗口改动共用项，阻止旧请求，保存冲突保留编辑并可另存本聊', async t => {
    const api = store(true);
    const a = await chat(t, api);
    a.edit('writing-name', '旧名');
    a.edit('writing-prompt', '上次');
    await a.click('writing-save');
    const b = await chat(t, api);
    b.edit('writing-preset', api.read().value.writing[0].id);
    b.ctx.onConfirm = async () => {
        a.edit('writing-prompt','另窗修改');
        await a.click('writing-save');
    };
    await b.click('generate');
    assert.equal(b.prompts.length, 0);
    assert.match(b.by('notice').textContent, /刷新共用库/);
    b.edit('writing-prompt', '本窗临时');
    await b.click('writing-save');
    assert.match(b.by('library-status').textContent, /版本冲突/);
    await b.click('refresh-shared');
    assert.equal(b.by('writing-prompt').value, '本窗临时');
    await b.click('writing-transfer');
    await b.click('refresh-shared');
    assert.equal(b.ctx.preferences.read().value.writing[0].text, '本窗临时');
    b.edit('writing-preset', api.read().value.writing[0].id);
    assert.equal(b.by('writing-prompt').value, '另窗修改');
    await b.click('writing-delete');
    assert.equal(api.read().value.writing.length, 0);
    await b.click('writing-restore-shared');
    assert.equal(b.by('writing-preset').value, api.read().value.writing[0].id);
});

ui('另一聊天删除文风或改写内容风格后不记住失效选择，普通草稿仍能保存',async t=>{
    for (const key of ['writing','content']) {
        const api=store(true), a=await chat(t,api);
        a.edit(key+'-name','共用风格');
        a.edit(key+'-prompt','旧要求');
        await a.click(key+'-save');
        const b=await chat(t,api);
        b.edit('draft','独立草稿');
        b.edit(key+'-preset',api.read().value[key][0].id);
        if (key==='writing') await a.click('writing-delete');
        else {
            a.edit('content-prompt','新要求');
            await a.click('content-save');
        }
        await b.click('remember');
        assert.match(b.by('notice').textContent,/刷新共用库/);
        assert.equal(b.ctx.preferences.read().version,0);
        assert.equal(b.ctx.store.read().version,0);
        assert.equal(b.by('draft').value,'独立草稿');
        await b.click('save');
        assert.equal(b.ctx.store.read().value.text,'独立草稿');
        await b.reopen();
        assert.equal(b.by('draft').value,'独立草稿');
    }
});

ui('记住设置等待共用库时，切换选择、编辑同一项、另存新稿或关闭窗口均不提交旧选择',async t=>{
    for (const action of ['selection','editing','version','close']) {
        const api=store(true), a=await chat(t,api);
        a.edit('writing-name','共用风格');
        a.edit('writing-prompt','旧要求');
        await a.click('writing-save');
        const b=await chat(t,api);
        b.edit('writing-preset',api.read().value.writing[0].id);
        b.edit('draft','待核对草稿');
        const read=api.read;
        let start,release;
        const began=new Promise(resolve=>{start=resolve;});
        api.read=()=>new Promise(resolve=>{release=()=>resolve(read());start();});
        const pending=b.click('remember');
        await began;
        api.read=read;
        if (action==='selection') b.edit('writing-preset','');
        if (action==='editing') b.edit('writing-prompt','未存修改');
        if (action==='version') await b.ctx.store.write({text:'另一窗口的新稿'},0);
        if (action==='close') await b.reopen();
        release();
        await pending;
        assert.equal(b.ctx.preferences.read().version,0,action);
        assert.equal(b.by('draft').value,'待核对草稿',action);
        if (action==='editing') assert.equal(b.by('writing-prompt').value,'未存修改');
        if (action==='version') assert.equal(b.ctx.store.read().value.text,'另一窗口的新稿');
    }
});
