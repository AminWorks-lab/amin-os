import test from 'node:test';
import assert from 'node:assert/strict';
import { historyDetails, exportPoint, collectPoint, filterHistory, branchFile } from '../services/progress/history.js';
import { createProgress } from '../services/progress/index.js';
import { createDirectory } from '../core/directory.js';
import { catalog, contracts } from '../catalog.js';
import { apply, emptyGraph, locate, content, encode, decode } from '../services/progress/model.js';
import { restoreProgress } from '../services/progress/restore.js';
import { mountWorkspace } from '../ui/progress.js';
import * as status from '../apps/status/model.js';
import * as copies from '../apps/copies/model.js';

const S = 'amin.status', C = 'amin.copies', key = 'chat';
const models = new Map([[S, { ...status, schema: 1 }], [C, { ...copies, schema: 1 }]]);
const A = ['0'.repeat(64)], B = ['1'.repeat(64)], tail = [...A, '2'.repeat(64)];
function change(g, tokens, type, fields, owner = S) {
    return apply(g, tokens, owner, models, { type, head: locate(g, tokens).head, ...fields });
}
const money = value => ({ groups: [{ id: 'money', title: '钱', fields: [
    { id: 'coin', name: '金币', value: String(value), type: 'number' },
] }] });
const text = '公开资料'.repeat(100);
function fixture() {
    let g = change(emptyGraph(key), A, 'edit', { value: money(100) });
    g = change(g, A, 'edit', { value: { items: [{ id: 'world', kind: 'world', title: '村庄',
        text, origin: { id: 'book', source: '地图' }, baseline: { title: '村庄', text } }] } }, C);
    g = change(g, A, 'pin', { title: '起点' });
    g = change(g, tail, 'edit', { value: money(80) });
    g = change(g, B, 'edit', { value: money(777) });
    g = change(g, B, 'pin', { title: '绝不随档导出' });
    return g;
}
const point = g => exportPoint(g, g.pins[0].id, key, models);
const unpack = file => decode(key, file.progress.index, file.progress.raw, models);
const value = (g, path) => content(g, locate(g, path).head, S, status);

test('历史的消息深度和来源可分开筛选，日期使用本地日历，容量只取索引汇总', () => {
    const g = fixture();
    const h = historyDetails(g, id => id, encode(g, key, models).meta);
    const rows = g.changes.map((c, version) => ({ version, when: new Date(2027, 0, version + 1).valueOf(), here: c.node === 1 }));
    const match = f => filterHistory(rows, h, f).map(row => row.version);
    assert.deepEqual(match({ depth: '1' }), [0,1,3]);
    assert.deepEqual(match({ source: 'here', owner: C }), [1]);
    assert.deepEqual(match({ source: '3' }), [3]);
    assert.deepEqual(match({ owner: C, version: '1' }), []);
    assert.deepEqual(match({ date: '2027-01-03' }), [2]);
    assert.ok(h.usage.find(item => item.name === C).bytes > 500);
    assert.ok(!JSON.stringify(h).includes(text));
});

test('当前路径标注实际酒馆楼层和候选，系统楼不计入路径，其他候选不套用当前编号', () => {
    const g = fixture(), chat = [{ is_system: true }, { swipe_id: 1, swipes: ['隐私甲','隐私乙'] }, {}, {}];
    const h = historyDetails(g, id => id, null, tail, chat);
    assert.match(h.versions[0].origin, /第 2 楼 · 候选 2\/2/);
    assert.match(h.versions[2].origin, /第 3 楼/);
    assert.equal(h.versions[3].floor, undefined);
    assert.equal(JSON.stringify(h).includes('隐私'), false);
    const rows = g.changes.map((entry,version) => ({version}));
    assert.deepEqual(filterHistory(rows, h, { floor: '2' }), [{ version: 0 }, { version: 1 }]);
    const prefix = historyDetails(g, id => id, null, A, chat);
    assert.equal(prefix.versions[2].floor, undefined);
});

test('单份导出只含选定的已保存内容，保留长文本，不携带其他候选及存档', () => {
    const g = fixture(), file = point(g), backup = unpack(file);
    assert.equal(backup.pins.length, 1);
    assert.equal(backup.changes.length, 1);
    assert.equal(backup.values.length, 2);
    assert.ok(!JSON.stringify(file).includes('绝不随档导出'));
    assert.deepEqual(value(backup, []), money(100));
    assert.equal(content(backup, 0, C, copies).items[0].text, text);
    assert.throws(() => exportPoint(g,g.pins[0].id,'other',models));
    assert.throws(() => collectPoint(g, backup, file.progress.index.digest, models), { code: 'PROGRESS_TITLE' });
});

test('同聊文件确认后仅收纳，空库和已有进度都不改当前候选。选读之后仍可撤销', async () => {
    const file = point(fixture());
    for (const tokens of [A, B, []]) for (const empty of [false, true]) {
        let graph = emptyGraph(key);
        if (!empty) graph = change(graph, tokens, 'edit', { value: money(40) });
        const before = value(graph, tokens);
        let stored = empty ? {} : encode(graph, key, models);
        let commits = 0, allow = false;
        const opts = {
            file: new Blob([JSON.stringify(file)]), scope: { key, label: '同聊' },
            ticket: { tokens, label: '当前', key: 'token', assertActive() {} },
            models, current: () => stored.meta, name: id => id, guard() {}, drafts: new Map(),
            storage: { rawProgress: () => stored.raw, load: () => ({ progress: stored.meta }) },
            confirm({ title }) { assert.match(title, /收纳/); return allow; },
            loadModels() {}, write(snap, next, guard) {
                guard(); commits++; stored = encode(next, key, models); Object.assign(snap, stored);
            },
        };
        assert.equal(await restoreProgress(opts), '');
        assert.equal(commits, 0);
        allow = true;
        assert.match(await restoreProgress(opts), /已收纳/);
        assert.equal(commits, 1);
        graph = decode(key, stored.meta, stored.raw, models);
        assert.deepEqual(value(graph, tokens), before);
        assert.equal(graph.pins.length, 1);
        const loaded = change(graph, tokens, 'load', { pin: graph.pins[0].id });
        assert.deepEqual(value(loaded, tokens), money(100));
        assert.deepEqual(value(change(loaded, tokens, 'undo'), tokens), before);
        await assert.rejects(restoreProgress(opts), { code: 'PROGRESS_TITLE' });
        assert.equal(commits, 1);
    }
});

test('收纳空白不覆盖原内容，拒绝越界导入、伪装成单份的整库和参与者不足', () => {
    const source = change(emptyGraph(key), [], 'pin', { title: '初始' });
    const file = point(source), blank = unpack(file), digest = file.progress.index.digest;
    const target = change(emptyGraph(key), [], 'edit', { value: money(44) });
    const result = collectPoint(target, blank, digest, models);
    assert.deepEqual(value(result, []), money(44));
    assert.deepEqual(value(change(result, [], 'load', { pin: result.pins[0].id }), []), status.empty());
    assert.throws(() => collectPoint(emptyGraph('other'), blank, digest, models));
    assert.throws(() => collectPoint(target, fixture(), digest, models));
    assert.throws(() => collectPoint(fixture(), blank, digest, models), { code: 'INCOMPLETE' });
});

class Element {
    constructor() {
        this.ownerDocument = { createElement: () => new Element() };
        this.dataset = {}; this.classList = { toggle() {} }; this.children = [];
    }
    append(child) { this.children.push(child); }
    replaceChildren() { this.children = []; }
    remove() {}
    setAttribute() {}
}

function identity(chat, kind = 'character', id = '角色.png', user = '本地用户') {
    return JSON.stringify([['user', user], kind, id, chat, 'integrity-' + chat]);
}
function workspace(key) {
    const life = new AbortController();
    const ctx = { chat: [{ is_system: true }, { mes: '问候' }] };
    const scope = { key, label: '当前聊天', assertActive() {}, context: () => ctx };
    const memory = { calls: 0, allow: async () => true };
    const service = createProgress({
        scope, directory: createDirectory(catalog, contracts), signal: life.signal, drafts: new Map(),
        current: () => memory.meta, confirm: prompt => memory.allow(prompt),
        storage: { rawProgress: () => memory.raw, load: () => ({ progress: memory.meta }) },
        async commit(change, verify, after) {
            verify();
            memory.beforeCommit?.();
            verify();
            assert.equal(change.previous, memory.raw);
            memory.calls++;
            memory.raw = change.raw;
            memory.meta = change.meta;
            after();
        },
    });
    const open = () => service.open(S, { signal: life.signal, scratch: {}, assertActive() {} });
    return { scope, ctx, memory, open, restore: data => service.restore(new Blob([JSON.stringify(data)])) };
}
async function sourceFile(scope) {
    const source = workspace(scope), view = await source.open();
    await view.run({ type: 'edit', value: money(96), head: -1 });
    await view.run({ type: 'pin', title: '旅行开始', head: 0 });
    const state = view.read();
    assert.equal(state.history.versions[0].floor, 2);
    const file = view.exportPoint(state.pins[0].id);
    return { source, file, complete: view.exportAll(), branch: branchFile(file) };
}
test('真实进度服务装配，普通文件仅本聊，分支副本在同角色或同群另一聊天只收纳不覆盖', async () => {
    for (const [kind, owner] of [['character','小明.png'], ['group','123']]) {
        const from = identity('原聊天',kind,owner), to = identity('另一聊天',kind,owner);
        const { source, file, complete, branch } = await sourceFile(from);
        const original = source.memory.raw;
        const dest = workspace(to), view = await dest.open();
        await view.run({ type: 'edit', value: money(55), head: -1 });
        const before = dest.memory.raw;
        for (const data of [file, complete]) await assert.rejects(dest.restore(data));
        assert.equal(dest.memory.raw, before);
        await assert.rejects(source.restore(branch), { code: 'BRANCH_SCOPE' });
        dest.memory.allow = prompt => {
            assert.match(prompt.description,/原聊天 → 另一聊天/);
            assert.match(prompt.preview,/96/);
            return true;
        };
        assert.match(await dest.restore(branch), /收纳/);
        assert.equal(source.memory.raw, original);
        const current = await dest.open();
        assert.deepEqual(current.read().saved, money(55));
        assert.equal(current.read().pins.length, 1);
        assert.ok(!dest.memory.raw.includes('原聊天'));
        dest.memory.allow = () => true;
        await current.run({ type: 'load', head: current.read().head, pin: current.read().pins[0].id });
        assert.deepEqual(current.read().saved, money(96));
        await current.run({ type: 'undo', head: current.read().head });
        assert.deepEqual(current.read().saved, money(55));
    }
});

test('分支归属及预览后复核，跨账号、同名聊天、换目标、换候选、伪造来源或取消都不写', async () => {
    const { branch } = await sourceFile(identity('A'));
    for (const to of [identity('B','group'), identity('B','character','别人.png'),
        identity('B','character','角色.png','陌生人'), identity('A').replace('integrity-A','different'), 'bad-key']) {
        const dest = workspace(to);
        await assert.rejects(dest.restore(branch), { code: 'BRANCH_SCOPE' });
        assert.equal(dest.memory.calls, 0);
    }
    for (const reason of ['cancel', 'replaced', 'switch', 'during', 'forged', 'not-point']) {
        const dest = workspace(identity('B'));
        const file = structuredClone(branch);
        if (reason === 'forged') file.source = identity('C');
        if (reason === 'not-point') file.progress.point = false;
        dest.memory.allow = () => {
            if (reason === 'switch') dest.scope.key = identity('C');
            if (reason === 'replaced') dest.ctx.chat.at(-1).mes = '换候选';
            return reason !== 'cancel';
        };
        if (reason === 'during') dest.memory.beforeCommit = () => { dest.scope.key = identity('D'); };
        if (reason === 'cancel') assert.equal(await dest.restore(file), '');
        else await assert.rejects(dest.restore(file));
        assert.equal(dest.memory.calls, 0);
    }
});
test('编辑器异步提交只接收当前工作台的最新草稿，过期、忙碌、失败和取消均返回 false', async () => {
    const life = new AbortController(), editors = [], sent = [], args = { preferences: {}, references: {}, batch: {}, floor: {} };
    let saved = { n: 0 }, gate = Promise.withResolvers();
    const view = {
        read: () => ({ head: 0, own: true, saved, pins: [], versions: [], names: [] }), check() {}, keep() {},
        async run(job) { sent.push(job); if (!await gate.promise) return false; saved = job.value; return true; },
    };
    const close = mountWorkspace(new Element(), { view, ...args, mountEditor(node, options) { editors.push(options); },
        signal: life.signal, name: '示例' });
    const old = editors[0];
    for (const [k,v] of Object.entries(args)) assert.equal(old[k], v);
    old.saved.n = 999;
    assert.equal(saved.n, 0);
    old.change({ n: 1 });
    const pending = old.save();
    assert.equal(await old.save(), false);
    gate.resolve(false);
    assert.equal(await pending, false);
    gate = Promise.withResolvers();
    const fail = old.save();
    gate.reject(Error('模拟失败'));
    assert.equal(await fail, false);
    gate = Promise.withResolvers();
    old.change({ n: 2 });
    gate.resolve(true);
    assert.equal(await old.save(), true);
    old.change({ n: 99 });
    assert.equal(await old.save(), false);
    assert.equal(editors[1].saved.n, 2);
    editors[1].change({ n: 3 });
    assert.equal(await editors[1].save(), true);
    assert.deepEqual(sent.map(job => job.value.n), [1,1,2,3]);
    close();
    assert.equal(await editors[2].save(), false);
});
