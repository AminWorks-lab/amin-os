import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/map/index.js';
import { empty, point, sheet } from '../apps/map/model.js';
import { pages } from '../ui/pages.js';

const dom = await import('jsdom').catch(e => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; });
function setup(t, blank = false) {
    const { window } = new dom.JSDOM('<main></main>', { pretendToBeVisual: true });
    window.HTMLCanvasElement.prototype.getContext = () => ({ setTransform() {} });
    window.requestAnimationFrame = () => 1;
    const root = window.document.querySelector('main'), memory = new Map();
    const h = { changes: 0, value: empty(), get: id => root.querySelector('[data-testid="map-' + id + '"]') };
    if (!blank) {
        const atlas = sheet('m', '港口');
        atlas.nodes.push(point('a', '车站', 0, 0), point('b', '海岸', 1, 0));
        h.value.maps.push(atlas);
        h.value.current = 'a';
    }
    let close, number = 0;
    h.mount = extra => {
        close?.();
        root.replaceChildren();
        close = mountEditor(root, {
            pages: (parent, config) => pages(parent, config, memory),
            value: h.value, change() { h.changes++; }, notice() {}, newId: () => 'n' + ++number,
            preferences: { read: () => ({}) }, host: { generate() { assert.fail(); } }, ...extra,
        });
    };
    h.click = id => h.get(id).click();
    h.input = (id, text) => { const node = h.get(id); node.value = text; node.oninput(); };
    h.mount();
    t.after(() => { close(); window.close(); });
    return h;
}

test('地图分页 · 地图与定位优先，模板和制图输入跨模式保留，跨保存恢复工具页', { skip: !dom }, t => {
    const h = setup(t);
    assert.ok(h.get('canvas'));
    assert.equal(h.get('tab-places').getAttribute('aria-selected'), 'true');
    assert.equal(h.get('tabs').children.length, 6);
    h.click('tab-ai');
    h.input('request', '只加道路');
    h.click('tab-files');
    assert.equal(h.get('canvas'), null);
    h.input('template-name', '航线');
    h.click('tab-ai');
    assert.equal(h.get('request').value, '只加道路');
    h.click('tab-files');
    assert.equal(h.get('template-name').value, '航线');
    h.click('tab-maps');
    assert.ok(h.get('lock') && h.get('remind'));
    h.mount();
    assert.equal(h.get('tab-maps').getAttribute('aria-selected'), 'true');
    assert.ok(h.get('sheet-name'));
    assert.equal(h.changes, 0);
});

test('地图分页 · 直达地点和行程优先于记忆页，历史不开放编辑', { skip: !dom }, t => {
    const h = setup(t);
    h.click('tab-files');
    h.mount({ focusId: 'place:b' });
    assert.equal(h.get('node-name').value, '海岸');
    h.click('plan');
    assert.equal(h.get('tab-travel').getAttribute('aria-selected'), 'true');
    assert.equal(h.get('destination').value, 'b');
    h.click('tab-files');
    h.mount({ shortcut: { id: 'travel', name: '海岸', nodeId: 'b', mapId: 'm' } });
    assert.equal(h.get('destination').value, 'b');
    h.mount({ readOnly: true, focusId: 'current' });
    assert.equal(h.get('tabs').children.length, 2);
    assert.ok(h.get('canvas'));
    assert.equal(h.get('node-name'), null);
    assert.equal(h.get('tab-files'), null);
    assert.equal(h.changes, 0);
});

test('地图分页 · 空白地图可从文件返回起步，新建和撤回同步更新页签', { skip: !dom }, t => {
    const h = setup(t, true);
    h.click('tab-files');
    h.click('tab-places');
    h.click('start');
    assert.equal(h.get('tabs').children.length, 6);
    assert.ok(h.get('canvas'));
    h.click('undo');
    assert.equal(h.get('tabs').children.length, 2);
    assert.ok(h.get('start'));
});
