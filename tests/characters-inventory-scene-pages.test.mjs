import test from 'node:test';
import assert from 'node:assert/strict';
import { pages } from '../ui/pages.js';
import { mountEditor as characterEditor } from '../apps/characters/index.js';
import { person } from '../apps/characters/model.js';
import { mountEditor as inventoryEditor } from '../apps/inventory/index.js';
import { empty as emptyBag, transact } from '../apps/inventory/model.js';
import { mountEditor as sceneEditor } from '../apps/scene/index.js';
import { empty as emptyWorld, place } from '../apps/scene/model.js';

const dom = await import('jsdom').catch(error => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
});

function ui(t, prefix, editor, value, options = {}, memory = new Map()) {
    const { window } = new dom.JSDOM('<main></main>');
    const root = window.document.querySelector('main');
    const controller = new AbortController(), writes = [], notices = [];
    let n = 0;
    const dispose = editor(root, { value, saved: structuredClone(value),
        signal: controller.signal, newId: () => 'test-' + ++n, confirm: async () => true,
        notice: text => notices.push(text), change: v => writes.push(structuredClone(v)),
        pages: (parent, config) => pages(parent, config, memory), ...options });
    t.after(() => { dispose(); controller.abort(); window.close(); });
    const get = id => root.querySelector('[data-testid="' + prefix + '-' + id + '"]');
    const click = async id => { get(id).click(); await new Promise(resolve => setImmediate(resolve)); };
    const fill = (id, text) => {
        const el = get(id);
        el.value = text;
        el.dispatchEvent(new window.Event(el.tagName === 'SELECT' ? 'change' : 'input'));
    };
    const visible = id => !!get(id) && !get(id).closest('[data-amin-offpage], [hidden]');
    return { get, click, fill, visible, writes, notices, value };
}

test('人物档案优先，切页保留近况，保存保留属性页，跳转和新增回到正确人物', {skip: !dom}, async t => {
    const memory = new Map(), value = {people:[person('p1','甲'), person('p2','乙')]};
    const first = ui(t, 'characters', characterEditor, value, {}, memory);
    assert.ok(first.visible('name') && first.visible('status') && !first.visible('delete'));
    first.fill('status','坐在窗边');
    await first.click('tab-traits');
    await first.click('add-traits');
    first.fill('traits-0','观察力');
    assert.ok(first.visible('traits-0'));
    await first.click('tab-view');
    assert.equal(first.get('status').value, '坐在窗边');
    await first.click('tab-traits');
    const saved = ui(t, 'characters', characterEditor, structuredClone(value), {}, memory);
    assert.ok(saved.visible('traits-0'));
    await saved.click('add');
    assert.ok(saved.visible('name'));
    assert.equal(saved.get('name').value, '');
    await saved.click('tab-manage');
    const target = ui(t, 'characters', characterEditor, value, {focusId:'p2'}, memory);
    assert.equal(target.get('name').value, '乙');
    assert.ok(target.visible('name'));
    const history = ui(t, 'characters', characterEditor, value, {readOnly:true});
    assert.equal(history.get('delete'), null);
    assert.equal(history.get('tab-manage'), null);
});

function inventory() {
    return transact(emptyBag(), {type:'account',id:'cash',amount:'12',data:{owner:'甲',name:'钱包',unit:'元'}});
}

test('背包切页保留未提交的登记和收支输入，流水跳转、来源定位和人物快捷入口不串页', {skip: !dom}, async t => {
    const memory = new Map();
    const app = ui(t, 'inventory', inventoryEditor, inventory(), {}, memory);
    await app.click('add-item');
    app.fill('owner','乙');
    app.fill('new-name','行李');
    await app.click('tab-accounts');
    app.fill('account-0-amount','5');
    app.fill('account-0-reason','车费');
    await app.click('tab-items');
    assert.equal(app.get('new-name').value, '行李');
    await app.click('tab-accounts');
    assert.equal(app.get('account-0-amount').value, '5');
    await app.click('account-0-history');
    assert.equal(app.get('filter').value,'cash');
    await app.click('tab-accounts');
    assert.equal(app.get('account-0-reason').value,'车费');
    assert.equal(app.writes.length,0);
    await app.click('tab-items');
    await app.click('create-ok');
    assert.equal(app.value.items[0].name, '行李');
    assert.equal(app.value.accounts[0].balance,1200);
    const target = ui(t, 'inventory', inventoryEditor, inventory(), {focusId:'cash'}, memory);
    assert.ok(target.visible('focus'));
    const shortcut = ui(t, 'inventory', inventoryEditor, inventory(), {shortcut:{id:'item',name:'丙'}}, memory);
    assert.equal(shortcut.get('owner').value, '丙');
    assert.ok(shortcut.visible('owner'));
    const history = ui(t, 'inventory', inventoryEditor, app.value, {readOnly:true});
    await history.click('tab-accounts');
    assert.equal(history.get('account-0-income'),null);
    assert.ok(history.visible('account-0'));
});

function world() {
    return {...emptyWorld(),current:'gate',places:[place('gate','城门'),place('port','码头')]};
}

test('场景先看地点，时钟与历法输入可往返，人物日程和地名定位覆盖旧页签', {skip: !dom}, async t => {
    const memory = new Map(), app = ui(t, 'scene', sceneEditor, world(), {}, memory);
    app.fill('weather','下雪');
    await app.click('tab-clock');
    app.fill('date','2026-01-01 12:00');
    app.fill('calendar','测试历');
    await app.click('tab-places');
    assert.equal(app.get('weather').value,'下雪');
    await app.click('tab-clock');
    assert.equal(app.get('date').value,'2026-01-01 12:00');
    assert.equal(app.get('calendar').value,'测试历');
    assert.equal(app.value.clock,null);
    assert.equal(app.writes.length,1);
    const link = ui(t,'scene',sceneEditor,world(),{shortcut:{id:'plan',name:'旅客'}},memory);
    assert.ok(link.visible('plan-add'));
    await link.click('plan-add');
    assert.equal(link.get('person-0').value,'旅客');
    const target = ui(t,'scene',sceneEditor,world(),{focusId:'place:port',readOnly:true},memory);
    assert.equal(target.get('place').value,'port');
    await target.click('enter');
    assert.equal(target.value.current,'gate');
    assert.equal(target.writes.length,0);
});

test('场景切页后过期的选人结果不得写入当前地点', {skip: !dom}, async t => {
    const wait = Promise.withResolvers();
    const app = ui(t,'scene',sceneEditor,world(),{references:{canPickNames:()=>true,pickNames:()=>wait.promise}});
    const pending = app.click('pick-people');
    await app.click('tab-history');
    await app.click('tab-places');
    wait.resolve(['迟到的姓名']);
    await pending;
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(app.get('people').value,'');
    assert.equal(app.writes.length,0);
});
