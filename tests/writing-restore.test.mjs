import test from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../apps/writing/index.js';

const dom = await import('jsdom').catch(error => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
});
const ui = dom ? test : test.skip;

function fixture(t) {
    const { window } = new dom.JSDOM('<main></main>');
    const root = window.document.querySelector('main');
    window.confirm = () => true;
    function store() {
        let value = null, version = 0;
        return {
            read: () => structuredClone({ value, version }),
            async write(data, expected) {
                assert.equal(expected, version);
                value = structuredClone(data);
                return { version: ++version };
            },
        };
    }
    const abort = new AbortController();
    const input = { value:'原文', token:1 }, requests = [];
    const ctx = {
        signal: abort.signal, assertActive: () => abort.signal.throwIfAborted(),
        scratch: {}, preferences: store(), store: store(),
        capabilities: { subscribe: () => () => {}, list: () => ['reader'], linked: () => true },
        host: {
            canGenerate: () => true, recent: () => [{ name:'我', text:'近文' }],
            input: () => ({ ...input }),
            setInput(value, token) {
                assert.equal(token, input.token);
                input.value = value;
                input.token++;
                return { ...input };
            },
            async listSources() { return [{ id:'1', source:'卡', title:'示例', text:'选中原件' }]; },
            async generate(prompt, options) {
                await options.verify?.();
                requests.push(prompt);
                return '["候选甲","候选乙","候选丙"]';
            },
        },
    };
    const app = activate(ctx);
    let close;
    function open(index = 2) {
        close?.();
        close = app.mount(root, { inline:true, floor:{ index, text:'楼层', candidateId:0, messageId:index, assertActive() {} } });
    }
    t.after(() => { abort.abort(); window.close(); });
    const by = id => root.querySelector('[data-testid="writing-' + id + '"]');
    const click = id => by(id).onclick();
    return { open, by, click, ctx, input, window, requests };
}

ui('楼层首屏可以生成、切换整张候选和撤销，划选正文时不填入', async t => {
    const { open, by, click, window, input } = fixture(t);
    open();
    for (const name of ['generate', 'expand-input', 'recent-styles', 'candidates']) {
        assert.ok(by(name).compareDocumentPosition(by('draft')) & window.Node.DOCUMENT_POSITION_FOLLOWING);
    }
    await click('generate');
    assert.equal(by('generate').textContent, '换一批');
    const text = by('fill-0').querySelector('span');
    assert.equal(text.textContent, '候选甲');
    window.getSelection().selectAllChildren(text);
    text.click();
    assert.equal(input.value, '原文');
    window.getSelection().removeAllRanges();
    text.click();
    assert.equal(input.value, '候选甲');
    by('fill-1').querySelector('strong').click();
    assert.equal(input.value, '候选乙');
    await click('undo');
    assert.equal(input.value, '原文');
});

ui('记住创作设置只写本聊天偏好，跨楼可用，正文继续留在原楼，显式保存版本优先', async t => {
    const { open, by, click, ctx } = fixture(t);
    let opened = 0;
    ctx.openAISettings = async () => { opened++; };
    open();
    by('draft').value = '仅在本楼';
    by('draft').oninput();
    by('content-preset').value = 'absurd';
    by('content-preset').onchange();
    await click('remember');
    assert.equal(ctx.store.read().version, 0);
    assert.doesNotMatch(JSON.stringify(ctx.preferences.read()), /仅在本楼/);
    assert.match(by('state').textContent, /未保存/);
    await click('ai-settings');
    assert.equal(opened, 1);
    open(3);
    assert.equal(by('draft').value, '');
    assert.match(by('recent-styles').textContent, /无厘头/);
    assert.equal(by('content-preset').value, 'absurd');
    open();
    assert.equal(by('draft').value, '仅在本楼');
    by('content-preset').value = 'normal';
    by('content-preset').onchange();
    await click('save');
    open(4);
    assert.equal(by('content-preset').value, 'normal');
});

ui('取消生成后只在复核通过且明确同意时恢复资料，下一批不会自动继续引用', async t => {
    const { open, by, click, ctx, window, requests } = fixture(t);
    let valid = true;
    ctx.references = { available: () => true, pick: async () => ({
        items:[{ title:'应用', text:'应用摘录' }], assertActive() {},
        async verify() { if (!valid) throw Error('授权已撤回'); },
    }) };
    open();
    await click('reference');
    await click('load-character');
    by('original-character-0').click();
    const generate = ctx.host.generate;
    ctx.host.generate = async () => { throw Error('已取消'); };
    await click('generate');
    assert.equal(by('retry-reference').hidden, false);
    valid = false;
    await click('retry-reference');
    assert.match(by('notice').textContent, /撤回/);
    valid = true;
    window.confirm = () => false;
    await click('retry-reference');
    assert.equal(by('reference-preview').hidden, true);
    window.confirm = () => true;
    await click('retry-reference');
    assert.equal(by('reference-preview').open, true);
    assert.deepEqual(requests, []);
    ctx.host.generate = generate;
    await click('generate');
    assert.match(requests[0], /应用摘录/);
    assert.match(requests[0], /选中原件/);
    await click('generate');
    assert.doesNotMatch(requests[1], /应用摘录|选中原件/);
});

ui('只转文风只提交输入框可编辑正文和文风，并复核输入，不读取聊天和已勾选资料', async t => {
    const { open, by, click, ctx, input, requests } = fixture(t);
    let reads = 0;
    ctx.host.recent = () => { reads++; return []; };
    ctx.host.input = () => ({ ...input, body:input.value.replace('固定片段', '') });
    input.value = '原稿固定片段';
    open();
    by('draft').value = '其他草稿';
    by('draft').oninput();
    by('directions').value = '[ ] 禁用';
    by('directions').oninput();
    by('style').value = '句子短一些';
    by('style').oninput();
    by('content-preset').value = 'absurd';
    by('content-preset').onchange();
    await click('load-character');
    by('original-character-0').click();
    ctx.host.listSources = () => { reads++; return []; };
    const generate = ctx.host.generate;
    ctx.host.generate = (prompt, options) => {
        assert.equal(options.inputOnly, true);
        options.assertActive();
        return generate(prompt, options);
    };
    await click('restyle');
    assert.equal(reads, 0);
    assert.match(requests[0], /保留原意/);
    assert.deepEqual(JSON.parse(requests[0].split('\n').at(-1)), {原文:'原稿', 文风要求:'句子短一些'});
    assert.equal(input.value, '原稿固定片段');
    assert.ok(by('fill-0'));
    assert.equal(by('reference-preview').hidden, false);
    assert.match(by('reference-preview').textContent, /选中原件/);
    ctx.host.generate = async () => { input.value = '手改'; return '["新甲","新乙","新丙"]'; };
    await click('restyle');
    assert.match(by('notice').textContent, /原输入已经修改/);
    assert.doesNotMatch(by('candidates').textContent, /新甲/);
    by('writing-preset').value = 'sample';
    by('writing-preset').onchange();
    await click('restyle');
    assert.match(by('notice').textContent, /取消模仿近文/);
    assert.equal(reads, 0);
});

ui('复制只复制候选正文，剪贴板被拒时选中手动复制框，均不改动输入框或草稿', async t => {
    const { open, by, click, input, window } = fixture(t);
    open();
    await click('generate');
    const copied = [];
    Object.defineProperty(window.navigator, 'clipboard', { value:{ writeText:text => copied.push(text) } });
    await click('copy-1');
    assert.deepEqual(copied, ['候选乙']);
    window.navigator.clipboard.writeText = async () => { throw Error('无权限'); };
    await click('copy-0');
    const manual = by('manual-copy-0');
    assert.equal(manual.parentElement.hidden, false);
    assert.equal(manual.value.slice(manual.selectionStart, manual.selectionEnd), '候选甲');
    assert.equal(input.value, '原文');
    assert.equal(by('draft').value, '');
});
