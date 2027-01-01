import test from 'node:test';
import assert from 'node:assert/strict';
import * as status from '../apps/status/model.js';
import * as cards from '../apps/characters/model.js';
import { mountEditor } from '../apps/characters/index.js';
import { allowedOwners, transaction } from '../services/progress/batch.js';
import { deferred, fixture } from './characters-dom.mjs';

const source = 'amin.characters', id = 'amin.status';
const initial = () => ({ people: [cards.person('a', '阿明')] });
const bound = () => ({ people: [{ ...cards.person('a', '阿明'), links: [{ target: 'energy.current', name: '行动余量' }] }] });
function setup(value, { readOnly = false, locked = [], saved = structuredClone(value) } = {}) {
    let valid = true, confirm = false;
    const submits = [], statusValue = { groups: [{ id: 'g2', title: '新的组', fields: [
        { id: 'energy', name: '已改名', type: 'progress', value: { current: '3', max: '10' } },
        { id: 'other', name: '已改名', type: 'number', value: '7' },
        { id: 'private', name: '其他', type: 'text', value: '未授权的原文' },
    ] }] };
    const list = allowedOwners(source, [{ id, name: '世界状态' }, { id: 'amin.inventory', name: '背包' }]);
    assert.deepEqual(list.map(o => o.id), [id]);
    const batch = { async open({ signal }) {
        const frame = {
            entries: new Map([[id, { model: status, value: statusValue }]]), head: 0,
            check() { if (!valid) throw Error('版本变化'); }, verify() {},
            async submit(task) { submits.push(task); return confirm; },
        };
        return transaction({ source, list, frame, assertActive: () => signal.throwIfAborted(),
            prefs: () => ({ locked }), caller: signal });
    } };
    return { ...fixture('characters', mountEditor, value, { readOnly, batch, saved }),
        submits, statusValue, expire() { valid = false; }, confirm() { confirm = true; } };
}

test('状态数字与进度上限可绑定，移组改名后仍按 ID 读取，不缓存数值或泄露未授权字段', async () => {
    const ui = setup(initial());
    await ui.click('load-numbers');
    assert.deepEqual(ui.get('choose-number').children.map(el => el.value), ['energy.current', 'energy.max', 'other']);
    assert.doesNotMatch(ui.root.textContent, /未授权的原文/u);
    ui.fill('choose-number', 'energy.current');
    ui.fill('alias', '行动余量');
    await ui.click('link');
    assert.deepEqual(ui.value, bound());
    assert.doesNotMatch(JSON.stringify(cards.references(ui.value)), /energy|行动余量/u);
    await ui.click('load-numbers');
    assert.match(ui.get('bound-0').textContent, /新的组.*已改名.*当前.*3/u);
    assert.deepEqual(ui.get('choose-number').children.map(el => el.value), ['energy.max', 'other']);
    ui.fill('number-0', '4');
    await ui.click('write-0');
    assert.match(ui.last(), /先保存/u);
    assert.equal(ui.submits.length, 0);
    ui.fill('choose-number', 'energy.max');
    ui.fill('alias', '上限');
    await ui.click('link');
    assert.equal(ui.value.people[0].links[1].target, 'energy.max');
    assert.equal(cards.validate(ui.value), true);
    await ui.click('unlink-0');
    assert.equal(ui.value.people[0].links.length, 1);
    assert.equal(ui.submits.length, 0);
});

test('使用真实交易验证器及状态模型，越界不提交、取消可重试、成功后不得重放', async () => {
    const ui = setup(bound());
    await ui.click('load-numbers');
    ui.fill('number-0', '11');
    await ui.click('write-0');
    assert.equal(ui.submits.length, 0);
    assert.match(ui.last(), /上限/u);
    ui.fill('number-0', '4');
    await ui.click('write-0');
    assert.equal(ui.submits.length, 1);
    ui.confirm();
    await ui.click('write-0');
    const { values } = ui.submits[1];
    assert.deepEqual(Object.keys(values), [id]);
    assert.deepEqual(values[id].groups[0].fields[0].value, { current: '4', max: '10' });
    assert.equal(ui.statusValue.groups[0].fields[0].value.current, '3');
    assert.deepEqual(ui.value, bound());
    assert.equal(ui.changes.length, 0);
    await ui.click('write-0');
    assert.equal(ui.submits.length, 2);
    assert.match(ui.last(), /完成/u);
});

test('来源上锁不按零处理，历史只读不读当前值，过期或卸载后保留手写能力', async () => {
    const ui = setup(bound(), { locked: ['energy'] });
    await ui.click('load-numbers');
    assert.match(ui.get('bound-0').textContent, /锁定/u);
    assert.equal(ui.find('write-0'), undefined);
    const expired = setup(bound());
    await expired.click('load-numbers');
    expired.expire();
    expired.fill('number-0', '8');
    await expired.click('write-0');
    assert.match(expired.last(), /变化/u);
    assert.equal(expired.submits.length, 0);
    const old = setup(bound(), { readOnly: true });
    assert.equal(old.find('load-numbers'), undefined);
    assert.equal(old.find('unlink-0'), undefined);
    const offline = fixture('characters', mountEditor, bound());
    offline.fill('status', '仍可使用');
    assert.equal(offline.value.people[0].status, '仍可使用');
    const wait = deferred();
    const closed = fixture('characters', mountEditor, bound(), { batch: { open: () => wait.promise } });
    const pending = closed.click('load-numbers');
    closed.controller.abort();
    wait.resolve({ assertActive() { assert.fail('不应访问上个候选的交易'); } });
    await pending;
    assert.equal(closed.changes.length, 0);
});
