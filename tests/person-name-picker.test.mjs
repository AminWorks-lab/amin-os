import assert from 'node:assert/strict';
import test from 'node:test';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { emptyRecord, checkCommit } from '../core/storage.js';
import { selection } from '../host/selection.js';
import { emptyGraph, apply, encode } from '../services/progress/model.js';
import * as people from '../apps/characters/model.js';
import { deferred } from './characters-dom.mjs';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const cards = 'amin.characters', target = 'amin.inventory';
const names = (...items) => ({ people: items.map((name, i) => ({
    ...people.person('hidden-id-' + i, name), identity: '未分享的背景', status: '未分享的近况',
})) });

async function room(t, { withSource = true, withProgress = true, flag = true, allowed = true,
    editor = false, source = people } = {}) {
    const life = new AbortController(), key = '甲', chat = [{ mes: '出发' }, { mes: '到站' }];
    t.after(() => life.abort());
    const scope = { key, label: key, context: () => ({ chat }), assertActive() {} };
    const record = { ...emptyRecord(key), revision: 1, token: 'first' };
    for (const owner of [cards, target]) record.apps[owner] = { instance: owner + '-first', enabled: true };
    const models = new Map([[cards, { ...people, schema: 1 }]]);
    const first = selection(scope, { index: 0, assertActive() {} }).tokens;
    let graph = apply(emptyGraph(key), first, cards, models, { type: 'edit', head: -1, value: names('旧楼人物') });
    graph = apply(graph, selection(scope).tokens, cards, models, {
        type: 'edit', head: 0, value: names('阿敏', ' 白鸥 ', '白鸥', '未选人物'),
    });
    const { meta, raw } = encode(graph, key, models);
    if (withProgress) record.progress = meta;
    const h = { chat, life, record, requests: [], reads: 0, writes: 0, answer: () => [0] };
    const storage = {
        async load() { return structuredClone(h.record); },
        async rawProgress() { h.reads++; return withProgress ? raw : undefined; },
        async commit(previous, next, check) {
            checkCommit(previous, next, h.record);
            check();
            h.writes++;
            h.record = structuredClone(next);
        },
    };
    const expose = sdk => { h.refs = sdk.references; };
    const directory = createDirectory(catalog.map(pkg => {
        if (pkg.manifest.id === cards) return { ...pkg, manifest: { ...pkg.manifest, nameSource: withSource },
            loadModel: async () => source };
        if (pkg.manifest.id !== target) return pkg;
        const manifest = { ...pkg.manifest, namePicker: flag, permissions: allowed ? ['references'] : [] };
        if (editor) return { ...pkg, manifest, load: async () => ({ mountEditor: (_, opts) => expose(opts) }) };
        return { manifest: { ...manifest, stores: ['chat'] },
            load: async () => ({ activate: sdk => ({ mount: () => expose(sdk) }) }) };
    }), contracts);
    h.session = await openSession({ scope, directory, contracts, storage, signal: life.signal,
        drafts: new Map(), changed() {}, report() {}, confirm(request) {
            h.requests.push(request);
            return h.answer(request);
        } });
    if (!editor) await h.session.mount(target, {});
    return h;
}

test('选姓名 · 人物卡声明唯一来源，接收端须同时声明姓名能力和引用权限', async t => {
    assert.deepEqual(catalog.filter(p => p.manifest.nameSource).map(p => p.manifest.id), [cards]);
    for (const name of ['inventory', 'journal', 'relationships', 'scene']) {
        const m = catalog.find(p => p.manifest.id === 'amin.' + name).manifest;
        assert.equal(m.namePicker, true);
        assert.ok(m.permissions.includes('references'));
    }
    assert.equal((await room(t, { allowed: false })).refs, undefined);
    const ordinary = (await room(t, { flag: false })).refs;
    assert.equal(typeof ordinary.pick, 'function');
    assert.equal(ordinary.pickNames, undefined);
    assert.equal(ordinary.canPickNames, undefined);
    for (const opts of [{ withSource: false }, { withProgress: false }]) {
        const h = await room(t, opts);
        assert.equal(h.refs.canPickNames(), false);
        await assert.rejects(h.refs.pickNames(), { code: 'UNAVAILABLE' });
        assert.equal(h.reads + h.requests.length, 0);
    }
});

test('选姓名 · 仅返回本次选中的姓名，同名提示且不绑定，单选多选都不发送详情或写入资料', async t => {
    const h = await room(t);
    assert.equal(h.refs.canPickNames(), true);
    assert.equal(h.reads, 0);
    const original = structuredClone(h.record);
    h.answer = req => {
        assert.match(req.description, /第 2 楼/);
        assert.deepEqual(req.choices.map(row => row.title), ['阿敏', '白鸥', '未选人物']);
        assert.match(req.choices[1].text, /同名/);
        assert.doesNotMatch(JSON.stringify(req), /hidden-id|未分享/);
        return req.single ? [1] : [0, 1];
    };
    assert.deepEqual(await h.refs.pickNames(), ['白鸥']);
    assert.deepEqual(await h.refs.pickNames({ multiple: true }), ['阿敏', '白鸥']);
    assert.deepEqual(h.requests.map(row => row.single), [true, false]);
    assert.deepEqual(h.record, original);
    assert.equal(h.writes, 0);
    assert.deepEqual(h.session.snapshot().apps.filter(m => m.running).map(m => m.id), [target]);
});

test('选姓名 · 取消返回空，拒绝越界、重复、稀疏下标和单选夹带多项', async t => {
    const h = await room(t);
    h.answer = () => false;
    assert.equal(await h.refs.pickNames(), null);
    for (const response of [true, [], [-1], [0, 0], [3], ['0'], [1, 2], Array(1)]) {
        h.answer = () => response;
        await assert.rejects(h.refs.pickNames(), { code: 'DECLINED' });
    }
    await assert.rejects(h.refs.pickNames({ multiple: 'false' }), { code: 'DENIED' });
    assert.equal(h.writes, 0);
});

test('选姓名 · 点击后首次异步读取前已切换候选，不弹出另一条候选的姓名', async t => {
    const h = await room(t);
    const task = h.refs.pickNames();
    h.chat[1].mes = '另一候选';
    await assert.rejects(task, { code: 'EXPIRED' });
    assert.equal(h.requests.length, 0);
});

test('选姓名 · 其他窗口停用、重装、修改进度或授权，弹窗前后均重读检查', async t => {
    for (const mutate of [
        record => { record.apps[cards].enabled = false; },
        record => { record.apps[cards].instance = 'replacement'; },
        record => { record.apps[target].instance = 'replacement'; },
        record => { record.preferences = { [cards]: { version: 1, value: {} } }; },
        record => { record.progress.digest = 'f'.repeat(64); },
        record => { record.token = 'new-token'; },
    ]) {
        const h = await room(t);
        h.answer = () => { mutate(h.record); return [1]; };
        await assert.rejects(h.refs.pickNames(), { code: 'EXPIRED' });
        await assert.rejects(h.refs.pickNames(), { code: 'EXPIRED' });
        assert.equal(h.requests.length, 1);
        assert.equal(h.writes, 0);
    }
});

test('选姓名 · 切换聊天、静默换候选、取消调用、来源卸载重装均丢弃迟到选择', async t => {
    for (const action of ['chat', 'swipe', 'cancel', 'reinstall']) {
        const h = await room(t), caller = new AbortController(), started = deferred(), pending = deferred();
        h.answer = request => { started.resolve(request); return pending.promise; };
        const rejected = assert.rejects(h.refs.pickNames({ signal: caller.signal }), { code: 'EXPIRED' });
        const request = await started.promise;
        if (action === 'chat') h.life.abort();
        if (action === 'cancel') caller.abort();
        if (action === 'swipe') h.chat[1].mes = '改道';
        if (action === 'reinstall') {
            await h.session.manage(cards, 'uninstall');
            assert.equal(h.refs.canPickNames(), false);
            await h.session.manage(cards, 'install');
            assert.equal(h.refs.canPickNames(), true);
        }
        if (action !== 'swipe') assert.equal(request.signal.aborted, true);
        pending.resolve([0]);
        await rejected;
    }
});

test('选姓名 · 来源校验错误不向调用应用透露未选人物或内部标识', async t => {
    const h = await room(t, { source: { ...people, personNames() { throw Error('未选人物 hidden-id-2'); } } });
    await assert.rejects(h.refs.pickNames(), error => {
        assert.equal(error.code, 'UNAVAILABLE');
        assert.doesNotMatch(error.stack, /未选人物|hidden-id/);
        return true;
    });
    assert.equal(h.requests.length, 0);
});

test('选姓名 · 进度窗口限定所开楼层，不能伪造另一楼，关闭窗口中止选择', { skip: !dom }, async t => {
    const h = await room(t, { editor: true });
    const { window } = new dom.JSDOM('<main></main>');
    t.after(() => window.close());
    const close = await h.session.mount(target, window.document.querySelector('main'),
        { floor: { index: 0, assertActive() {} } });
    assert.deepEqual(await h.refs.pickNames({ floor: { index: 1, assertActive() {} } }), ['旧楼人物']);
    assert.deepEqual(h.requests[0].choices.map(row => row.title), ['旧楼人物']);
    const pending = deferred(), started = deferred();
    h.answer = req => { started.resolve(req); return pending.promise; };
    const expired = assert.rejects(h.refs.pickNames({ signal: new AbortController().signal }), { code: 'EXPIRED' });
    const request = await started.promise;
    close();
    assert.equal(request.signal.aborted, true);
    pending.resolve([0]);
    await expired;
});
