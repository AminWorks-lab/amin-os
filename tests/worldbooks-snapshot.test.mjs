import test from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../apps/worldbooks/index.js';
import { compareSnapshot, empty } from '../apps/worldbooks/model.js';

const dom = await import('jsdom').catch(e => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; });
const book = (name, entries) => ({ name, key: JSON.stringify(['file', name]), entries, global: true, picked: ['2'] });
const profile = (enabled, name = '同名') => ({ name, books: [book('甲', [{ uid: '1', enabled }])] });
const snapshot = () => ({
    name: '同名', at: '2027-01-01T00:00:00Z', books: 1, count: 1, enabled: 1, disabled: 0,
    switches: [{ world: '甲', uid: '1', enabled: true }],
});

test('生成快照对照只比较书名、编号和具体开关，不依赖组合名、书序、勾选或整书设置', () => {
    const current = snapshot(), draft = profile(false);
    assert.match(compareSnapshot(current, draft), /开关不同 1 项/);
    const same = profile(true, '其他名称');
    same.books[0].global = false;
    same.books.unshift(book('无关书', []));
    assert.match(compareSnapshot(current, same), /开关相同，未核对原件/);
    const other = { books: [book('乙', [{ uid: '1', enabled: true }])] };
    assert.match(compareSnapshot(current, other), /仅组合有 1 项、仅快照有 1 项/);
    current.switches.push({ world: '甲', uid: '2', enabled: false });
    current.count++;
    same.books[1].entries.unshift({ uid: '2', enabled: false });
    assert.match(compareSnapshot(current, same), /开关相同/);
});

test('缺少、重复、损坏或数量不符的开关不能证明授权与同名组合一致', () => {
    for (const switches of [undefined, [], [null], [{ world: '甲', uid: '1', enabled: 1 }],
        [...snapshot().switches, ...snapshot().switches]]) {
        assert.equal(compareSnapshot({ ...snapshot(), count: switches?.length ?? 1, switches }, profile(true)), null);
    }
    assert.equal(compareSnapshot({ ...snapshot(), count: 2 }, profile(true)), null);
});

async function mount(t) {
    const { window } = new dom.JSDOM('<main></main>');
    const root = window.document.querySelector('main');
    const h = {
        current: snapshot(), data: { ...empty(), profiles: [profile(false)], temporary: profile(true) },
        sets: 0, revokes: 0, reads: 0, writes: 0, scrolls: [],
    };
    window.confirm = () => true;
    window.HTMLElement.prototype.scrollIntoView = function () { h.scrolls.push(this); };
    const app = activate({
        signal: new AbortController().signal, scratch: {}, assertActive() {},
        store: { read: () => ({ version: 0, value: h.data }),
            async write(next) { h.data = next; return { version: ++h.writes }; } },
        host: { worldbooks: {
            async list() { return { books: [], writable: false }; },
            async read() { h.reads++; throw Error('对照不应读书'); },
            scan: {
                supported: true,
                current() { if (h.broken) throw Error('暂不可用'); return h.current; },
                async set() { h.sets++; return false; },
                async revoke() { h.revokes++; h.current = null; },
            },
        } },
    });
    app.mount(root);
    t.after(() => { app.dispose(); window.close(); });
    await new Promise(resolve => setImmediate(resolve));
    h.get = id => root.querySelector('[data-testid="worldbooks-' + id + '"]');
    h.click = id => h.get(id).onclick();
    h.byText = text => [...root.querySelectorAll('button')].find(button => button.textContent === text);
    return h;
}

test('生成快照 · 组合与清单各自对照，跳转只定位同一操作区，取消替换保留授权', { skip: !dom }, async t => {
    const h = await mount(t);
    assert.match(h.get('scan-status').textContent, /同名.*开关不同 1 项/);
    assert.match(h.get('scan-reading').textContent, /开关相同，未核对原件/);
    for (const button of ['scan-jump', 'scan-reading-jump']) {
        await h.click(button);
        const group = h.get('scan-actions');
        assert.equal(group.ownerDocument.activeElement, group);
        assert.equal(h.scrolls.at(-1), group);
        assert.ok(group.contains(h.get('scan-set')) && group.contains(h.get('scan-revoke')));
    }
    assert.equal(h.sets + h.revokes + h.reads + h.writes, 0);
    await h.click('scan-set');
    assert.equal(h.sets, 1);
    assert.match(h.get('scan-status').textContent, /开关不同 1 项/);
    await h.click('scan-revoke');
    assert.equal(h.revokes, 1);
    assert.match(h.get('scan-status').textContent, /生成未授权/);
    assert.equal(h.get('scan-reading'), null);
    assert.equal(h.get('scan-revoke'), null);
});

test('生成快照 · 暂停、移除清单、删除组合、移除草稿书都不改授权', { skip: !dom }, async t => {
    const h = await mount(t);
    await h.click('suspend');
    assert.match(h.get('scan-reading').textContent, /已暂停.*仍获授权/);
    await h.click('withdraw-list');
    assert.match(h.get('scan-reading').textContent, /未使用清单.*仍获授权/);
    await h.byText('删除').onclick();
    assert.equal(h.data.profiles.length, 0);
    assert.match(h.get('scan-status').textContent, /已授权.*删除组合不会同步/);
    await h.byText('移除').onclick();
    assert.match(h.get('scan-status').textContent, /仅快照有 1 项/);
    assert.equal(h.get('scan-set').disabled, true);
    assert.ok(h.get('scan-revoke'));
    assert.equal(h.sets + h.revokes + h.reads, 0);
    assert.deepEqual(h.current, snapshot());
});

test('生成快照 · 快捷定位重新读取授权状态，无法核对时不显示旧快照或操作', { skip: !dom }, async t => {
    const h = await mount(t);
    delete h.current.switches;
    await h.click('scan-jump');
    assert.match(h.get('scan-status').textContent, /明细不足/);
    assert.equal(h.get('scan-to-draft'), null);
    h.broken = true;
    await h.click('scan-jump');
    assert.match(h.get('scan-status').textContent, /状态未知/);
    assert.equal(h.get('scan-set'), null);
    assert.equal(h.get('scan-revoke'), null);
    assert.equal(h.get('scan-reading'), null);
    assert.equal(h.sets + h.revokes + h.reads + h.writes, 0);
});
