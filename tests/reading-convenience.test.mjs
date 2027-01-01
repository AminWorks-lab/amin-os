import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../apps/reading/index.js';
import { createVoiceService } from '../services/voice/index.js';

function fixture(t, { floor, rows = [], preferences } = {}) {
    const life = new AbortController();
    const calls = [];
    const doc = {
        defaultView: { confirm: () => true },
        createElement(tag) {
            return {
                tag, dataset: {}, children: [], ownerDocument: doc, value: '',
                append(el) { this.children.push(el); },
                replaceChildren() { this.children = []; },
                remove() {}, setAttribute(k, v) { this[k] = v; },
            };
        },
    };
    const root = doc.createElement('div');
    function all(el) { return [el, ...el.children.flatMap(all)]; }
    const get = id => all(root).find(el => el.dataset.testid === 'reading-' + id);
    const app = activate({
        scratch: {}, preferences, signal: life.signal, assertActive: () => life.signal.throwIfAborted(),
        store: { read: () => ({ version: 1, value: null }) },
        voice: {
            history: async () => rows,
            settings: async () => ({ provider: 'azuma' }),
            configure: async config => calls.push(config),
            available: () => true,
            replay: async id => { calls.push(id); },
        },
    });
    const close = app.mount(root, { floor });
    t.after(() => { close(); life.abort(); });
    async function open(id) {
        get(id).open = true;
        get(id).ontoggle();
        await new Promise(resolve => setImmediate(resolve));
    }
    function change(id, value) {
        const el = get(id);
        if (el.type === 'checkbox') el.checked = value;
        else el.value = value;
        (el.oninput ?? el.onchange)?.();
    }
    return { calls, get, change, open, close };
}
const source = { messageId: 'msg', candidateId: 'candidate-a', floorIndex: 0 };
const rows = [
    { id: 'other', source: { ...source, candidateId: 'candidate-b' } },
    { id: 'old', source: { ...source, messageId: 'old' } },
    { id: 'number', source: { ...source, candidateId: 1 } },
    { id: 'independent' },
    { id: 'exact', source: { ...source, floorIndex: 2 } },
].map(item => ({ ...item, text: '相同正文', voiceName: 'Cloud Voice', emotion: '温柔' }));

test('楼内只显示同一消息和候选的录音，查找后按录音 ID 重听，失效楼层不能再操作', async t => {
    let live = true;
    const floor = { ...source, text: '相同正文', index: 0, assertActive() { assert.ok(live); } };
    const { calls, get, open, change } = fixture(t, { floor, rows });
    await open('history');
    assert.deepEqual(calls, []);
    assert.equal(get('history-status').textContent, '共 1 段');
    get('replay-0').onclick();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['exact']);
    change('history-search', 'cloud');
    get('history-chat').onclick();
    assert.equal(get('history-status').textContent, '共 5 段');
    change('history-search', 'candidate-b');
    assert.equal(get('history-status').textContent, '共 1 段');
    get('history-candidate').onclick();
    assert.equal(get('replay-0'), undefined);
    change('history-search', '温柔');
    live = false;
    get('replay-0').onclick();
    assert.match(get('history-status').textContent, /楼层已变化/);
    assert.deepEqual(calls, ['exact']);
});

test('只有候选序号或缺少消息标识时不推断归属', async t => {
    for (const labels of [{ candidateId: 1, messageId: 'msg' }, { candidateId: 'candidate-a' }]) {
        const floor = { ...labels, index: 0, text: '相同正文', assertActive() {} };
        const { get, open } = fixture(t, { floor, rows });
        await open('history');
        assert.equal(get('history-candidate'), undefined);
        assert.equal(get('history-status').textContent, '共 5 段');
    }
});

test('服务切换暂存各自地址，远程需重新勾选，凭据不跨模式或地址', async t => {
    const { get, open, change, calls, close } = fixture(t);
    await open('service');
    change('url', 'http://localhost:8801');
    change('provider', 'mimo');
    change('url', 'http://127.0.0.1:8802');
    change('remote', true);
    change('url', 'https://voice.invalid');
    change('remote-key', 'discard');
    change('remote', false);
    assert.equal(get('remote-key').value, '');
    assert.equal(get('url').value, 'http://127.0.0.1:8802');
    change('provider', 'azuma');
    assert.equal(get('url').value, 'http://localhost:8801');
    change('provider', 'mimo-direct');
    change('mimo-key', 'discard');
    change('provider', 'mimo');
    assert.equal(get('mimo-key').value, '');
    assert.equal(get('remote').checked, false);
    change('remote', true);
    assert.equal(get('url').value, 'https://voice.invalid');
    change('remote-key', 'discard');
    change('url', 'https://other.invalid');
    assert.equal(get('remote-key').value, '');
    for (const address of ['https://u:p@voice.invalid', 'https://voice.invalid/secret', 'https://voice.invalid/?key=test', 'http://insecure.invalid']) {
        change('url', address);
        change('remote', false);
        change('remote', true);
        assert.equal(get('url').value, '');
    }
    assert.deepEqual(calls, []);
    change('url', 'https://voice.invalid');
    change('remote-key', 'discard');
    close();
    assert.equal(get('url').value, '');
    assert.equal(get('remote-key').value, '');
});

function prefs() {
    let state = { value: null, version: 0 };
    return {
        read: () => structuredClone(state),
        async write(value, version) {
            if (version !== state.version) throw Error('冲突');
            state = { value: structuredClone(value), version: version + 1 };
            return { version: state.version };
        },
    };
}

test('常用方案按聊天隔离，范围与方案并发保存不互相覆盖，载入不应用、不播放、不转存凭据', async t => {
    const preferences = prefs();
    const a = fixture(t, { preferences, floor: { ...source, index: 0, text: '未公开的原文', assertActive() {} } });
    const stale = fixture(t, { preferences });
    await a.open('service');
    a.change('provider', 'mimo');
    a.change('remote', true);
    a.change('url', 'https://studio.invalid');
    a.change('remote-key', 'SECRET');
    a.change('voice-prompt', '沉稳');
    a.change('dialogue-emotion', 'custom');
    a.change('dialogue-instruction', '俏皮但克制');
    a.change('narration-emotion', '温柔');
    a.change('preset-name', '远程');
    a.change('range', 'dialogue');
    await a.get('preset-save').onclick();
    a.change('provider', 'volcengine');
    a.change('volc-app', 'SECRET');
    a.change('volc-token', 'SECRET');
    a.change('speaker', 'speaker-123');
    a.change('dialogue-volc-emotion', 'happy');
    a.change('preset-name', '火山');
    await a.get('preset-save').onclick();
    a.change('provider', 'mimo-direct');
    a.change('mimo-key', 'SECRET');
    a.change('preset-name', '直连');
    await a.get('preset-save').onclick();
    assert.equal(preferences.read().value.range, 'dialogue');
    assert.equal(preferences.read().value.voicePresets.length, 3);
    assert.doesNotMatch(JSON.stringify(preferences.read()), /未公开的原文|SECRET|remoteKey|volcAppId|volcToken|mimoKey/);
    assert.deepEqual(a.calls, []);
    await stale.open('service');
    stale.change('preset-name', '过期窗口');
    await stale.get('preset-save').onclick();
    assert.match(stale.get('preset-status').textContent, /未能保存/);
    const other = fixture(t, { preferences: prefs() });
    await other.open('service');
    assert.equal(other.get('preset-list').children.length, 0);
    const fresh = fixture(t, { preferences });
    await fresh.open('service');
    fresh.change('provider', 'mimo-direct');
    fresh.change('mimo-key', 'SECRET');
    fresh.get('preset-load').onclick();
    assert.equal(fresh.get('provider').value, 'mimo');
    assert.equal(fresh.get('remote').checked, true);
    assert.equal(fresh.get('url').value, 'https://studio.invalid');
    assert.equal(fresh.get('remote-key').value, '');
    assert.equal(fresh.get('mimo-key').value, '');
    assert.equal(fresh.get('dialogue-instruction').value, '俏皮但克制');
    assert.equal(fresh.get('narration-emotion').value, '温柔');
    assert.equal(fresh.get('voice-prompt').value, '沉稳');
    fresh.change('preset-list', '1');
    fresh.get('preset-load').onclick();
    assert.equal(fresh.get('speaker').value, 'speaker-123');
    assert.equal(fresh.get('dialogue-volc-emotion').value, 'happy');
    assert.equal(fresh.get('volc-token').value, '');
    await fresh.get('preset-delete').onclick();
    assert.equal(preferences.read().value.voicePresets.length, 2);
    assert.deepEqual(fresh.calls, []);
});

test('方案拒绝 URL 内凭据、路径、查询和非本机的明文地址', async t => {
    const preferences = prefs();
    const ui = fixture(t, { preferences });
    await ui.open('service');
    ui.change('preset-name', '不应保存');
    for (const url of ['http://u:p@localhost', 'http://localhost/path', 'http://localhost/?token=secret', 'http://studio.invalid']) {
        ui.change('url', url);
        await ui.get('preset-save').onclick();
        assert.equal(preferences.read().value, null);
    }
});

test('音频库按分类和真实生成批次定位，保留同一批内的候选边界、按原稿位置重听', async t => {
    const floor = { ...source, text: '原文', index: 0, assertActive() {} };
    const item = { source, batch: 'a', type: 'dialogue', position: 2, total: 2, text: '原文' };
    const ui = fixture(t, { floor, rows: [
        { ...item, id: '2' }, { ...item, id: 'other', batch: 'b' },
        { ...item, id: 'another-candidate', source: { ...source, candidateId: 'other' } },
        { ...item, id: '1', type: 'narration', position: 1 },
    ] });
    await ui.open('history');
    ui.change('history-type', 'dialogue');
    assert.equal(ui.get('history-status').textContent, '共 2 段');
    ui.get('batch-0').onclick();
    assert.match(ui.get('history-status').textContent, /原稿顺序 · 2 条/);
    ui.get('replay-0').onclick();
    assert.deepEqual(ui.calls, ['1']);
    ui.get('history-reset').onclick();
    assert.equal(ui.get('history-status').textContent, '共 3 段');
});

test('补生成和单段重生保留段号，不同任务同文不合批，拒绝调用方伪造批次', async t => {
    let attempt = 0;
    const voice = createVoiceService({
        getSettings: () => ({ provider: 'mimo-direct', cloud: { mimoKey: 'mock' } }),
        assertActive() {}, confirm: async () => true,
        request: async () => ++attempt === 2 ? Response.json({}) :
            Response.json({ choices: [{ message: { audio: { data: btoa('a'.repeat(72)) } } }] }),
    });
    t.after(() => voice.dispose());
    const parts = ['一', '二', '三'].map(text => ({
        type: 'dialogue', text, speed: 1, volume: 1, pauseMs: 0, batch: 'fake', position: 10, total: 100,
    }));
    const result = await voice.play(parts, { generateOnly: true });
    assert.equal(result.failed, 1);
    await voice.play([], { retryId: result.retryId });
    const entries = (await voice.history()).sort((a, b) => a.position - b.position);
    assert.deepEqual(entries.map(r => r.text), ['一', '二', '三']);
    const batch = entries[0].batch;
    assert.ok(batch && batch !== 'fake');
    assert.ok(entries.every(r => r.batch === batch && r.total === 3));
    await voice.regenerate(entries[1].id);
    await voice.play(parts, { generateOnly: true });
    const all = await voice.history();
    assert.equal(all.filter(r => r.batch === batch && r.position === 2).length, 2);
    assert.equal(all.filter(r => r.batch !== batch).length, 3);
});
