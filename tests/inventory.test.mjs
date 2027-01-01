import test from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../apps/inventory/model.js';
import { apply, locate, content, encode, decode, emptyGraph } from '../services/progress/model.js';
import { sha256HexSync } from '../services/progress/digest.js';

const { transact, validate, empty, applyTarget, targets, references, amount, cents } = model;
const common = { name: '车票', slot: '', layer: '', appearance: '浅蓝色', mode: 'consume', charges: 0, action: '' };
const item = (id, extra = {}) => ({ type: 'add', id, data: { ...common, owner: '甲', quantity: 3,
    condition: '', damage: '', ...extra } });
const account = (id, initial = '10.00', unit = '元') => ({ type: 'account', id, amount: initial,
    data: { owner: id, name: '钱包', unit } });
const make = (...cmds) => cmds.reduce(transact, empty());

test('同名物品按标识部分转交，全量转交卸下原装备，分层更换保留湿污和破损', () => {
    const clothing = { slot: '上身', layer: '外层', quantity: 1, name: '外套', mode: 'reusable',
        condition: '潮湿', damage: '袖口磨损' };
    const v = make(item('a', clothing), item('b', clothing), item('c', { ...clothing, layer: '内层' }),
        { type: 'wear', id: 'a' }, { type: 'wear', id: 'c' }, { type: 'wear', id: 'b' });
    assert.deepEqual(v.items.map(it => it.worn), [false, true, true]);
    assert.match(references(v)[0].text, /潮湿.*袖口磨损/u);
    const moved = transact(v, { type: 'give', id: 'b', to: '乙', count: '1' });
    assert.equal(moved.items[1].owner, '乙');
    assert.equal(moved.items[1].worn, false);
    assert.equal(v.items[1].worn, true);
    const base = make(item('a'));
    const tx = { type: 'give', id: 'a', newId: 'd', to: '乙', count: '2' };
    for (const count of ['0', '-1', '4', '1.1', '2e0', null]) {
        assert.throws(() => transact(base, { ...tx, count }));
        assert.deepEqual(base, make(item('a')));
    }
    assert.deepEqual(transact(base, tx).items.map(it => [it.owner, it.quantity]), [['甲', 1], ['乙', 2]]);
});

test('三种使用方式和模板记录独立，次数耗尽不允许扣到负数', () => {
    const v = make({ type: 'template', id: 'tpl', data: common }, item('a'),
        item('b', { mode: 'charges', charges: 1, quantity: 1, action: '{人物}/{物品}/{对象}/{意图}' }),
        item('c', { mode: 'reusable' }), { type: 'removeTemplate', id: 'tpl' });
    const used = ['a', 'b', 'c'].reduce((s, id) => transact(s, { type: 'use', id, target: '站台', intent: '检票' }), v);
    assert.deepEqual(used.items.map(i => [i.quantity, i.charges]), [[2, 0], [1, 0], [3, 0]]);
    assert.equal(used.journal.at(-2).draft, '甲/车票/站台/检票');
    assert.throws(() => transact(used, { type: 'use', id: 'b' }), /次数/u);
    assert.equal(transact(used, { type: 'charge', id: 'b', count: '3' }).items[1].charges, 3);
    assert.throws(() => make(item('invalid', { mode: 'charges', charges: 1 })), /单件/u);
    assert.ok(references(used).every(r => !r.text.includes('检票')));
});

test('分币精度、流水与转账的双向校验，零余额才可删除，余额不足或对方超限均原子拒绝', () => {
    for (const raw of ['-1', '1.001', '0x10', '2e3', '', 1, '1000000000000']) assert.throws(() => cents(raw));
    assert.equal(amount(cents('999999999999.99')), '999999999999.99');
    const v = make(account('a', '0.30'), account('b', '0'), account('c', '20', '点'), account('d', '999999999999.99'));
    const baseline = structuredClone(v);
    const tx = { type: 'transfer', id: 'a', to: 'b', amount: '0.1', reason: '找零' };
    for (const change of [{ amount: '0.31' }, { amount: '0' }, { to: 'a' }, { to: 'c' }, { to: 'd' }, { reason: '' }]) {
        assert.throws(() => transact(v, { ...tx, ...change }));
        assert.deepEqual(v, baseline);
    }
    const shifted = transact(v, tx);
    assert.deepEqual(shifted.journal.slice(-2).map(r => [r.delta, r.balance]), [[-10, 20], [10, 10]]);
    assert.throws(() => transact(shifted, { type: 'close', id: 'a' }), /零余额/u);
    const spent = transact(shifted, { ...tx, type: 'expense', amount: '0.20' });
    const closed = transact(spent, { type: 'close', id: 'a' });
    assert.equal(closed.accounts.length, 3);
    assert.equal(closed.journal.length, spent.journal.length);
    assert.throws(() => transact(closed, account('a')), /标识/u);
    assert.equal(transact(closed, { ...tx, id: 'b', type: 'income' }).accounts[0].balance, 20);
    shifted.journal.at(-2).delta = 0;
    assert.throws(() => validate(shifted));
});

test('已知字段绝对值联动校验锁定、原值、格式、改写者、批次，并记录原因', () => {
    const v = make(item('ticket'), account('a'));
    const edit = { id: 'a.balance', before: '10.00', after: '7.01', reason: '买票', by: '车站', batch: 'trip-1' };
    assert.deepEqual(targets(v).map(t => t.value), ['3', '10.00']);
    const next = applyTarget(v, edit);
    assert.deepEqual(next, applyTarget(v, edit));
    assert.equal(next.accounts[0].balance, 701);
    assert.equal(next.journal.at(-1).delta, -299);
    assert.match(next.journal.at(-1).reason, /车站.*买票/u);
    assert.throws(() => applyTarget(next, edit), /原值/u);
    assert.throws(() => applyTarget(next, { ...edit, before: '7.01', after: '0' }), /批次/u);
    assert.throws(() => applyTarget(v, { ...edit, by: {} }));
    assert.throws(() => applyTarget(v, { ...edit, after: '-1' }));
    assert.throws(() => applyTarget(v, edit, { locked: ['a.balance'] }));
    const locked = transact(v, { type: 'lock', id: 'a' });
    assert.throws(() => applyTarget(locked, edit));
    assert.equal(targets(locked).length, 1);
    const stock = { ...edit, id: 'ticket.quantity', before: '3', after: '0' };
    assert.equal(applyTarget(next, stock).items[0].quantity, 0);
    assert.throws(() => applyTarget(v, { ...stock, after: '0.5' }));
    assert.equal(v.accounts[0].balance, 1000);
    assert.equal(v.items[0].quantity, 3);
});

test('买票、余额和流水作为一个候选版本，重开后另一条候选独立且撤销一并回退', () => {
    const owner = 'amin.inventory', key = '测试聊天';
    const codec = { ...model, schema: 1 }, models = new Map([[owner, codec]]);
    const parent = [sha256HexSync('1')], a = [...parent, sha256HexSync('2')], b = [...parent, sha256HexSync('3')];
    let graph = emptyGraph(key);
    const run = (path, cmd) => {
        graph = apply(graph, path, owner, models, { head: locate(graph, path).head, ...cmd });
        const { meta, raw } = encode(graph, key, models);
        graph = decode(key, meta, raw, models);
    };
    const read = path => content(graph, locate(graph, path).head, owner, codec);
    const initial = make(account('cash'));
    run(parent, { type: 'edit', value: initial });
    const buy = { ...item('ticket', { appearance: '站台'.repeat(500), quantity: 1 }), payFrom: 'cash', price: '12' };
    assert.throws(() => transact(read(a), buy), /不足/u);
    assert.deepEqual(read(a), initial);
    const paid = transact(read(a), { ...buy, price: '3.60' });
    run(a, { type: 'edit', value: paid });
    assert.deepEqual(read(b), initial);
    run(b, { type: 'edit', value: transact(read(b), { type: 'income', id: 'cash', amount: '8', reason: '退款' }) });
    assert.deepEqual(read(a), paid);
    assert.equal(read(a).accounts[0].balance, 640);
    assert.equal(read(b).accounts[0].balance, 1800);
    run(a, { type: 'undo' });
    assert.deepEqual(read(a), initial);
    assert.equal(read(b).accounts[0].balance, 1800);
});

test('校验拒绝重复标识、多余字段、伪造余额、重复穿戴', () => {
    const v = make(account('wallet'), item('one', { slot: '头', quantity: 1 }), item('two', { slot: '头', quantity: 1 }));
    for (const alter of [x => { x.extra = 'x'; }, x => { x.items[0].id = 'wallet'; },
        x => { x.accounts[0].balance++; }, x => x.items.forEach(i => { i.worn = true; })]) {
        const next = structuredClone(v);
        alter(next);
        assert.throws(() => validate(next));
    }
    assert.match(model.describe(v), /10\.00/u);
    assert.equal(validate(empty()), true);
});

test('联合初始化仅新增新物品，拒绝同名重复、账户、自动穿戴、行动和操作指令', () => {
    const base = make(account('wallet'));
    const proposal = model.generationSpec().example;
    const context = { id: 'new', source: [{ floor: 3, candidate: 'x', revision: 'y', text: '不应留存' }] };
    const added = model.applyGeneration(base, proposal, context);
    assert.equal(added.items[0].quantity, 1);
    assert.match(added.journal.at(-1).reason, /楼层 3/u);
    assert.ok(!JSON.stringify(added).includes('不应留存'));
    assert.deepEqual(added.accounts, base.accounts);
    assert.throws(() => model.applyGeneration(added, proposal, { id: 'other' }), /同名/u);
    for (const extra of [{ quantity: '0' }, { amount: '1' }, { payFrom: 'wallet' }, { worn: true },
        { mode: 'charges' }, { action: '做某事' }, { owner: '' }, { locked: false }]) {
        assert.throws(() => model.applyGeneration(base, { ...proposal, ...extra }, context));
    }
    assert.throws(() => model.applyGeneration(base, proposal, { ...context, mode: 'update' }));
    assert.deepEqual(base, make(account('wallet')));
});

const purchase = { account: '甲.balance', before: '10.00', amount: '2.45', item: '车票',
    quantity: 2, batch: sha256HexSync('同一候选同一次购票') };

test('联合购入按总价只扣一次，归属付款人，预览确定，重复来源和变更后的原值被拒', () => {
    const v = make(account('甲'), item('other', { owner: '乙' }));
    const paid = model.purchase(v, purchase);
    assert.deepEqual(paid, model.purchase(v, purchase));
    assert.deepEqual(paid.items.map(it => [it.owner, it.quantity]), [['乙', 3], ['甲', 2]]);
    assert.equal(paid.items.at(-1).id, 'buy-' + purchase.batch);
    assert.equal(paid.accounts[0].balance, 755);
    assert.deepEqual(paid.journal.slice(-2).map(row => [row.batch, row.delta]),
        [[purchase.batch, 0], [purchase.batch, -245]]);
    assert.throws(() => model.purchase(paid, { ...purchase, before: '7.55', batch: purchase.batch.toUpperCase() }), /已经入账/u);
    const follow = { ...purchase, batch: sha256HexSync('另一次购票') };
    assert.throws(() => model.purchase(paid, follow), /原值/u);
    const again = model.purchase(paid, { ...follow, before: '7.55' });
    assert.deepEqual(again.items.map(it => it.quantity), [3, 4]);
    assert.equal(again.accounts[0].balance, 510);
    assert.deepEqual(v, make(account('甲'), item('other', { owner: '乙' })));
});

test('联合购入遇到任意一侧锁定、歧义、超限、余额不足或非法请求均不改原件', () => {
    const v = make(account('甲'), item('ticket'));
    const baseline = structuredClone(v);
    for (const extra of [{ quantity: 0 }, { quantity: '1' }, { quantity: 1.2 }, { item: ' ' }, { item: '车票 ' },
        { amount: '0' }, { amount: '10.01' }, { amount: 2 }, { amount: '1.001' }, { amount: '1e1' },
        { batch: 'z'.repeat(64) }, { batch: 'b'.repeat(63) }, { batch: '' }, { account: 'ticket.quantity' },
        { account: '乙.balance' }, { before: 10 }, { owner: '乙' }, { locked: false }]) {
        assert.throws(() => model.purchase(v, { ...purchase, ...extra }));
        assert.deepEqual(v, baseline);
    }
    for (const key of ['甲', '甲.balance', 'ticket', 'ticket.quantity']) {
        assert.throws(() => model.purchase(v, purchase, { locked: [key] }), /锁定/u);
    }
    for (const locked of ['甲', 'ticket']) {
        const state = transact(v, { type: 'lock', id: locked });
        assert.throws(() => model.purchase(state, purchase), /锁定/u);
    }
    for (const state of [transact(v, item('second')), make(account('甲'), item('t', { quantity: 1, slot: '手' })),
        make(account('甲'), item('t', { quantity: 1, mode: 'charges', charges: 2 })),
        make(account('甲'), item('t', { quantity: 999999999 }))]) {
        const copy = structuredClone(state);
        assert.throws(() => model.purchase(state, purchase));
        assert.deepEqual(state, copy);
    }
    assert.deepEqual(v, baseline);
});
