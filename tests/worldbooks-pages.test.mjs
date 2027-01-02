import test from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../apps/worldbooks/index.js';
import { pages } from '../ui/pages.js';

const dom = await import('jsdom').catch(e => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; });
const visible = node => !!node && !node.closest('[hidden],[data-amin-offpage]');
const turn = () => new Promise(resolve => setImmediate(resolve));
async function room(t) {
    const { window } = new dom.JSDOM('<main></main>');
    const root = window.document.querySelector('main');
    const h = { reads: [], saves: [], grants: 0, scratch: {}, allow: true };
    window.confirm = () => h.allow;
    const books = ['聊天书', '附加书', '内嵌'].map((name, i) => ({
        key: JSON.stringify(i === 2 ? ['card', 'a.png'] : ['file', name]), name,
        embedded: i === 2, global: false, sources: ['角色'],
    }));
    const host = {
        list: async () => ({ books, complete: true, globalsKnown: true, writable: false }),
        read: async key => {
            h.reads.push(key);
            const book = books.find(b => b.key === key);
            return { ...book, rows: [{ uid: '0', title: book.name + '条目', enabled: true, keys: '', text: '原文' }] };
        },
        scan: { supported: true, current: () => null, async set() { h.grants++; return false; } },
    };
    const app = activate({
        signal: new AbortController().signal, scratch: h.scratch, assertActive() {}, pages,
        host: { worldbooks: host }, store: {
            read: () => ({ version: 0 }), write: async next => ({ version: h.saves.push(structuredClone(next)) }),
        },
    });
    app.mount(root);
    t.after(() => { app.dispose(); window.close(); });
    h.get = id => root.querySelector('[data-testid="worldbooks-' + id + '"]');
    h.click = async id => {
        const node = h.get(id);
        assert.ok(visible(node), id);
        node.click();
        await turn();
    };
    await turn();
    return h;
}

test('世界书分页 · 打开先见目录，点一本只读一本，跨页保留筛选、勾选和未保存组合', { skip: !dom }, async t => {
    const h = await room(t);
    assert.equal(h.get('tabs').children.length, 5);
    assert.equal(h.get('tab-browse').getAttribute('aria-selected'), 'true');
    assert.ok(!visible(h.get('save')) && !visible(h.get('scan-set')) && !visible(h.get('trial')));
    assert.deepEqual(h.reads, []);
    await h.click('quick-1');
    assert.deepEqual(h.reads, ['["file","附加书"]']);
    h.get('query').value = '原文';
    h.get('query').oninput();
    await h.click('pick-0');
    await h.click('batch-on');
    await h.click('tab-plan');
    assert.ok(visible(h.get('plan-book-0')));
    h.get('name').value = '夜航';
    h.get('name').oninput();
    await h.click('scan-jump');
    assert.ok(visible(h.get('scan-set')));
    assert.match(h.get('scan-actions').parentNode.textContent, /夜航/);
    assert.equal(h.grants, 0);
    await h.click('tab-browse');
    assert.equal(h.get('pick-0').checked, true);
    assert.equal(h.get('query').value, '原文');
    assert.equal(h.reads.length, 1);
    assert.equal(h.saves.length, 0);
    assert.equal(h.scratch.draft.dirty, true);
    await h.click('save-current');
    assert.equal(h.saves[0].profiles[0].name, '夜航');
    assert.deepEqual(h.saves[0].profiles[0].books[0].picked, ['0']);
    assert.equal(h.scratch.draft, undefined);
});

test('世界书分页 · 清单直达原文，不改变生成授权；暂停后不显示阅读入口', { skip: !dom }, async t => {
    const h = await room(t);
    await h.click('quick-0');
    await h.click('pick-0');
    await h.click('tab-reading');
    await h.click('trial');
    await h.click('read-book-0');
    assert.ok(visible(h.get('excerpt')));
    assert.equal(h.get('excerpt').closest('details').open, true);
    assert.match(h.get('excerpt').value, /原文/);
    await h.click('tab-reading');
    await h.click('suspend');
    assert.equal(h.get('read-book-0'), null);
    assert.equal(h.grants, 0);
    await h.click('tab-manage');
    assert.ok(visible(h.get('share')));
    assert.ok(!visible(h.get('trial')));
});

test('世界书分页 · 整书操作仍须确认，内嵌只读不提供勾选或保存入口', { skip: !dom }, async t => {
    const h = await room(t);
    await h.click('quick-0');
    h.allow = false;
    h.get('whole-book').open = true;
    await h.click('all-off');
    assert.equal(h.scratch.draft, undefined);
    h.get('book').value = '["card","a.png"]';
    await h.click('open');
    assert.equal(h.get('pick-0'), null);
    assert.ok(!visible(h.get('save-current')) && !visible(h.get('all-on')));
    assert.equal(h.saves.length, 0);
});
