import test from 'node:test';
import assert from 'node:assert/strict';
import { people } from '../services/progress/people.js';
import { apply, content, decode, emptyGraph, encode } from '../services/progress/model.js';
import * as cards from '../apps/characters/model.js';
import * as inventory from '../apps/inventory/model.js';
import * as relationships from '../apps/relationships/model.js';
import * as scene from '../apps/scene/model.js';
import * as journal from '../apps/journal/model.js';
import { mountEditor } from '../apps/characters/index.js';
import { mountEditor as inventoryEditor } from '../apps/inventory/index.js';
import { mountEditor as relationshipEditor } from '../apps/relationships/index.js';
import { groups, withSources } from '../apps/characters/overview.js';
import { deferred, fixture } from './characters-dom.mjs';
import { openSession } from '../core/session.js';
import { createDirectory } from '../core/directory.js';
import { checkCommit, emptyRecord } from '../core/storage.js';
import { catalog, contracts } from '../catalog.js';
import { selection } from '../host/selection.js';

const C = 'amin.characters', I = 'amin.inventory', R = 'amin.relationships', J = 'amin.journal', S = 'amin.scene';
const models = new Map([[C, cards], [I, inventory], [R, relationships], [J, journal], [S, scene]]);
function data() {
    const coat = (id, appearance) => ({ id, type: 'add', data: {
        name: '外套', owner: '同名', appearance, mode: 'reusable', quantity: 1, action: '不应传递的动作', charges: 0,
        slot: '肩部', layer: '外层', condition: '潮湿', damage: '磨损',
    } });
    const bag = [coat('i1', '深蓝'), coat('i2', '浅蓝'), { type: 'wear', id: 'i1' },
        { type: 'account', id: 'cash', amount: '2.30', data: { owner: '同名', name: '零钱', unit: '元' } },
    ].reduce(inventory.transact, inventory.empty());
    const network = { ...relationships.empty(), nodes: [{ id: 'a', name: '同名' }, { id: 'b', name: '同名' }],
        edges: [relationships.edge('ab', 'a', 'b', '合作', '甲看乙'), relationships.edge('ba', 'b', 'a', '合作', '乙看甲')] };
    network.edges[0].evidence = { field: 'attitude', reason: '内部原因', quote: '内部证据' };
    const memory = (id, title, tool) => ({ ...journal.record(id, 'memory', title), person: '同名', body: title, tool });
    const notes = { ...journal.empty(), records: [memory('m', '记得初遇', true), memory('secret', '未共享记忆', false),
        { ...memory('old', '已忘记忆', true), knowledge: 'forgotten' }] };
    const stage = { ...scene.empty(), clock: 120, current: 'p',
        places: [{ ...scene.place('p', '站台'), share: true, people: '同名' }, scene.place('h', '未共享地点')],
        plans: [{ id: 'on', person: '同名', place: 'p', start: 30, end: 150, days: [], enabled: true },
            { id: 'off', person: '已关闭计划', place: 'p', start: 40, end: 150, days: [], enabled: false },
            { id: 'hidden', person: '隐藏场景计划', place: 'h', start: 40, end: 150, days: [], enabled: true }] };
    const profiles = { people: [cards.person('one', '同名'), cards.person('two', '同名')] };
    const values = new Map([[C, profiles], [I, bag], [R, network], [J, notes], [S, stage]]);
    for (const [id, value] of values) assert.ok(models.get(id).validate(value));
    return values;
}

function harness() {
    const values = data(), requests = [], opened = [], watchers = new Set();
    const runtime = {
        values, requests, opened, watchers, allowed: [I, R, J, S, 'other.app'], revision: 0,
        answer: q => q.choices ? q.choices.map((_, i) => i) : true,
        revoke() { runtime.revision++; for (const fn of [...watchers]) fn(); },
        async people(opts) {
            const version = runtime.revision;
            return people(opts, {
                owners: runtime.allowed,
                async inspect(ids) {
                    assert.ok(!ids.includes('other.app'));
                    return {
                        label: '合成聊天 · 候选甲',
                        entries: new Map(ids.map(id => [id, { model: models.get(id), value: values.get(id) }])),
                        readOnly: runtime.readOnly,
                        check() { if (version !== runtime.revision) throw Error('已失效'); },
                        async verify() { if (runtime.changedElsewhere) throw Error('另一个窗口已撤权'); },
                    };
                },
                async confirm(question) { requests.push(question); return runtime.answer(question); },
                openApp(owner, ref) { opened.push({ owner, ref }); },
                subscribe(fn) { watchers.add(fn); return () => watchers.delete(fn); },
            });
        },
    };
    return runtime;
}
const request = (h, select = false, personId = 'one') => h.people({ personId, select, signal: new AbortController().signal });
async function link(h) {
    const chosen = await request(h, true);
    const p = h.values.get(C).people[0];
    p.sources = withSources(p, chosen.items);
    chosen.close();
    return p;
}
const mount = (h, options = {}) => fixture('characters', mountEditor, structuredClone(h.values.get(C)), { references: h, ...options });

test('核对逐项授权，只有地址进入进度，当前候选读取并跳转精确来源，不能扩大范围', async () => {
    const h = harness();
    h.answer = q => q.choices ? [0, 3, 5] : true;
    const p = await link(h);
    const choices = h.requests[0].choices;
    assert.doesNotMatch(JSON.stringify(choices), /已忘记忆|未共享记忆|未共享地点|已关闭计划|隐藏场景计划|内部证据|内部原因|不应传递的动作/u);
    assert.deepEqual(p.sources.map(s => s.ref), ['i1', 'ab', 'm']);
    assert.ok(p.sources.every(s => Object.keys(s).sort().join() === 'link,owner,ref'));
    assert.equal(cards.validate(h.values.get(C)), true);
    const stored = h.values.get(C);
    const codecs = new Map([[C, { ...cards, schema: 1 }]]);
    const graph = apply(emptyGraph('chat'), [], C, codecs, { type: 'edit', head: -1, value: stored });
    const { raw, meta } = encode(graph, 'chat', codecs);
    assert.doesNotMatch(raw, /肩部|外套|刚认识|深蓝|甲看乙|记得初遇/u);
    assert.deepEqual(content(decode('chat', meta, raw, codecs), 0, C, cards), stored);
    assert.doesNotMatch(JSON.stringify(cards.references(stored)), /i1|深蓝|甲看乙|记得初遇/u);
    const read = await request(h);
    assert.deepEqual(read.items.map(row => row.ref), ['i1', 'ab', 'm']);
    assert.doesNotMatch(JSON.stringify(read.items), /浅蓝|乙看甲|subject/u);
    await read.open(R, 'ab');
    assert.deepEqual(h.opened, [{ owner: R, ref: 'ab' }]);
    read.items.push({ owner: I, ref: 'i2' });
    await assert.rejects(read.open(I, 'i2'), /不可用/u);
    read.close();
    await assert.rejects(read.verify(), /停止|切换|取消/u);
    await assert.rejects(request(h, false, 'two'), /先关联/u);
    await assert.rejects(request(h, true, 'missing'), /先从桌面/u);
    assert.equal(h.watchers.size, 0);
});

test('换装实时分组、转交自动消失、换人重选，改名不串同名主体，计划不替代实际场景', async () => {
    const h = harness(), p = await link(h);
    const old = structuredClone(p.sources);
    const read = async () => { const result = await request(h); result.close(); return result.items; };
    const first = await read();
    assert.deepEqual(groups(first).map(section => section.kind), ['worn', 'item', 'account', 'relationship', 'memory', 'scene', 'plan']);
    assert.match(first.find(row => row.kind === 'worn').text, /潮湿.*磨损.*深蓝/u);
    assert.match(first.find(row => row.kind === 'account').text, /2\.30/u);
    h.values.set(I, inventory.transact(h.values.get(I), { type: 'wear', id: 'i2' }));
    p.name = '已更名';
    h.values.get(R).nodes[0].name = '改名且仍为原节点';
    h.values.get(R).edges[0].attitude = '新的态度';
    h.values.get(J).records[0].body = '新的回忆';
    h.values.get(S).current = 'h';
    const changed = await read();
    assert.deepEqual(changed.filter(row => row.kind === 'worn').map(row => row.ref), ['i2']);
    assert.equal(changed.find(row => row.ref === 'ab').text, '新的态度');
    assert.match(changed.find(row => row.ref === 'm').text, /新的回忆/u);
    assert.equal(changed.some(row => row.kind === 'scene'), false);
    assert.equal(changed.some(row => row.kind === 'plan'), true);
    h.values.set(I, inventory.transact(h.values.get(I), { type: 'give', id: 'i2', count: '1', to: '另一个人' }));
    h.values.get(J).records[0].tool = false;
    h.values.get(S).plans[0].person = '其他计划人';
    h.allowed = [I, J, S];
    const restricted = await read();
    assert.deepEqual(restricted.map(row => row.ref), ['i1', 'cash']);
    assert.deepEqual(p.sources, old);
    const selected = await request(h, true);
    assert.deepEqual(selected.items.map(s => s.ref), ['i2', 'plan:on']);
    assert.notEqual(selected.items[0].link, old.find(s => s.ref === 'i2').link);
    selected.close();
});

test('拒绝隐式扩权、重复选择、错误类型和伪造地址，选择取消不产生数据', async () => {
    const h = harness();
    h.answer = () => false;
    assert.equal(await request(h, true), null);
    assert.equal(h.watchers.size, 0);
    for (const input of [[0, 0], [-1], [100], [], true, ['1']]) {
        h.answer = () => input;
        await assert.rejects(request(h, true), /勾选/u);
    }
    h.answer = () => [0];
    const p = await link(h);
    const [s] = p.sources;
    for (const sources of [[s, s], [{ ...s, title: '不应保存' }], [{ ...s, owner: 'other.app' }], [{ ...s, link: 'bad' }]]) {
        assert.throws(() => cards.validate({ people: [{ ...p, sources }] }));
    }
    h.answer = () => true;
    h.values.get(C).people[1].sources = structuredClone(p.sources);
    const other = await request(h, false, 'two');
    assert.deepEqual(other.items, []);
    other.close();
    h.readOnly = true;
    await assert.rejects(request(h), /当前进度/u);
    assert.equal(h.watchers.size, 0);
});

test('编辑器保存前不读取，手写穿戴独立，关联只进本次界面，停用后立即清除正文和旧跳转', async () => {
    const h = harness();
    h.values.get(C).people[0].wear = '手写衬衫';
    const ui = mount(h);
    assert.equal(h.requests.length, 0);
    await ui.click('link-source');
    assert.equal(ui.changes.length, 1);
    assert.equal(ui.find('refresh-sources'), undefined);
    assert.doesNotMatch(JSON.stringify(ui.value), /深蓝|肩部|甲看乙/u);
    h.values.set(C, structuredClone(ui.value));
    const saved = mount(h);
    await saved.click('refresh-worn');
    assert.match(saved.get('worn-0').textContent, /深蓝/u);
    assert.match(saved.get('group-plan').textContent, /日程只表示计划/u);
    assert.equal(saved.get('wear').value, '手写衬衫');
    assert.equal(saved.changes.length, 0);
    saved.fill('wear', '手写丝巾');
    assert.match(saved.get('worn-0').textContent, /深蓝/u);
    assert.doesNotMatch(JSON.stringify(saved.changes), /深蓝|肩部|甲看乙/u);
    await saved.click('open-relationship-1');
    assert.deepEqual(h.opened, [{ owner: R, ref: 'ba' }]);
    const stale = saved.get('open-worn-0');
    h.revoke();
    assert.doesNotMatch(saved.root.textContent, /深蓝|肩部|甲看乙|记得初遇/u);
    assert.equal(h.watchers.size, 0);
    await stale.onclick();
    assert.equal(h.opened.length, 1);
    await saved.click('refresh-sources');
    saved.fill('select', 'two');
    assert.doesNotMatch(saved.root.textContent, /深蓝|肩部|甲看乙/u);
    assert.equal(h.watchers.size, 0);
    saved.fill('select', 'one');
    await saved.click('unlink-source-0');
    assert.equal(saved.value.people[0].sources.length, ui.value.people[0].sources.length - 1);
    assert.equal(h.values.get(I).items[0].quantity, 1);
});

test('切聊、只读、过期、跨窗口和拒绝均无旧结果，手写不依赖来源', async () => {
    const h = harness();
    await link(h);
    const old = mount(h, { readOnly: true });
    assert.equal(old.find('refresh-sources'), undefined);
    assert.equal(old.find('unlink-source-0'), undefined);
    const offline = mount(h, { references: undefined });
    offline.fill('status', '手写');
    assert.equal(offline.value.people[0].status, '手写');
    const waiting = deferred();
    h.answer = () => waiting.promise;
    const ui = mount(h);
    const reading = ui.click('refresh-sources');
    await Promise.resolve();
    ui.controller.abort();
    waiting.resolve(true);
    await reading;
    assert.equal(ui.root.children.length, 0);
    h.answer = () => true;
    const active = mount(h);
    await active.click('refresh-sources');
    const opening = active.get('open-worn-0');
    h.changedElsewhere = true;
    await opening.onclick();
    assert.equal(h.opened.length, 0);
    assert.equal(active.get('source-results').textContent, '');
    h.changedElsewhere = false;
    await active.click('refresh-sources');
    h.answer = () => false;
    await active.click('refresh-sources');
    assert.equal(active.get('source-results').textContent, '');
    assert.equal(h.watchers.size, 0);
});

test('授权对话框待确认时停用来源会中止选择，不接受迟到确认', async () => {
    const h = harness(), shown = deferred(), wait = deferred();
    h.answer = question => { shown.resolve(question); return wait.promise; };
    const pending = request(h, true);
    const question = await shown.promise;
    h.revoke();
    assert.equal(question.signal.aborted, true);
    wait.resolve([0]);
    await assert.rejects(pending, /取消|切换/u);
    assert.equal(h.watchers.size, 0);
    assert.equal(h.values.get(C).people[0].sources, undefined);
});

test('人物、关系和背包原记录按标识定位，不使用显示名称', () => {
    const h = harness();
    const person = mount(h, { focusId: 'two' });
    assert.equal(person.get('select').value, 'two');
    const rel = fixture('relationships', relationshipEditor, h.values.get(R), { focusId: 'ba' });
    assert.equal(rel.get('edit-attitude').value, '乙看甲');
    for (const [id, panel] of [['i2', 'item-1'], ['cash', 'account-0']]) {
        const bag = fixture('inventory', inventoryEditor, h.values.get(I), { focusId: id });
        assert.ok(bag.get(panel).contains(bag.get('focus')));
    }
});

test('真实会话与编辑器仅显示已安装来源，停用时清理旧授权并保留档案', async () => {
    const h = harness();
    await link(h);
    const life = new AbortController(), key = 'synthetic-A', ctx = { chat: [{ mes: '抵达站台' }] };
    const scope = { key, label: '合成聊天', assertActive() { life.signal.throwIfAborted(); }, context: () => ctx };
    const { tokens } = selection(scope);
    const codecs = new Map([...models].map(([id, model]) => [id, { ...model, schema: 1 }]));
    let graph = emptyGraph(key);
    for (const [i, id] of [C, I, R].entries()) {
        graph = apply(graph, tokens, id, codecs, { type: 'edit', head: i - 1, value: h.values.get(id) });
    }
    let { raw, meta } = encode(graph, key, codecs);
    let state = { ...emptyRecord(key), revision: 1, token: 'initial', progress: meta };
    for (const id of [I, C]) state.apps[id] = { instance: 'test-' + id, enabled: true };
    const storage = {
        async load() { return structuredClone(state); },
        async raw() { return structuredClone(state); },
        async rawProgress() { return raw; },
        async commit(old, next, check, signal, attachment) {
            checkCommit(old, next, state);
            check();
            if (attachment) {
                assert.equal(raw, attachment.previous);
                raw = attachment.raw;
            }
            state = structuredClone(next);
        },
    };
    const opened = [];
    const bag = fixture('inventory', () => () => {}, {});
    const session = await openSession({ scope, directory: createDirectory(catalog, contracts), contracts,
        storage, signal: life.signal, drafts: new Map(), confirm: async q => q.choices ? [1] : true,
        async openApp(owner, options) {
            opened.push({ owner, ref: options.focusId });
            const close = await session.mount(owner, bag.root, options);
            assert.ok(bag.get('item-1').contains(bag.get('focus')));
            close();
        },
        report() {}, changed() {}, committed() {} });
    const ui = fixture('characters', () => () => {}, {});
    const dispose = await session.mount(C, ui.root, { focusId: 'two' });
    assert.equal(ui.get('select').value, 'two');
    await ui.click('link-source');
    assert.equal(ui.find('refresh-sources'), undefined);
    const save = ui.root.querySelector('[data-testid="progress-save"]');
    assert.equal(save.disabled, false);
    save.onclick();
    for (let i = 0; i < 30 && !ui.find('refresh-sources'); ++i) await new Promise(resolve => setImmediate(resolve));
    assert.ok(ui.find('refresh-sources'), ui.root.textContent);
    assert.equal(ui.get('select').value, 'two');
    await ui.click('refresh-sources');
    assert.match(ui.get('source-results').textContent, /浅蓝/u);
    assert.doesNotMatch(ui.get('source-results').textContent, /深蓝|甲看乙|乙看甲/u);
    await ui.click('open-item-0');
    assert.deepEqual(opened, [{ owner: I, ref: 'i2' }]);
    assert.equal(bag.root.children.length, 0);
    await session.manage(I, 'disable');
    assert.doesNotMatch(ui.root.textContent, /深蓝|浅蓝|潮湿/u);
    assert.equal(ui.get('name').value, '同名');
    dispose();
    life.abort();
});
