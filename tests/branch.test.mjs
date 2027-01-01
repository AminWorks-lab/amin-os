import assert from 'node:assert/strict';
import test from 'node:test';
import { createDirectory } from '../core/directory.js';
import { catalog, contracts } from '../catalog.js';
import { branchHost, registerBranchReceiver, waitForBranch, withBranchReceipt } from '../host/branch.js';
import { selection } from '../host/selection.js';
import { createProgress } from '../services/progress/index.js';
import { apply, decode, emptyGraph } from '../services/progress/model.js';
import { startBranch } from '../services/progress/branch.js';
import * as status from '../apps/status/model.js';
import { branchAction } from '../ui/branch.js';

const owner = 'amin.status';
const models = new Map([[owner, { ...status, schema: 1 }]]);
const value = { groups: [{ id: 'g', title: '行程', fields: [
    { id: 'people', name: '人数', type: 'number', value: '3' },
] }] };
const key = (chat, type, account = '甲', integrity = chat) =>
    JSON.stringify([['user', account], type, 'A', chat, integrity]);

function fixture(type = 'character') {
    const source = new AbortController(), target = new AbortController();
    const chat = [{ mes: '早上', is_user: true }, { is_system: true, mes: '提示' },
        { name: '甲', mes: '同行', swipes: ['回家', '同行'], swipe_id: 1 }, { mes: '后文' }];
    const scope = { key: key('原文', type), context: () => ({ chat }), assertActive() {} };
    const { tokens } = selection(scope, { index: 2, assertActive() {} });
    const graph = apply(apply(emptyGraph(scope.key), tokens, owner, models, { type: 'edit', value, head: -1 }),
        tokens, owner, models, { type: 'pin', title: '途中', head: 0 });
    const original = structuredClone(graph);
    const targetCtx = { chat: structuredClone(chat.slice(0, 3)), chatMetadata: { main_chat: '原文' } };
    const next = { key: key('新分支', type), context: () => targetCtx, assertActive() {} };
    const h = { targetCtx, next, target, source, chat, created: 0, accepted: true, reports: [], original };
    const service = createProgress({
        scope: next, directory: createDirectory(catalog, contracts), signal: target.signal, drafts: new Map(),
        storage: { async rawProgress() { return h.raw; }, async load() { return { progress: h.meta }; } },
        current: () => h.meta, confirm(prompt) {
            assert.match(prompt.title, /收纳分支副本/);
            h.onRestore?.();
            return h.accepted;
        },
        async commit(change, verify, after) {
            verify();
            h.meta = change.meta;
            h.raw = change.raw;
            after();
        },
    });
    h.receiver = { scope: next, signal: target.signal, report: note => h.reports.push(note),
        restore: (file, check) => service.restore(file, check, target.signal) };
    const store = new Map();
    const locks = { request: (_key, _options, callback) => callback({}) };
    h.parameters = { graph, pin: graph.pins[0], scope, models, signal: source.signal,
        confirm: async () => true, check() {},
        host: () => branchHost(async () => ({ async branchChat(index) {
            h.created++;
            assert.equal(index, 2);
            source.abort();
            return '新分支';
        } })),
        receipt: (id, run) => withBranchReceipt(id, run, locks, {
            getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k),
        }),
        receive: async matches => {
            assert.equal(matches(key('新分支', type, '乙')), false);
            assert.equal(matches(key('无关聊天', type)), false);
            assert.equal(matches(key('新分支', type === 'group' ? 'character' : 'group')), false);
            assert.equal(matches(next.key), true);
            return h.receiver;
        },
    };
    h.start = options => startBranch({ ...h.parameters, ...options });
    h.retry = options => h.start({ signal: new AbortController().signal, ...options });
    h.store = store;
    return h;
}

for (const type of ['character', 'group']) test(type + ' 按真实楼层创建分支，只收纳一份进度且原聊不变', async () => {
    const h = fixture(type);
    const before = structuredClone(h.chat);
    await h.start({ pin: type === 'group' ? { version: 0 } : h.parameters.pin });
    const saved = decode(h.next.key, h.meta, h.raw, models);
    assert.equal(saved.pins.length, 1);
    assert.equal(saved.nodes[0].head, -1);
    assert.deepEqual(saved.values[0].value, value);
    assert.equal(h.raw.includes('原文'), false);
    assert.equal(h.raw.includes('同行'), false);
    assert.deepEqual(h.chat, before);
    assert.deepEqual(h.parameters.graph, h.original);
    assert.equal(h.created, 1);
    assert.deepEqual([...h.store.values()], ['done']);
});

test('原聊天取消和前文变化均不创建；检查点只到指定楼，后文可不同', async () => {
    const h = fixture();
    assert.equal(await h.start({ confirm: () => false }), '');
    await assert.rejects(h.start({ verify() { throw Object.assign(Error(), { code: 'CONFLICT' }); } }),
        { code: 'CONFLICT' });
    await assert.rejects(h.start({ confirm() { h.chat[0].mes = '已改'; return true; } }), { code: 'EXPIRED' });
    await assert.rejects(h.start(), { code: 'BRANCH_PATH' });
    h.chat[0].mes = '早上';
    h.chat[2].swipe_id = 0;
    h.chat[2].mes = '回家';
    await assert.rejects(h.start(), { code: 'BRANCH_PATH' });
    assert.equal(h.created, 0);
    assert.equal(h.store.size, 0);
});

test('收纳取消后重新进入既有分支，不重复创建；成功后禁止再次创建', async () => {
    const h = fixture();
    h.accepted = false;
    await h.start();
    assert.equal(h.raw, undefined);
    assert.equal([...h.store.values()][0].includes('新分支'), false);
    h.accepted = true;
    h.next.key = key('新分支', 'character', '甲', '替换');
    await assert.rejects(h.retry(), { code: 'BRANCH_SCOPE' });
    h.next.key = key('新分支', 'character');
    await h.retry();
    await assert.rejects(h.retry(), { code: 'BRANCH_DONE' });
    assert.equal(h.created, 1);
    assert.ok(h.raw);
});

test('宿主未提供 API、失败回执以及调用后未知结果分别处理', async () => {
    const h = fixture();
    await assert.rejects(h.start({ host: () => branchHost(async () => ({})) }), { code: 'BRANCH_HOST' });
    await assert.rejects(h.start({ host: async () => () => null }), { code: 'BRANCH_CANCELLED' });
    assert.equal(h.store.size, 0);
    await assert.rejects(h.start({ host: async () => () => { throw Error('timeout'); } }), { code: 'BRANCH_UNCERTAIN' });
    await assert.rejects(h.retry(), { code: 'BRANCH_UNCERTAIN' });
    assert.equal(h.created, 0);
});

test('首次回读失败也要绑定目标身份，同名聊天换了完整标识后不得重试收纳', async () => {
    const h=fixture(), original=h.targetCtx.chat[0].mes;
    h.targetCtx.chat[0].mes='前文不同';
    await assert.rejects(h.start(),{code:'BRANCH_PATH'});
    h.targetCtx.chat[0].mes=original;
    h.next.key=key('新分支','character','甲','同名新标识');
    await assert.rejects(h.retry(),{code:'BRANCH_SCOPE'});
    assert.equal(h.created,1);
    assert.equal(h.raw,undefined);
    h.next.key=key('新分支','character');
    await h.retry();
    assert.ok(h.raw);
    assert.equal(h.created,1);
});

test('分支创建前检查独立楼层草稿，确认期间新增的暂存也不能忽略', async () => {
    const h=fixture(), floorDrafts=new Map();
    const drafts=new Map([['amin.writing',{memory:{floorDrafts}}]]);
    await assert.rejects(h.start({drafts,confirm:async()=>{
        floorDrafts.set('a',{dirty:true,text:'楼层稿'});
        return true;
    }}),{code:'DIRTY'});
    assert.equal(h.created,0);
    await assert.rejects(h.start({drafts}),{code:'DIRTY'});
    floorDrafts.clear();
    await h.start({drafts});
    assert.equal(h.created,1);
});

test('目标归属、前文、长度、收纳确认期间编辑任一不符时拒绝写入', async () => {
    for (const mutate of [
        h => { h.targetCtx.chatMetadata.main_chat = '其他'; },
        h => { h.targetCtx.chat[1].mes = '不同'; },
        h => { h.targetCtx.chat.push({ mes: '增补' }); },
        h => { h.onRestore = () => { h.targetCtx.chat[0].mes = '修改'; }; },
    ]) {
        const h = fixture();
        mutate(h);
        await assert.rejects(h.start());
        assert.equal(h.raw, undefined);
        assert.equal(h.created, 1);
    }
});

test('目标会话可以在宿主返回前或返回后注册，过期后不可复用', async () => {
    const h = fixture();
    const matches = k => k === h.next.key;
    const waiting = waitForBranch(matches, 1000);
    registerBranchReceiver(h.receiver);
    assert.equal(await waiting, h.receiver);
    assert.equal(await waitForBranch(matches, 1000), h.receiver);
    h.target.abort();
    await assert.rejects(waitForBranch(matches, 1), { code: 'BRANCH_TIMEOUT' });
});

test('新建按钮防止未保存编辑与双击，存储不可用时不启动宿主', async () => {
    let blocked = true, creates = 0;
    const click = branchAction({ view: { branch() { creates++; } }, notice() {}, blocked: () => blocked });
    await click({});
    assert.equal(creates, 0);
    blocked = false;
    await Promise.all([click({}), click({})]);
    assert.equal(creates, 1);
    assert.throws(() => withBranchReceipt('abc', () => {}, null, null), { code: 'BRANCH_STORAGE' });
    assert.throws(() => withBranchReceipt('abc', () => {},
        { request: (_, __, callback) => callback(null) }, {}), { code: 'BUSY' });
});
