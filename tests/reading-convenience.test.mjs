import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../apps/reading/index.js';

function fixture(t, { floor, rows = [] } = {}) {
    const life = new AbortController();
    const calls = [];
    const doc = {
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
        scratch: {}, signal: life.signal, assertActive: () => life.signal.throwIfAborted(),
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
