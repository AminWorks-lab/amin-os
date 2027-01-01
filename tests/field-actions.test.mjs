import test from 'node:test';
import assert from 'node:assert/strict';
import { mount } from './scene-harness.mjs';
import { mountEditor as scene } from '../apps/scene/index.js';
import { empty as world, place } from '../apps/scene/model.js';
import { mountEditor as inventory } from '../apps/inventory/index.js';
import { empty as bag, transact } from '../apps/inventory/model.js';
import { mountEditor as effects } from '../apps/effects/index.js';
import { empty as records } from '../apps/effects/model.js';
import { defaults, definition } from '../apps/effects/library.js';
import { mountEditor as atlas } from '../apps/map/index.js';
import { harbor } from '../apps/map/sample.js';
import { adjacent } from '../apps/map/model.js';

function places() {
    return { ...world(), current: 'p1', places: [place('p1', '车站'), place('p2', '车站')] };
}

test('场景关联和解绑只改所选 ID，查看当前地点与转场分开', async () => {
    const value = places();
    let checks = 0;
    const app = mount('scene', scene, value, { references: {
        pickLocation: async () => ({ mapId: 'm', id: 'n', name: '城南站', verify() { checks++; } }),
    } });
    app.fill('place', 'p2');
    await app.click('bind-location');
    assert.equal(checks, 1);
    assert.equal(app.questions.length, 0);
    assert.deepEqual(value, { ...places(), places: [place('p1', '车站'), { ...place('p2', '车站'), mapId: 'm', nodeId: 'n' }] });
    await app.click('unbind-location');
    assert.deepEqual(value, places());
    await app.click('current');
    assert.equal(app.el('place').value, 'p1');
    app.fill('place', 'p2');
    await app.click('enter');
    assert.equal(value.current, 'p2');
    assert.equal(value.clock, null);
});

test('确认时地图失效、切聊天或改场景拒绝旧引用，未授权也可独立使用', async () => {
    for (const reason of ['stale', 'abort', 'edit']) {
        const app = mount('scene', scene, places(), {
            references: { pickLocation: async () => {
                if (reason === 'abort') app.controller.abort();
                if (reason === 'edit') app.fill('weather','晴');
                return { mapId:'m', id:'n', name:'城南站',
                    verify() { if (reason === 'stale') throw Error('地图已变更'); } };
            } },
        });
        await app.click('bind-location');
        assert.equal(app.value.places[0].nodeId, '');
    }
    assert.equal(mount('scene', scene, places()).el('bind-location'), undefined);
});

test('相邻地点可直接规划，不开放封路、未发现节点，不提交移动', async () => {
    let i = 0;
    const value = harbor(() => 'node' + ++i);
    const roads = adjacent(value.maps[0], value.current);
    const next = roads.find(r => r.allowed && r.point.found);
    const before = structuredClone(value);
    const app = mount('map', (root, options) => {
        const doc = root.ownerDocument, create = doc.createElement;
        doc.defaultView = { requestAnimationFrame: () => 1, cancelAnimationFrame() {} };
        doc.createElement = tag => Object.assign(create(tag), {
            clientWidth: 360, clientHeight: 300, getContext: () => ({ setTransform() {} }),
        });
        return atlas(root, options);
    }, value);
    for (const r of roads) assert.equal(!!app.el('plan-near-' + r.point.id), r.allowed && r.point.found);
    await app.click('plan-near-' + next.point.id);
    assert.equal(app.el('destination').value, next.point.id);
    assert.deepEqual(value, before);
    assert.equal(app.changes.length, 0);
});

test('背包筛选保留并只调整目标物件或剩余次数，写入流水，旧控件与只读楼层不能更改', async () => {
    const data = { owner:'旅客', name:'车票', mode:'consume', quantity:1, charges:0, slot:'', layer:'',
        action:'', appearance:'蓝色', condition:'', damage:'' };
    const one = transact(bag(), { type:'add', id:'a', data });
    const value = transact(one, { type:'add', id:'b', data:{...data, name:'月票', mode:'charges', charges:2} });
    const app = mount('inventory', inventory, value);
    app.fill('search', '月票');
    assert.ok(app.el('item-0').hidden);
    const old = app.el('item-1-minus');
    await old.onclick();
    await old.onclick();
    assert.equal(value.items[1].charges, 1);
    assert.equal(value.items[1].quantity, 1);
    assert.equal(app.el('search').value, '月票');
    app.fill('search', '蓝色');
    await app.click('item-0-minus');
    assert.equal(value.items[0].quantity, 0);
    assert.equal(app.el('item-0-minus').disabled, true);
    await app.click('item-0-plus');
    assert.equal(value.items[0].quantity, 1);
    assert.equal(value.journal.at(-1).source, 'a');
    assert.match(value.journal.at(-1).reason, /快捷校正/u);
    assert.equal(mount('inventory', inventory, value, {readOnly:true}).el('item-0-plus'), undefined);
});

function ability(options) {
    const skill = { ...definition('k'), name:'夜视', original:'看清物件', group:'dark', scope:'屋内' };
    const prefs = { ...defaults(), skills:[skill], groups:[{id:'dark',name:'夜间'}] };
    return mount('effects', effects, records(), {
        preferences: { read: () => ({value:prefs, version:1}) }, ...options,
    });
}

test('能力库保留筛选，选人独立于发动，检定重读后优先最新结果，已填指令保留', async () => {
    let epoch = 0;
    const names = ['甲', '乙'];
    const app = ability({
        references: { canPickNames: () => true, pickNames: async () => [names.shift()] },
        refreshForChecks: async () => { epoch++; return true; },
        batch: { open: async () => {
            const start = epoch;
            return {
                query: () => Array.from({length:epoch}, (_, i) => ({id: 'die' + i, text:'检定第' + i + '条'})),
                assertActive() { assert.equal(start, epoch); },
            };
        } },
    });
    await app.click('library');
    app.fill('group-filter','dark');
    app.fill('skill-search','看清');
    await app.click('records');
    await app.click('library');
    assert.equal(app.el('skill-search').value, '看清');
    assert.equal(app.el('group-filter').value, 'dark');
    await app.click('launch-0');
    await app.click('pick-user');
    await app.click('pick-target');
    app.fill('use-command','保留输入');
    await app.click('checks');
    await app.click('fill');
    await app.click('checks');
    assert.equal(app.el('fixed').value, 'die1');
    assert.equal(app.el('use-command').value, '保留输入\n检定第0条');
    await app.click('fill');
    assert.equal(app.changes.length, 0);
    await app.click('activate');
    assert.equal(app.value.effects[0]?.user, '甲', JSON.stringify(app.notices));
    assert.equal(app.value.effects[0].target, '乙');
    assert.deepEqual(app.value.checks.map(c => c.rollId), ['die0','die1']);
});

test('切换候选后拒绝重读，原关联值变化后不接受同编号的新内容', async () => {
    let permitted = true, text = '原结果', opens = 0;
    const app = ability({
        refreshForChecks: async () => permitted,
        batch: { open: async () => {
            opens++;
            return { query: () => [{id:'die',text}], assertActive() {} };
        } },
    });
    await app.click('library');
    await app.click('launch-0');
    await app.click('checks');
    await app.click('fill');
    permitted = false;
    await app.click('checks');
    assert.equal(opens, 1);
    assert.match(app.notices.at(-1).s, /无法刷新/u);
    permitted = true;
    text = '新结果';
    await app.click('checks');
    assert.match(app.notices.at(-1).s, /已变化/u);
    assert.equal(app.el('use-command').value, '原结果');
    assert.ok(!app.el('fill'));
    await app.click('activate');
    assert.equal(app.changes.length, 0);
});
