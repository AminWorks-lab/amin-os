import test from 'node:test';
import assert from 'node:assert/strict';
import { pages } from '../ui/pages.js';
import { mountEditor } from '../apps/copies/index.js';
import { copyOf } from '../apps/copies/model.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const ui = dom ? test : test.skip;
const world = { id: 'book', title: '车站', kind: 'world', text: '北站', source: '书 · 交通' };
const person = { id: 'card', title: '小鹿', kind: 'character', text: '旅客', source: '角色卡 · 小鹿' };

function fixture(t, items = [], extra = {}) {
    const { window } = new dom.JSDOM('<main></main>');
    const root = window.document.querySelector('main');
    const controller = new AbortController(), memory = new Map();
    const approvals = [], reads = [], notices = [];
    let index = 0, accepted = false;
    const value = { items };
    const mount = options => mountEditor(root, {
        signal: controller.signal, value, newId: () => 'id-' + (++index), change() {},
        pages: (parent, spec) => pages(parent, spec, memory),
        host: { listSources: kind => { reads.push(kind); return [kind === 'world' ? world : person]; } },
        preferences: { read: () => ({ version: '1', value: {} }) },
        confirm: spec => { approvals.push(spec); return accepted; },
        notice: message => notices.push(message),
        ...options,
    });
    let release = mount(extra);
    t.after(() => { controller.abort(); release(); window.close(); });
    const get = id => root.querySelector('[data-testid="copies-' + id + '"]');
    const visible = id => !!get(id) && !get(id).closest('[hidden],[data-amin-offpage]');
    const click = id => {
        assert.ok(visible(id), id + ' 不在当前页');
        return get(id).onclick();
    };
    return { get, click, visible, value, reads, approvals, notices, accept: () => { accepted = true; },
        direct: role => release.selectPanel(role), remount: options => { release(); release = mount(options); } };
}

ui('资料首页先显示正文，跨页保留勾选和改名，批次审批拒绝不写入，同意后返回资料', async t => {
    const f = fixture(t, [copyOf(person, 'p')]);
    assert.ok(f.visible('text-0'));
    assert.equal(f.visible('rules-0'), false);
    assert.equal(f.visible('import-world'), false);
    await f.click('tab-import');
    assert.deepEqual(f.reads, []);
    await f.click('import-world');
    f.get('pick-source-0').click();
    await f.click('view-character');
    assert.equal(f.visible('batch'), false);
    await f.click('resume-import');
    assert.ok(f.get('pick-source-0').checked);
    await f.click('tab-view');
    f.get('title-0').value = '鹿';
    f.get('title-0').oninput();
    await f.click('tab-manage');
    assert.match(f.get('manage-0').textContent, /鹿/);
    assert.ok(f.visible('baseline-0'));
    await f.click('tab-import');
    assert.ok(f.get('pick-source-0').checked);
    await f.click('batch');
    assert.equal(f.value.items.length, 1);
    assert.ok(f.get('pick-source-0').checked);
    f.accept();
    await f.click('batch');
    assert.equal(f.approvals.length, 2);
    assert.deepEqual(f.value.items.map(v => v.title), ['鹿', '车站']);
    assert.ok(f.visible('title-1'));
    assert.deepEqual(f.notices, []);
});

ui('人物世界直达从其他页返回资料，管理可定位未展开副本，签名及未提交设置切页不丢', async t => {
    const f = fixture(t, [copyOf(world, 'w'), copyOf(person, 'p')]);
    await f.click('tab-manage');
    const second = f.get('manage-1');
    second.open = true;
    second.ontoggle();
    assert.ok(f.visible('rules-1'));
    f.get('send-1').click();
    await f.click('locate-1');
    assert.ok(f.visible('text-1'));
    assert.equal(f.get('card-1').open, true);
    await f.click('tab-manage');
    assert.equal(f.get('send-1').checked, true);
    f.direct('character');
    assert.ok(!f.visible('card-0') && f.visible('card-1'));
    await f.click('new-panel-character');
    f.get('by-2').value = '小鹿';
    f.get('by-2').oninput();
    await f.click('tab-import');
    assert.ok(f.visible('panel-card'));
    f.direct('world');
    assert.ok(f.visible('card-0') && !f.visible('card-1'));
    f.direct('character');
    assert.equal(f.get('by-2').value, '小鹿');
    assert.deepEqual(f.reads, []);
    assert.deepEqual(f.approvals, []);
});

ui('同窗口重挂记住管理页，资料定位强制回正文，历史只读不露写入入口', async t => {
    const f = fixture(t, [copyOf(world, 'w')]);
    await f.click('tab-manage');
    f.remount();
    assert.ok(f.visible('delete-0'));
    await f.click('delete-0');
    assert.equal(f.value.items.length, 1);
    assert.equal(f.approvals.length, 1);
    f.remount({ focusId: 'w' });
    assert.ok(f.visible('focus'));
    f.remount({ readOnly: true });
    assert.match(f.get('cards').textContent, /北站/);
    for (const id of ['tabs', 'delete-0', 'rules-0', 'import-world', 'title-0']) assert.equal(f.get(id), null);
    assert.deepEqual(f.reads, []);
});
