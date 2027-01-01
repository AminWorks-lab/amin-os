import test from 'node:test';
import assert from 'node:assert/strict';
import * as rel from '../apps/relationships/model.js';
import { mountEditor } from '../apps/relationships/index.js';
import { layout, route } from '../apps/relationships/graph.js';
import { deferred, fixture, prefs } from './characters-dom.mjs';

const sample = () => ({ ...rel.empty(), nodes: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }],
    edges: [rel.edge('ab', 'a', 'b', '信任', '放心'), rel.edge('ba', 'b', 'a', '信任', '存疑')] });
const mount = (value = sample(), options) => fixture('relationships', mountEditor, value, options);

test('同一方向维度唯一，宽度、大小写、空格不能伪造两条，反向或其他维度不受限', () => {
    for (const [first, duplicate] of [['信任', '信任'], ['信任', ' 信 任 '], ['Trust', 'ＴＲＵＳＴ'], ['友好', '友　好']]) {
        const v = sample();
        v.edges[0].type = first;
        v.edges[1].type = duplicate;
        v.edges.push(rel.edge('other', 'a', 'b', '协作'));
        assert.equal(rel.validate(v), true);
        v.edges.push(rel.edge('repeat', 'a', 'b', duplicate));
        assert.throws(() => rel.validate(v), /相同的关系维度/u);
    }
});

test('维度拒绝零宽、换行、方向控制、隐藏选择器、伪标签和宏，联合初始化同样校验', () => {
    const sampleData = rel.generationSpec().example;
    for (const type of ['信\u200b任', '信\u200c任', '信\u200d任', '信\u2060任', '\ufeff信任', '\u034f', '信\ufe0f任',
        '\u202e信任', '信\n任', '信\u2028任', '信\t任', '<script>', '＜标签＞', '{{user}}', '｛｛宏｝｝']) {
        const v = sample();
        v.edges[0].type = type;
        assert.throws(() => rel.validate(v), /关系维度/u);
        assert.throws(() => rel.applyGeneration(rel.empty(), { ...sampleData, type }, { id: 'g' }));
    }
});

test('界面不能添加重复、伪装或重复反向关系，重命名冲突恢复完整原维度', async () => {
    const v = sample();
    v.edges.push(rel.edge('other', 'a', 'b', '合作'));
    const ui = mount(v);
    await ui.click('reverse');
    assert.match(ui.last(), /相同/u);
    ui.fill('from-id', 'a');
    ui.fill('to-id', 'b');
    for (const type of ['信任', '信\u200b任', '\ufeff信任']) {
        ui.fill('type', type);
        await ui.click('add');
        assert.equal(v.edges.length, 3);
    }
    ui.fill('select', 'other');
    ui.fill('edit-type', '信', false);
    ui.fill('edit-type', '信任');
    assert.equal(v.edges[2].type, '合作');
    assert.equal(ui.get('edit-type').value, '合作');
    assert.match(ui.last(), /恢复/u);
    assert.equal(rel.validate(v), true);
});

test('方向与自定义维度彼此独立，禁止按姓名合并或通过建议改写端点', () => {
    const v = sample();
    v.nodes[0].name = '乙';
    v.edges.push(rel.edge('also', 'a', 'b', '合作'));
    assert.equal(rel.validate(v), true);
    assert.equal(rel.references(v).length, 3);
    assert.equal(rel.targets(v, {}).some(t => t.kind === 'number'), false);
    const edit = { id: 'attitude:ab', before: '放心', after: '信赖' };
    const next = rel.applyTarget(v, edit);
    assert.equal(next.edges[0].attitude, '信赖');
    assert.equal(v.edges[0].attitude, '放心');
    assert.deepEqual(next.edges.slice(1), v.edges.slice(1));
    assert.throws(() => rel.applyTarget(next, edit), /原值/u);
    assert.throws(() => rel.applyTarget(v, { ...edit, id: 'from:ab' }));
    assert.throws(() => rel.applyTarget(v, { ...edit, id: 'strength:ab' }));
    assert.throws(() => rel.applyTarget(v, { ...edit, after: '放心' }));
    for (const patch of [{ id: 'a' }, { to: 'a' }, { from: 'unknown' }, { type: '' }, { strength: '1e2' }, { evidence: {} }]) {
        const bad = structuredClone(v);
        Object.assign(bad.edges[0], patch);
        assert.throws(() => rel.validate(bad));
    }
});

test('锁定、改写者、正文提醒和单向初始化各自校验', () => {
    const v = sample();
    const p = { rules: [{ id: 'ba', locked: true, writer: '', remind: false },
        { id: 'ab', locked: false, writer: '指定', remind: true }] };
    assert.deepEqual(rel.reminders(v, null), []);
    assert.deepEqual(rel.reminders(v, p), [{ id: 'ab', title: '甲 → 乙 · 信任', text: '放心' }]);
    assert.deepEqual(rel.targets(v, p).map(t => t.id), ['attitude:ab', 'notes:ab']);
    const edit = { id: 'attitude:ab', before: '放心', after: '感谢' };
    assert.throws(() => rel.applyTarget(v, edit, p), /改写者/u);
    assert.equal(rel.applyTarget(v, { ...edit, by: '指定' }, p).edges[0].attitude, '感谢');
    assert.throws(() => rel.applyTarget(v, { ...edit, id: 'attitude:ba' }, p), /锁定/u);
    assert.throws(() => rel.targets(v, { rules: [p.rules[0], p.rules[0]] }));
    const data = rel.generationSpec(v).example;
    const next = rel.applyGeneration(v, data, { id: 'fresh' });
    assert.equal(next.edges.length, 3);
    assert.equal(next.nodes.length, 4);
    assert.equal(v.edges.length, 2);
    assert.throws(() => rel.applyGeneration(next, data, { id: 'again' }), /同名/u);
    for (const patch of [{ id: 'x' }, { from: data.to }, { attitude: 9 }, { strength: '1' }, { remind: true }]) {
        assert.throws(() => rel.applyGeneration(v, { ...data, ...patch }, { id: 'fresh' }));
    }
    assert.throws(() => rel.applyGeneration(v, data, { id: 'fresh', mode: 'fill' }));
});

test('精确小数上下穿越、一次与每次规则、停用、刷新与只读历史不多触发', () => {
    const start = sample();
    start.edges[0].strength = '0';
    function rule(id, direction, limit, repeat = true, enabled = true) {
        return { id, edge: 'ab', direction, limit, repeat, enabled, message: '提醒' + id };
    }
    start.rules = [rule('up', 'up', '.5'), rule('once', 'up', '.50', false),
        rule('down', 'down', '0'), rule('disabled', 'up', '0.5', true, false),
        rule('precise', 'up', '9007199254740992.0000000000002')];
    let v = start;
    const set = after => { v = rel.applyTarget(v, { id: 'strength:ab', before: v.edges[0].strength, after }); };
    set('0.50');
    set('.500');
    set('0.6');
    set('-0');
    set('-.01');
    set('9007199254740992.0000000000001');
    assert.deepEqual(v.alerts.map(a => a.rule), ['up', 'once', 'down', 'up']);
    set('9007199254740992.0000000000002');
    assert.equal(v.alerts.at(-1).rule, 'precise');
    assert.deepEqual(start.alerts, []);
    assert.throws(() => set(' '));
    const old = structuredClone(v);
    rel.recordCrossings(v, v.edges[0], v.edges[0].strength);
    rel.recordCrossings(v, v.edges[0], '');
    const ui = mount(v, { readOnly: true, preferences: prefs(), host: { generate() { assert.fail(); } } });
    ui.fill('select', 'ba');
    ui.get('node-0').onclick();
    for (const name of ['add', 'reverse', 'edit-strength', 'delete', 'add-rule', 'save-settings', 'suggest', 'read-0']) {
        assert.equal(ui.find(name), undefined);
    }
    assert.deepEqual(v, old);
    assert.deepEqual(ui.changes, []);
});

test('关系图网格与环形无重叠中心，反向箭头分离，聚焦和拖动不改进度', async () => {
    const nodes = Array.from({ length: 8 }, (_, i) => ({ id: String(i) }));
    const grid = layout(nodes, 'grid'), ring = layout(nodes, 'ring');
    assert.notDeepEqual(grid.positions, ring.positions);
    for (const { positions } of [grid, ring]) assert.equal(new Set([...positions.values()].map(p => JSON.stringify(p))).size, 8);
    const a = { x: 50, y: 60 }, b = { x: 200, y: 60 };
    assert.match(route(a, b, true).path, /Q125,22\.5/u);
    assert.match(route(b, a, true).path, /Q125,97\.5/u);
    assert.equal(route(a, a, true), null);
    const ui = mount();
    const graph = ui.get('graph');
    assert.equal(graph.flatten().filter(n => n.tagName === 'polygon').length, 2);
    const first = ui.get('node-0'), original = first.attributes.transform;
    first.onpointerdown({ button: 0, clientX: 4, clientY: 4 });
    first.onpointermove({ clientX: 24, clientY: 14 });
    first.onpointerup();
    assert.notEqual(first.attributes.transform, original);
    first.onclick();
    assert.equal(ui.get('focus').value, '');
    first.onkeydown({ key: 'Enter', preventDefault() {} });
    assert.equal(ui.get('focus').value, 'a');
    ui.fill('layout', 'grid');
    await ui.click('in');
    await ui.click('out');
    await ui.click('reset');
    assert.equal(ui.get('node-0').attributes.transform, original);
    assert.equal(ui.changes.length, 0);
});

test('空白页手写双方与反向，删除只作用于选定关系，手写同名不复用标识', async () => {
    const ui = mount(rel.empty());
    await ui.click('add');
    assert.deepEqual(ui.value, rel.empty());
    ui.fill('from', '小齐');
    ui.fill('to', '小齐');
    ui.fill('type', '合作');
    ui.fill('attitude', '愿意共同创作');
    await ui.click('add');
    const first = structuredClone(ui.value.edges[0]);
    assert.notEqual(first.from, first.to);
    assert.equal(first.strength, '');
    await ui.click('reverse');
    assert.equal(ui.value.edges[1].from, first.to);
    assert.equal(ui.value.edges[1].attitude, '');
    ui.fill('edit-attitude', '另有安排');
    assert.deepEqual(ui.value.edges[0], first);
    ui.fill('from-id', first.from);
    ui.fill('to-id', first.from);
    ui.fill('type', '友谊');
    await ui.click('add');
    assert.match(ui.last(), /两个不同/u);
    ui.fill('to-id', first.to);
    await ui.click('add');
    assert.equal(ui.value.nodes.length, 2);
    assert.equal(ui.value.edges.length, 3);
    ui.fill('name-0', '小齐甲');
    assert.equal(ui.value.edges[0].from, first.from);
    assert.match(ui.get('select').textContent, /小齐甲/u);
    assert.match(ui.get('from-id').textContent, /小齐甲/u);
    await ui.click('delete');
    assert.equal(ui.value.edges.length, 2);
    assert.equal(ui.value.edges[1].attitude, '另有安排');
    assert.deepEqual(ui.changes.at(-1), ui.value);
});

test('实际手写只按完整输入触发，提醒可读、可停用，移除方向保留历史', async () => {
    const ui = mount();
    ui.fill('direction', 'down');
    ui.fill('limit', '5');
    ui.fill('message', '需要沟通');
    ui.fill('repeat', true);
    await ui.click('add-rule');
    ui.fill('edit-strength', '8');
    ui.fill('edit-strength', '1', false);
    ui.fill('edit-strength', '10');
    assert.deepEqual(ui.value.alerts, []);
    ui.fill('edit-strength', '5');
    assert.equal(ui.value.alerts.length, 1);
    await ui.click('read-0');
    assert.equal(ui.value.alerts[0].read, true);
    await ui.click('toggle-0');
    ui.fill('edit-strength', '6');
    ui.fill('edit-strength', '3');
    assert.equal(ui.value.alerts.length, 1);
    await ui.click('toggle-0');
    ui.fill('edit-strength', '7');
    ui.fill('edit-strength', '4');
    assert.equal(ui.value.alerts.length, 2);
    await ui.click('delete');
    assert.equal(ui.value.rules.length, 0);
    assert.equal(ui.value.alerts.length, 2);
    assert.equal(rel.validate(ui.value), true);
});

test('确认期间中止后不删除，已移除的旧控件不能修改草稿', async () => {
    const wait = deferred();
    const ui = mount(sample(), { confirm: () => wait.promise });
    const stale = ui.get('edit-attitude');
    ui.fill('select', 'ba');
    stale.value = '旧控件';
    stale.oninput();
    const pending = ui.click('delete');
    ui.controller.abort();
    wait.resolve(true);
    await pending;
    assert.deepEqual(ui.value, sample());
    assert.equal(ui.root.children.length, 0);
});
