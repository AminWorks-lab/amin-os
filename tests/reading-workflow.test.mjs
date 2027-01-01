import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activate } from '../apps/reading/index.js';
import { createVoiceService } from '../services/voice/index.js';
import { sections, quotePairs } from '../apps/reading/speech.js';
import { sourceFor } from '../apps/reading/history.js';

function dom() {
    const downloads = [];
    const doc = {
        defaultView: { confirm: () => true },
        createElement(tag) {
            return {
                ownerDocument: doc, tag, dataset: {}, children: [], value: '', textContent: '',
                append(child) { child.parent = this; this.children.push(child); },
                remove() { this.parent.children = this.parent.children.filter(el => el !== this); },
                replaceChildren() { this.children = []; },
                setAttribute(key, value) { this[key] = value; },
                click() { if (tag === 'a') downloads.push(this.download); },
            };
        },
    };
    const root = doc.createElement('div');
    function all(el = root) { return [el, ...el.children.flatMap(all)]; }
    function get(id) {
        const el = all().find(el => el.dataset.testid === 'reading-' + id);
        assert.ok(el, id);
        return el;
    }
    function change(id, value) {
        const el = get(id);
        if (el.type === 'checkbox') el.checked = value;
        else el.value = value;
        return (el.oninput ?? el.onchange)?.();
    }
    async function open(id) {
        const el = get(id);
        el.open = true;
        await el.ontoggle();
        await flush();
    }
    async function click(id) {
        const el = get(id);
        assert.ok(!el.disabled && !el.hidden, id + ' disabled or hidden');
        await el.onclick();
        await flush();
    }
    return { root, get, change, open, click, downloads, all };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
function store(value = null) {
    let version = 0;
    return {
        read: () => ({ value, version }),
        write: async (next, expected) => {
            assert.equal(expected, version);
            value = structuredClone(next);
            return { version: ++version };
        },
    };
}
function setup(t, { floor, request, preferences = store(), AudioContext } = {}) {
    const lifetime = new AbortController();
    const ctx = {
        scratch: {}, preferences, store: store(), signal: lifetime.signal,
        assertActive: () => lifetime.signal.throwIfAborted(),
    };
    const approvals = [], calls = [], tracks = [];
    ctx.voice = createVoiceService({
        getSettings: () => null, signal: lifetime.signal, assertActive: ctx.assertActive, AudioContext,
        confirm: async data => { approvals.push(data); return true; },
        request: async (url, opts) => {
            const body = JSON.parse(opts.body);
            calls.push(body);
            return request?.(body, calls.length) ?? success();
        },
        createAudio() {
            const audio = {
                play() { tracks.push(this); queueMicrotask(() => this.onended?.()); },
                load() {}, pause() {}, removeAttribute() {},
            };
            return audio;
        },
    });
    const app = activate(ctx);
    function mount(options) {
        const view = dom();
        view.close = app.mount(view.root, options);
        return view;
    }
    const ui = mount({ floor });
    t.after(() => { lifetime.abort(); ctx.voice.dispose(); });
    return { ui, mount, ctx, approvals, calls, tracks };
}
function success() {
    const data = Buffer.alloc(64, 7).toString('base64');
    return Response.json({ choices: [{ message: { audio: { data } } }] });
}
async function configure(ui) {
    await ui.open('service');
    ui.change('provider', 'mimo-direct');
    ui.change('mimo-key', 'synthetic-token');
    ui.change('voice-prompt', '轻快');
    ui.change('dialogue-emotion', 'custom');
    ui.change('dialogue-instruction', '模拟演绎');
    await ui.click('configure');
    assert.equal(ui.get('engine').value, 'legacy');
}

test('自定义引号、嵌套、非 BMP 和未闭合内容保持原顺序，正文版本只取选段', () => {
    const text = '前文🟨外[内]🟪后文“未闭合[仍有效]';
    const list = sections(text, '🟨🟪\n[]\n“”');
    assert.equal(list.map(p => p.text).join(''), text);
    assert.deepEqual(list.filter(p => p.type === 'dialogue').map(p => p.text), ['🟨外[内]🟪', '[仍有效]']);
    assert.throws(() => quotePairs('a'), /每行/);
    assert.throws(() => quotePairs('ab\nac'), /只能/);
    assert.deepEqual(sections('“你好”', ''), [{ text: '“你好”', type: 'narration' }]);
    assert.notEqual(sourceFor(null, list).version, sourceFor(null, list.slice(1)).version);
});

test('楼层临时校正、逐段改稿分类、全选与范围保存仅影响确认的选段', async t => {
    const floor = { text: '原始楼层', index: 4, messageId: 'msg-3', candidateId: 'item-A', assertActive() {} };
    const { ui, ctx, mount, calls, approvals } = setup(t, { floor });
    await configure(ui);
    assert.equal(ui.get('text').readOnly, true);
    await ui.click('correct');
    ui.change('text', '甲【乙】丙');
    await ui.open('segments');
    ui.change('quotes', '错误规则');
    await ui.click('apply-quotes');
    assert.match(ui.get('quote-error').textContent, /每行/);
    ui.change('quotes', '【】');
    await ui.click('apply-quotes');
    ui.change('type-2', 'dialogue');
    ui.change('copy-2', '末段校正');
    ui.change('range', 'dialogue');
    await ui.click('select-none');
    await ui.click('generate');
    assert.equal(approvals.length, 0);
    await ui.click('select-all');
    await ui.click('generate');
    assert.equal(approvals.length, 1);
    assert.match(approvals[0].preview, /模拟演绎[\s\S]*【乙】[\s\S]*末段校正/);
    assert.doesNotMatch(approvals[0].preview, /原始楼层|甲|丙/);
    assert.deepEqual(calls.map(c => c.messages[1].content), ['【乙】', '末段校正']);
    assert.equal(floor.text, '原始楼层');
    const entries = await ctx.voice.history();
    assert.equal(entries[0].source.messageId, 'msg-3');
    assert.equal(entries[0].source.candidateId, 'item-A');
    assert.equal(entries[0].source.floorIndex, 4);
    assert.equal(entries[0].source.version, entries[1].source.version);
    assert.equal(entries[0].type, 'dialogue');
    assert.equal(entries[0].emotion, '模拟演绎');
    await ui.click('save');
    assert.deepEqual(ctx.preferences.read().value, { range: 'dialogue', quotes: '【】' });
    assert.doesNotMatch(JSON.stringify([ctx.store.read(), ctx.preferences.read(), ctx.scratch]), /合成|原始楼层|末段校正|synthetic-token|模拟演绎/);
    await ui.click('restore');
    assert.equal(ui.get('text').value, floor.text);
    assert.equal(ui.get('text').readOnly, true);
    const again = mount();
    assert.equal(again.get('range').value, 'dialogue');
    assert.equal(again.get('quotes').value, '【】');
    assert.equal(again.get('text').value, '');
});

test('仅生成、补失败段、音频库离线重听和下载、重生另存与删除', async t => {
    const { ui, ctx, tracks, calls, approvals } = setup(t, {
        request: (_, n) => n === 2 ? new Response('bad', { status: 500 }) : success(),
    });
    await configure(ui);
    ui.change('text', '第一段\n第二段\n第三段');
    await ui.click('generate');
    assert.equal(calls.length, 3);
    assert.equal(tracks.length, 0);
    assert.match(ui.get('retry').textContent, /1 段/);
    assert.match(ui.get('status').textContent, /仅本次/);
    await ui.click('retry');
    assert.equal(ui.get('retry').hidden, true);
    assert.equal(calls.length, 4);
    assert.match(approvals[1].preview, /第二段/);
    assert.doesNotMatch(approvals[1].preview, /第一段|第三段/);
    await ui.open('history');
    ui.change('history-search', '第二段');
    assert.match(ui.get('history-status').textContent, /共 1 段/);
    await ui.click('clear-config');
    await ui.click('replay-0');
    await ui.click('download-0');
    assert.equal(tracks.length, 1);
    assert.equal(calls.length, 4);
    assert.equal(approvals.length, 2);
    assert.match(ui.downloads[0], /\.wav$/);
    await ui.click('regenerate-0');
    assert.equal(calls.length, 4);
    assert.match(ui.get('status').textContent, /先配置/);
    await configure(ui);
    await ui.click('regenerate-0');
    assert.equal(calls.length, 5);
    assert.equal((await ctx.voice.history()).length, 4);
    assert.equal(tracks.length, 1);
    await ui.click('remove-0');
    assert.equal((await ctx.voice.history()).length, 3);
    assert.equal(calls.length, 5);
});

test('编辑文字阻断待确认或在途合成，不发送余段或恢复迟到结果', async t => {
    const sent = Promise.withResolvers(), late = Promise.withResolvers();
    const { ui, calls, tracks, ctx } = setup(t, { request: () => { sent.resolve(); return late.promise; } });
    await configure(ui);
    ui.change('text', '第一段\n第二段');
    const pending = ui.click('play');
    await sent.promise;
    ui.change('text', '另一份');
    late.resolve(success());
    await pending;
    assert.equal(calls.length, 1);
    assert.equal(tracks.length, 0);
    assert.match(ui.get('status').textContent, /已更改/);
    assert.deepEqual(await ctx.voice.history(), []);
});

test('四条服务路径分别配置，切换清空凭据，错误地址拒绝且不泄露密钥', async t => {
    const { ui, ctx, calls } = setup(t);
    await ui.open('service');
    await ui.click('configure');
    assert.equal((await ctx.voice.settings()).provider, 'azuma');
    ui.change('provider', 'mimo');
    ui.change('remote', true);
    ui.change('url', 'http://invalid.example');
    ui.change('remote-key', 'test-secret');
    await ui.click('configure');
    assert.match(ui.get('service-status').textContent, /HTTPS/);
    assert.equal(ui.get('remote-key').value, '');
    ui.change('url', 'https://example.invalid');
    ui.change('remote-key', 'test-secret');
    await ui.click('configure');
    assert.equal((await ctx.voice.settings()).remote, true);
    ui.change('provider', 'mimo-direct');
    ui.change('mimo-key', 'test-secret');
    ui.change('provider', 'volcengine');
    assert.equal(ui.get('mimo-key').value, '');
    ui.change('volc-app', 'test-app');
    ui.change('volc-token', 'test-secret');
    ui.change('narration-volc-emotion', 'calm');
    await ui.click('configure');
    assert.equal((await ctx.voice.settings()).profiles.narration.volcEmotion, 'calm');
    assert.equal(calls.length, 0);
    assert.doesNotMatch(JSON.stringify(ui.all().map(el => [el.textContent, el.value])), /test-secret|test-app/);
});

test('本机配置页只指向已确认的默认回环地址，切到远端或自定义地址时隐藏', async t => {
    const { ui } = setup(t);
    await ui.open('service');
    const opened = [], doc = ui.root.ownerDocument, create = doc.createElement;
    doc.createElement = tag => {
        const el = create(tag);
        if (tag === 'a') el.click = () => opened.push([el.href, el.rel, el.target]);
        return el;
    };
    doc.defaultView.confirm = () => false;
    await ui.click('open-config');
    assert.deepEqual(opened, []);
    doc.defaultView.confirm = () => true;
    await ui.click('open-config');
    assert.deepEqual(opened, [['http://127.0.0.1:9883/', 'noopener noreferrer', '_blank']]);
    ui.change('url', 'http://127.0.0.1:8888');
    assert.equal(ui.get('open-config').hidden, true);
    ui.change('provider', 'mimo');
    await ui.click('open-config');
    assert.equal(opened[1][0], 'http://127.0.0.1:9884/');
    ui.change('remote', true);
    assert.equal(ui.get('open-config').hidden, true);
    await ui.get('open-config').onclick();
    assert.equal(opened.length, 2);
});

test('云端测试只用示例句，点击停止检测后不回放或保存', async t => {
    const sent = Promise.withResolvers(), late = Promise.withResolvers();
    const { ui, ctx, calls, approvals, tracks } = setup(t, { request: () => { sent.resolve(); return late.promise; } });
    await configure(ui);
    ui.change('text', '当前聊天草稿不可用于检测');
    const check = ui.click('check-service');
    await sent.promise;
    assert.equal(calls[0].messages[1].content, '你好，语音测试。');
    assert.doesNotMatch(approvals[0].preview, /当前聊天草稿/);
    await ui.click('cancel-check');
    await check;
    late.resolve(success());
    assert.match(ui.get('service-status').textContent, /取消/);
    assert.deepEqual(await ctx.voice.history(), []);
    assert.equal(tracks.length, 0);
});

test('服务增益和长停顿分开保存，切换浏览器语音时限制音量但保留原设置', async t => {
    const { ui, ctx, mount } = setup(t, { AudioContext: class {} });
    await configure(ui);
    assert.equal(ui.get('dialogueVolume').max, 2);
    assert.equal(ui.get('dialoguePauseMs').max, 5000);
    ui.change('dialogueVolume', '1.5');
    ui.change('volume', '0.8');
    ui.change('dialoguePauseMs', '3000');
    await ui.click('save');
    const saved = ctx.store.read().value;
    assert.equal(saved.dialogueVolume, 1.5);
    assert.equal(saved.volume, .8);
    assert.equal(saved.dialoguePauseMs, 3000);
    ui.close();
    const reopened = mount();
    assert.equal(Number(reopened.get('dialogueVolume').value), 1.5);
    reopened.change('engine', 'local');
    assert.equal(Number(reopened.get('dialogueVolume').value), 1);
    assert.match(reopened.get('gain-notice').textContent, /100%/);
    reopened.change('engine', 'legacy');
    assert.equal(Number(reopened.get('dialogueVolume').value), 1.5);
    assert.equal(Number(reopened.get('dialoguePauseMs').value), 3000);
});
