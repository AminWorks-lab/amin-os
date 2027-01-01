import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { emptyRecord } from '../core/storage.js';
import { settingsOf } from '../apps/writing/draft.js';
import { restoreChat } from '../services/transfer.js';

const W = 'amin.writing', R = 'amin.reading';
const packet = value => ({ value, version: 17, schema: 1 });
const writing = () => ({ text: '写作正文', style: '平静', settings: settingsOf({ count: 2, mode: 'author' }) });
const reading = () => ({ text: '朗读正文', rate: 1.5, volume: .4, voice: 'voice-1', pauseMs: 200,
    engine: 'legacy', dialogueRate: .7, dialogueVolume: .65, dialoguePauseMs: 50 });
const file = data => new Blob([JSON.stringify(data)]);
function setup() {
    const directory = createDirectory(catalog, contracts);
    const state = emptyRecord('A');
    state.apps[W] = { instance: 'existing', enabled: true };
    state.data[W] = { version: 4, schema: 1, value: { text: '原稿' } };
    state.preferences = { [R]: { version: 1, value: { range: 'dialogue' } } };
    const incoming = {
        format: 'amin-app-content/1', scope: 'A', chat: '备份时的标题',
        data: { [W]: packet(writing()), [R]: packet(reading()), 'amin.ai': packet({ key: 'private' }) },
        preferences: { [R]: { version: 1, value: { range: 'all' } } },
        grants: { [W]: { target: R, id: 'injected' } }, apps: { [R]: { enabled: true } },
        progress: { raw: 'private' },
    };
    const life = new AbortController();
    const prompt = [], writes = [], drafts = new Map();
    const ctx = {
        scope: { key: 'A', label: '当前聊天', assertActive() { life.signal.throwIfAborted(); } },
        directory, signal: life.signal, current: () => state, drafts,
        confirm: async options => { prompt.push(options); return [0, 1]; },
        save: async (values, check) => { check(); writes.push(values); },
    };
    return { state, incoming, life, prompt, drafts, writes,
        run: options => restoreChat({ ...ctx, file: file(incoming), ...options }) };
}

test('同聊天跨标题导入两应用只调用一次保存，禁用与未安装状态、权限、凭据和进度均不进入写入', async () => {
    const h = setup();
    h.state.apps[W].enabled = false;
    assert.match(await h.run(), /已导入/);
    assert.equal(h.prompt.length, 1);
    const prompt = h.prompt[0];
    assert.equal(prompt.choices.length, 2);
    assert.match(prompt.choices[0].title, /已停用/);
    assert.match(prompt.choices[1].title, /未安装/);
    assert.match(prompt.detail, /原稿/);
    assert.match(prompt.detail, /写作正文/);
    assert.equal(prompt.dangerous, true);
    assert.doesNotMatch(JSON.stringify(prompt), /private|injected/);
    assert.deepEqual(h.writes, [{ [W]: writing(), [R]: reading() }]);
    assert.equal(h.state.apps[R], undefined);
    assert.equal(h.state.preferences[R].value.range, 'dialogue');
});

test('按勾选项提交，取消、空选和伪造下标均无写入', async () => {
    for (const selected of [false, [], true, [0, 0], ['0'], [2], [-1], [1.1], Array(1)]) {
        const h = setup();
        const result = h.run({ confirm: async () => selected });
        if (selected === false || (Array.isArray(selected) && !selected.length)) assert.equal(await result, '');
        else await assert.rejects(result, { code: 'DENIED' });
        assert.deepEqual(h.writes, []);
    }
    const h = setup();
    await h.run({ confirm: async () => [1] });
    assert.deepEqual(h.writes, [{ [R]: reading() }]);
});

test('同名聊天仍需键匹配，旧导出缺失身份、文件过大、格式错误及空项目均不提示写入', async () => {
    const h = setup();
    h.incoming.chat = '当前聊天';
    for (const scope of [undefined, 'B', null, '']) {
        await assert.rejects(h.run({ file: file({ ...h.incoming, scope }) }), { code: 'SCOPE' });
    }
    for (const invalid of [new Blob(['{']), new Blob([]), { size: 33554433, text: assert.fail },
        file({ ...h.incoming, format: 'other' }), file({ ...h.incoming, data: [] }),
        file({ ...h.incoming, data: { 'amin.ai': {} } })]) await assert.rejects(h.run({ file: invalid }));
    assert.equal(h.prompt.length + h.writes.length, 0);
});

test('拒绝字段走私、未知版本、类型错误、越界参数和原型键，不部分写入', async () => {
    for (const [id, value] of [
        [W, { ...writing(), style: 2 }], [W, { ...writing(), config: {} }],
        ...[{ count: 7 }, { mode: 'bad' }, { recent: 1 }, { depth: 0 }, { key: 'private' },
            { recentStyles: Array(6).fill('x') }, { recentStyles: ['x', {}] }].map(settings => [W, { text: 'x', settings }]),
        [R, { ...reading(), engine: 'cloud' }], [R, { ...reading(), cloud: { mimoKey: 'private' } }],
        [R, { ...reading(), volume: 1.2 }], [R, { ...reading(), rate: '1' }], [R, { ...reading(), pauseMs: -1 }],
        [R, JSON.parse('{"text":"a","__proto__":{"bad":1}}')], [R, { text: null }],
    ]) {
        const h = setup();
        h.incoming.data[id] = packet(value);
        await assert.rejects(h.run(), { code: 'FILE' });
        assert.equal(h.prompt.length + h.writes.length, 0);
    }
    for (const metadata of [{ schema: 2 }, { version: 0 }, { version: '1' }, { grants: {} }]) {
        const h = setup();
        Object.assign(h.incoming.data[W], metadata);
        await assert.rejects(h.run(), { code: 'FILE' });
    }
    const h = setup();
    h.incoming.data[R].value.text = 'x'.repeat(2 * 1024 * 1024);
    await assert.rejects(h.run(), { code: 'LIMIT' });
});

test('脏草稿不会被勾选覆盖，干净朗读缓存不阻拦；无差异则跳过', async () => {
    const h = setup();
    h.drafts.set(W, { memory: { draft: { text: '不覆盖的草稿' } } });
    h.drafts.set(R, { memory: { draft: { dirty: false } } });
    await h.run({ confirm: async prompt => {
        assert.match(prompt.description, /写作有未保存/);
        assert.equal(prompt.choices.length, 1);
        return [0];
    } });
    assert.deepEqual(h.writes, [{ [R]: reading() }]);
    assert.equal(h.drafts.get(W).memory.draft.text, '不覆盖的草稿');
    h.state.data[R] = packet(reading());
    assert.match(await h.run({ confirm: assert.fail }), /未修改/);
    assert.equal(h.writes.length, 1);
});

test('读取、核对和排队提交期间变更或切换聊天均阻断写入', async () => {
    for (const stage of ['read', 'confirm', 'save']) {
        const h = setup();
        const change = () => { h.state.data[W].value.text = '另一窗口更新'; };
        const options = {
            read: { file: { size: 1, text: async () => { change(); return JSON.stringify(h.incoming); } } },
            confirm: { confirm: async () => { change(); return [0]; } },
            save: { save: async (values, check) => { change(); check(); assert.fail('漏过冲突'); } },
        };
        await assert.rejects(h.run(options[stage]), { code: 'CONFLICT' });
        assert.equal(h.writes.length, 0);
    }
    const dirty = setup();
    await assert.rejects(dirty.run({ confirm: async () => {
        dirty.drafts.set(R, { memory: { draft: { dirty: true } } });
        return [1];
    } }), { code: 'DIRTY' });
    const expired = setup();
    await assert.rejects(expired.run({ confirm: async () => { expired.life.abort(); return [0]; } }), { code: 'EXPIRED' });
    assert.equal(dirty.writes.length + expired.writes.length, 0);
});

test('会话导出回导只更新本地版本，保留进度与授权并停用旧实例，不触发保存联动', async t => {
    const { openSession } = await import('../core/session.js');
    const { checkCommit } = await import('../core/storage.js');
    const life = new AbortController();
    t.after(() => life.abort());
    const scope = { key: 'chat-1', label: '同名聊天', assertActive() { life.signal.throwIfAborted(); } };
    const state = emptyRecord(scope.key);
    state.apps[W] = { instance: 'from', enabled: true };
    state.apps[R] = { instance: 'to', enabled: true };
    state.grants[W] = { id: 'grant', name: 'speech.speak@1', from: 'from', to: 'to', target: R };
    state.data[W] = { schema: 1, version: 4, value: { text: '本地写作' } };
    state.preferences = { [R]: { version: 1, value: { range: 'dialogue' } } };
    state.progress = { owners: {}, revision: 6 };
    let durable = structuredClone(state), commits = 0, automations = 0, lateEdit;
    const storage = {
        load: async () => structuredClone(durable),
        async commit(previous, next, check, signal, attachment) {
            checkCommit(previous, next, durable);
            check();
            assert.equal(attachment, undefined);
            commits++;
            durable = structuredClone(next);
            lateEdit?.();
        },
    };
    const directory = createDirectory(catalog.map(pkg => [W, R].includes(pkg.manifest.id) ? {
        ...pkg, load: async () => ({
            activate: sdk => ({
                mount(root) { root.sdk = sdk; },
                commands: { 'speech.speak@1': () => { automations++; return { accepted: true }; } },
                events: { 'self.saved@1': () => { automations++; } },
            }),
        }),
    } : pkg), contracts);
    const drafts = new Map();
    const session = await openSession({ scope, directory, contracts, storage, signal: life.signal,
        drafts, confirm: async options => options.choices.map((_, i) => i), changed() {}, committed() {}, report() {} });
    const root = {};
    await session.mount(W, root);
    const backup = session.exportData();
    assert.equal(backup.scope, scope.key);
    backup.data = { [W]: packet(writing()), [R]: packet(reading()) };
    assert.match(await session.restoreChat(file(backup)), /已导入/);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(automations, 0);
    assert.equal(root.sdk.signal.aborted, true);
    assert.equal(commits, 1);
    assert.deepEqual(durable.grants, state.grants);
    assert.deepEqual(durable.progress, state.progress);
    assert.deepEqual(durable.preferences, state.preferences);
    assert.deepEqual(durable.apps, state.apps);
    assert.equal(durable.data[W].version, 5);
    assert.equal(durable.data[R].version, 1);
    assert.deepEqual(durable.data[R].value, reading());
    assert.deepEqual(durable.data[W].value, writing());
    // The storage transaction has committed but its acknowledgement is still pending.
    await session.mount(W, root);
    lateEdit = () => { root.sdk.scratch.draft = { text: '回执前的新输入', version: 5 }; };
    backup.data[W].value.text = '又一版';
    await session.restoreChat(file(backup));
    assert.equal(drafts.get(W).memory.draft.text, '回执前的新输入');
    assert.equal(durable.data[W].value.text, '又一版');
    assert.equal(durable.data[R].version, 1);
});
