import test from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../apps/status/model.js';
import { transaction } from '../services/progress/batch.js';
import { authorization, makeRule } from '../services/analysis.js';

const owner = 'amin.status';
const number = (id, name = '精力', value = '0') => ({ id, type: 'number', name, value });
const person = (id, title, ...fields) => ({ id, title, fields });
const first = person('p1', '阿林', number('a'));
const second = person('p2', '阿林', number('b'));
const other = person('p3', '阿梅', number('c'));
const command = id => [{ owner, method: 'applyTarget', arg: { id, before: '0', after: '5' } }];
const state = { apps: { [owner]: { enabled: true, instance: 'installation' } } };
const route = { stamp: 'test', label: '本地模拟' };
function grant(tx, id) {
    return makeRule(tx, { fields: [{ owner, id, mode: 'auto' }], includeUser: false }, { state, route });
}
function room(groups, locked = [], options = {}) {
    const writes = [];
    const frame = {
        entries: new Map([[owner, { model, value: { groups } }]]), receipts: new Map(),
        key: 'test', head: 0, check() {}, async verify() {},
        async submit(batch) { writes.push(batch); return true; },
    };
    const tx = transaction({ source: 'amin.linkage', frame, list: [{ id: owner, name: '状态' }],
        prefs: () => ({ locked }), assertActive() {}, ...options });
    return { tx, targets: tx.owners[0].targets, writes };
}

test('同名人物按全部分组判定，锁定者不出现在可选项，另一人仍须手动核对', async () => {
    const { tx, targets, writes } = room([first, second, other], ['a']);
    assert.deepEqual(targets.map(t => t.id), ['b', 'c']);
    assert.equal(targets[0].manualOnly, true);
    assert.match(targets[0].title, /阿林.*精力.*第 2 组第 1 项/);
    assert.deepEqual(targets[1], { id: 'c', title: '阿梅 · 精力', kind: 'number', value: '0' });
    assert.throws(() => grant(tx, 'b'), { code: 'DENIED' });
    assert.throws(() => tx.validate(command('a')), { code: 'DENIED' });
    await tx.commit(command('b'));
    assert.deepEqual(writes[0].values[owner].groups.map(g => g.fields[0].value), ['0', '5', '0']);
    assert.equal(writes[0].auto, false);
});

test('新增同名组后即便原字段和原账面值未变，也不能沿用原自动授权', async () => {
    const rule = grant(room([first]).tx, 'a');
    const auth = authorization(rule, state, route, () => [{ isUser: false, text: '阿林 · 精力=5' }]);
    const options = { background: true, permitted: auth.permitted, canWrite: auth.canWrite, mayAuto: auth.mayAuto };
    const before = room([first], [], options);
    assert.equal(auth.fields(before.tx).length, 1);
    await before.tx.applyAutomatic(command('a'));
    assert.equal(before.writes[0].auto, true);
    for (const locked of [[], ['b']]) {
        const after = room([first, second], locked, options);
        assert.deepEqual(after.targets, []);
        assert.throws(() => auth.fields(after.tx), { code: 'EXPIRED' });
        await assert.rejects(after.tx.applyAutomatic(command('a')), { code: 'DENIED' });
        assert.equal(after.writes.length, 0);
    }
});

test('全板检测同名组、同名字段及分隔符拼接碰撞，不修改原始标题或标识', () => {
    const cases = [
        [person('g', 'Ａlice', number('x')), person('h', ' alice ', number('y', '余额'))],
        [person('g', '队员', number('x'), number('y', ' 精\u200b力 '))],
        [person('g', '甲 · 乙', number('x')), person('h', '甲', number('y', '乙·精力'))],
    ];
    for (const groups of cases) {
        const original = structuredClone(groups);
        const { targets } = room(groups);
        assert.deepEqual(targets.map(t => t.id), ['x', 'y']);
        assert.ok(targets.every(t => t.manualOnly && /人工核对/.test(t.title)));
        assert.notEqual(targets[0].title, targets[1].title);
        assert.deepEqual(groups, original);
    }
});

test('进度条展开与普通字段同名时，含被锁的一侧；不受影响的当前值保持原标签', () => {
    const bar = { id: 'bar', name: '精力', type: 'progress', value: { current: '0', max: '10' } };
    const groups = [person('g', '甲', bar, number('n', '精力 · 上限'))];
    const { targets } = room(groups);
    assert.equal(targets[0].title, '甲 · 精力 · 当前');
    assert.equal(targets[0].manualOnly, undefined);
    assert.equal(targets[1].id, 'bar.max');
    assert.match(targets[1].title, /第 1 组第 1 项/);
    assert.match(targets[2].title, /第 1 组第 2 项/);
    for (const [hidden, visible] of [['bar', 'n'], ['n', 'bar.max']]) {
        const x = room(groups, [hidden]);
        assert.equal(x.targets.find(t => t.id === visible).manualOnly, true);
        assert.throws(() => grant(x.tx, visible), { code: 'DENIED' });
    }
});

test('人物卡、能力周期和骰子手动核对仍可按字段 ID 区分，重排分组不改写另一个人', async () => {
    for (const source of ['amin.characters', 'amin.effects', 'amin.dice']) {
        const { tx, targets, writes } = room([second, first], [], { source });
        assert.deepEqual(targets.map(t => t.id), ['b', 'a']);
        assert.match(targets[1].title, /第 2 组第 1 项/);
        if (source === 'amin.characters') {
            await tx.commit(command('a'));
            assert.deepEqual(writes[0].values[owner].groups.map(g => g.fields[0].value), ['0', '5']);
        } else {
            assert.throws(() => tx.validate(command('a')), { code: source === 'amin.effects' ? 'DENIED' : 'SETTLEMENT' });
        }
    }
});
