import test from 'node:test';
import assert from 'node:assert/strict';
import { deferred, fixture, prefs } from './characters-dom.mjs';
import { mountEditor as scene } from '../apps/scene/index.js';
import { mountEditor as inventory } from '../apps/inventory/index.js';
import { mountEditor as relationships } from '../apps/relationships/index.js';
import { mountEditor as journal } from '../apps/journal/index.js';
import { empty as places } from '../apps/scene/model.js';
import { empty as graph } from '../apps/relationships/model.js';
import { empty as bag } from '../apps/inventory/model.js';
import { empty as records } from '../apps/journal/model.js';

function mount(app, editor, value, responses, options = {}) {
    const calls = [];
    const ui = fixture(app, editor, value, {
        host: { timeline: () => [], canGenerate: () => false }, preferences: prefs(), floor: 5,
        references: { canPickNames: () => true, pickNames: async spec => {
            calls.push(spec);
            return responses.shift();
        } },
        ...options,
    });
    return { ...ui, calls };
}

test('在场人物保留手写和原有次序，重复选择不新增改动，日程只选一人', async () => {
    const ui = mount('scene', scene, places(), [['乙', '丙', '丙'], ['丙'], ['甲']]);
    await ui.click('add');
    ui.fill('people', '甲， 乙');
    await ui.click('pick-people');
    assert.equal(ui.value.places[0].people, '甲， 乙、丙');
    const count = ui.changes.length;
    await ui.click('pick-people');
    assert.equal(ui.changes.length, count);
    await ui.click('tab-plans');
    await ui.click('plan-add');
    await ui.click('pick-person-0');
    assert.equal(ui.value.plans[0].person, '甲');
    assert.deepEqual(ui.confirmations, []);
    assert.deepEqual(ui.calls, [true, true, false].map(multiple => ({ floor: 5, signal: ui.controller.signal, multiple })));
});

test('选人途中手写、换页、切换聊天后，迟到的姓名不能回填', async () => {
    for (const action of ['input', 'tab', 'abort']) {
        const pending = deferred();
        const ui = mount('scene', scene, places(), [pending.promise]);
        await ui.click('add');
        const result = ui.click('pick-people');
        if (action === 'tab') await ui.click('tab-plans');
        if (action === 'input') ui.fill('people', '手写');
        if (action === 'abort') ui.controller.abort();
        pending.resolve(['新人物']);
        await result;
        assert.equal(ui.value.places[0].people, action === 'input' ? '手写' : '');
    }
});

test('记忆知情人可取消，覆盖需确认，确认期间修改优先', async () => {
    const pending = deferred(), started = deferred();
    let attempts = 0;
    const ui = mount('journal', journal, records(), [null, ['甲'], ['乙']], {
        confirm: spec => {
            assert.match(spec.description, /甲/u);
            if (!attempts++) return false;
            started.resolve();
            return pending.promise;
        },
    });
    await ui.click('tab-memory');
    await ui.click('add-memory');
    await ui.click('pick-person');
    assert.equal(ui.value.records[0].person, '');
    await ui.click('pick-person');
    await ui.click('pick-person');
    assert.equal(ui.value.records[0].person, '甲');
    const result = ui.click('pick-person');
    await started.promise;
    ui.fill('person', '手写');
    pending.resolve(true);
    await result;
    assert.equal(ui.value.records[0].person, '手写');
    assert.equal(ui.calls.length, 2);
});

test('关系两端从人物卡填入后仍须手动添加，已选节点不改名', async () => {
    const ui = mount('relationships', relationships, graph(), [['甲'], ['乙']]);
    await ui.click('pick-from');
    await ui.click('pick-to');
    assert.equal(ui.value.nodes.length, 0);
    ui.fill('type', '信任');
    await ui.click('add');
    assert.deepEqual(ui.value.nodes.map(p => p.name), ['甲', '乙']);
    ui.fill('from-id', ui.value.nodes[0].id);
    assert.equal(ui.get('pick-from').hidden, true);
});

test('物品和账户姓名按需选入，使用对象和转交人不自动执行交易', async () => {
    const ui = mount('inventory', inventory, bag(), [['甲'], ['乙'], ['丙'], ['丁']]);
    await ui.click('add-item');
    ui.fill('new-name', '票');
    await ui.click('pick-owner');
    assert.equal(ui.changes.length, 0);
    await ui.click('create-ok');
    assert.equal(ui.value.items[0].owner, '甲');
    await ui.click('pick-item-0-target');
    await ui.click('pick-item-0-to');
    assert.equal(ui.get('item-0-target').value, '乙');
    assert.equal(ui.get('item-0-to').value, '丙');
    assert.equal(ui.value.items[0].owner, '甲');
    await ui.click('tab-accounts');
    await ui.click('pick-account-owner');
    assert.equal(ui.get('account-owner').value, '丁');
    assert.equal(ui.value.accounts.length, 0);
});

test('未安装人物卡、无可选资料或只读时隐藏入口', async () => {
    for (const options of [{references: undefined}, {references: {canPickNames: () => false}}, {readOnly: true}]) {
        const ui = mount('relationships', relationships, graph(), [], options);
        assert.equal(ui.find('pick-from'), undefined);
        if (!options.readOnly) ui.fill('from', '手写');
    }
});

test('折叠动作面板、改选已有节点或超出字段上限时不回填', async () => {
    const pending = deferred();
    const ui = mount('inventory', inventory, bag(), [['人'.repeat(121)], ['甲'], pending.promise]);
    await ui.click('add-item');
    ui.fill('new-name', '伞');
    await ui.click('pick-owner');
    assert.match(ui.last(), /120/u);
    assert.equal(ui.get('owner').value, '');
    await ui.click('pick-owner');
    await ui.click('create-ok');
    const target = ui.get('item-0-target');
    let folded = false;
    target.closest = () => folded ? {} : null;
    const result = ui.click('pick-item-0-target');
    folded = true;
    pending.resolve(['乙']);
    await result;
    assert.equal(target.value, '');

    const later = deferred();
    const graphUI = mount('relationships', relationships, graph(), [later.promise]);
    graphUI.fill('from', '甲'); graphUI.fill('to', '乙'); graphUI.fill('type', '信任');
    await graphUI.click('add');
    const picking = graphUI.click('pick-from');
    graphUI.fill('from-id', graphUI.value.nodes[0].id);
    later.resolve(['丙']);
    await picking;
    graphUI.fill('from-id', '');
    assert.equal(graphUI.get('from').value, '');
});
