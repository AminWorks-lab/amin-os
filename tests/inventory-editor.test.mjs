import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/inventory/index.js';
import { empty, transact } from '../apps/inventory/model.js';

const ticket = () => transact(empty(), { type: 'add', id: 't', data: {
    name: '票', slot: '', layer: '', appearance: '', condition: '', damage: '', mode: 'consume',
    charges: 0, owner: '甲', quantity: 2, action: '{人物}把{物品}交给{对象}，准备{意图}。' } });

function fixture(initial, extra = {}) {
    function* walk(n) { yield n; for (const child of n.children) yield* walk(child); }
    const ownerDocument = {
        createElement(tag) {
            return {
                ownerDocument, tag, children: [], dataset: {}, attributes: {},
                contains(n) { return [...walk(this)].includes(n); },
                append(n) { this.children.push(n); n.parentNode = this; },
                replaceChildren() { this.children = []; },
                setAttribute(k, v) { this.attributes[k] = v; },
                remove() { this.parentNode.children = this.parentNode.children.filter(n => n !== this); },
            };
        },
    };
    const root = ownerDocument.createElement('main'), controller = new AbortController();
    const notices = [], changes = [], prompts = [];
    let saved = structuredClone(initial), release, next = 0;
    const options = {
        signal: controller.signal, notice: msg => notices.push(msg), newId: () => 'id-' + (++next),
        confirm: async prompt => { prompts.push(prompt); return true; },
        change: data => changes.push(structuredClone(data)),
        save: async () => {
            saved = structuredClone(changes.at(-1));
            mount(saved);
            return true;
        },
        ...extra,
    };
    function mount(data) {
        release?.();
        release = mountEditor(root, { value: structuredClone(data), saved, ...options });
    }
    mount(initial);
    const node = key => [...walk(root)].find(n => n.dataset.testid === 'inventory-' + key);
    const click = async (...keys) => {
        for (const k of keys) {
            assert.ok(node(k), k + ' absent. ' + notices.at(-1));
            await node(k).onclick();
        }
    };
    const fill = (key, text) => {
        assert.ok(node(key), key);
        node(key).value = text;
        node(key).onchange?.();
    };
    return { root, node, click, fill, mount, notices, changes, prompts, controller, saved: () => saved };
}

test('模板登记、穿戴、转交和持有人筛选，不依赖其他应用', async () => {
    const { click, fill, node, changes } = fixture(empty());
    await click('tab-templates', 'add-template');
    fill('new-name', '围巾');
    fill('new-slot', '颈部');
    fill('new-appearance', '红色');
    await click('create-ok', 'template-0-add');
    assert.equal(node('new-name').value, '围巾');
    fill('owner', '甲');
    await click('create-ok', 'item-0-wear');
    assert.equal(changes.at(-1).items[0].worn, true);
    fill('item-0-to', '乙');
    await click('item-0-give');
    assert.equal(changes.at(-1).items[0].owner, '乙');
    assert.equal(changes.at(-1).items[0].worn, false);
    fill('holder', '乙');
    assert.ok(node('item-0'));
    await click('tab-templates');
    assert.ok(node('template-0'));
});

test('收支与同单位转账、账目筛选、购入失败重试不污染余额', async () => {
    const { click, fill, node, changes, notices } = fixture(empty());
    await click('tab-accounts');
    for (const holder of ['甲', '乙']) {
        fill('account-owner', holder);
        fill('account-name', '零钱');
        fill('account-initial', '1');
        await click('account-create');
    }
    fill('account-0-amount', '0.30');
    fill('account-0-to', 'id-2');
    fill('account-0-reason', '还款');
    await click('account-0-transfer', 'account-0-history');
    assert.equal(node('filter').value, 'id-1');
    assert.ok(node('entry-2'));
    assert.equal(node('entry-3'), undefined);
    await click('tab-items', 'add-item');
    fill('owner', '甲');
    fill('new-name', '车票');
    fill('pay-from', 'id-1');
    fill('price', '1.00');
    await click('create-ok');
    assert.match(notices.at(-1), /不足/u);
    assert.equal(changes.length, 3);
    fill('price', '0.70');
    await click('create-ok');
    assert.equal(changes.length, 4);
    assert.deepEqual(changes.at(-1).accounts.map(a => a.balance), [0, 130]);
    assert.equal(changes.at(-1).items.length, 1);
});

test('使用需确认，保存重绘后独立追加，输入变动、失败与重试都不重复消耗', async () => {
    let input = '原有草稿', accept = false, fail = false, writes = 0;
    const host = {
        input: () => ({ value: input, token: input }),
        setInput(next, token) {
            if (token !== input) throw Error('用户编辑过输入框');
            if (fail) throw Error('本机不可用');
            input = next;
            writes++;
        },
    };
    const { node, fill, click, notices, changes, saved } = fixture(ticket(), {
        host, confirm: async p => {
            if (p.title.includes('追加') && !fail && !writes && input === '原有草稿') input = '用户新输入';
            return accept;
        },
    });
    fill('item-0-target', '检票员');
    fill('item-0-intent', '上车');
    await click('item-0-use');
    assert.equal(changes.length, 0);
    accept = true;
    await click('item-0-use');
    assert.equal(saved().items[0].quantity, 1);
    assert.ok(node('append-1'));
    assert.equal(writes, 0);
    await click('append-1');
    assert.match(notices.at(-1), /已记账.*用户编辑/u);
    fail = true;
    await click('append-1');
    assert.match(notices.at(-1), /已记账.*本机不可用/u);
    fail = false;
    await click('append-1', 'append-1');
    assert.equal(writes, 1);
    assert.equal(input, '用户新输入\n甲把票交给检票员，准备上车。');
    assert.equal(changes.length, 1);
    assert.equal(saved().items[0].quantity, 1);
});

test('保存失败的待存记录即使重挂也不能追加，历史只读无改写操作', async () => {
    const host = { input: () => assert.fail(), setInput: () => assert.fail() };
    const { click, changes, notices, mount, node } = fixture(ticket(), { host, save: async () => false });
    await click('item-0-use');
    assert.match(notices.at(-1), /重试保存/u);
    assert.equal(node('append-1'), undefined);
    mount(changes[0]);
    assert.equal(node('append-1'), undefined);
    const history = fixture(changes[0], { host, readOnly: true });
    for (const id of ['add-item', 'item-0-use', 'item-0-give']) assert.equal(history.node(id), undefined);
    await history.click('tab-journal');
    assert.equal(history.node('append-1'), undefined);
});

test('对话框未关闭时切候选，过期确认不能修改库存或聊天输入', async () => {
    const wait = Promise.withResolvers();
    const a = fixture(ticket(), { confirm: () => wait.promise });
    const action = a.click('item-0-use');
    a.controller.abort();
    wait.resolve(true);
    await action;
    assert.equal(a.changes.length, 0);
    const second = Promise.withResolvers();
    let writes = 0;
    const b = fixture(transact(ticket(), { type: 'use', id: 't' }), {
        host: { input: () => ({ value: '', token: {} }), setInput: () => writes++ },
        confirm: () => second.promise,
    });
    await b.click('tab-journal');
    const append = b.click('append-1');
    b.controller.abort();
    second.resolve(true);
    await append;
    assert.equal(writes, 0);
});
