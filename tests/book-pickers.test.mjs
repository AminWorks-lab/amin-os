import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/copies/index.js';
import { combinedReference, originalPicker } from '../apps/writing/originals.js';
import { verifyWorld, worldPicker } from '../apps/linkage/books.js';

const dom = await import('jsdom').catch(e => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; });
const ui = dom ? test : test.skip;
const books = ['东站', '西站'].map(name => ({ key: JSON.stringify(['world', name]), name }));
const rows = books.map(({ name }, i) => ({
    id: JSON.stringify(['world', name, 'id', '1']), source: '世界书 · ' + name + ' · 1',
    title: '值班员', kind: 'world', text: i ? '角色：乙' : '角色：甲',
}));

function fixture(t, app) {
    const win = new dom.JSDOM('<main></main>').window, root = win.document.querySelector('main');
    const control = new AbortController(), signal = control.signal;
    t.after(() => { control.abort(); win.close(); });
    const check = () => signal.throwIfAborted(), calls = [], errors = [], value = {items:[]};
    const results = structuredClone(rows);
    const host = {
        async listSourceBooks() { return books; },
        async listSources(kind, ids, key) {
            calls.push({ kind, ids, key });
            return results.filter((row, i) => (!key || books[i].key === key) && (!ids || ids.includes(row.id)));
        },
    };
    function add(parent, tag, text, css, id) {
        const node = win.document.createElement(tag);
        if (id) node.dataset.testid = app + '-' + id;
        if (text) node.textContent = text;
        parent.append(node);
        return node;
    }
    function run(parent, id, title, action) {
        const node = add(parent, 'button', title, '', id);
        node.onclick = action;
    }
    function flag(parent, id, label, checked) {
        const node = add(parent, 'input', '', '', id);
        node.type = 'checkbox';
        node.checked = checked;
        return node;
    }
    let verify, picker, n = 0;
    if (app === 'copies') {
        mountEditor(root, { signal, value, host, newId: () => 'id-' + ++n, change() {},
            notice: (msg,bad) => { if (bad) errors.push(msg); }, confirm: async () => true });
    } else if (app === 'writing') {
        picker = originalPicker({
            add: (parent, tag, css, text, id) => add(parent, tag, text, css, id),
            button: (parent, title, id, action) => run(parent, id, title, action),
        }, root, { signal, host, active:check, changed(){} });
        verify = () => combinedReference(null, picker.rows(), host, check).verify();
    } else {
        picker = worldPicker(root, {add, run, flag}, host, check, () => {});
        verify = () => verifyWorld(host, picker.read(), check);
    }
    const get = id => root.querySelector('[data-testid="' + app + '-' + id + '"]');
    const click = id => get(id).onclick();
    function book(i) {
        const select = get('book-select');
        select.value = books[i].key;
        return select.onchange();
    }
    const pick = app === 'copies' ? 'pick-source-0' : app === 'writing' ? 'original-world-0' : 'book-0';
    const start = () => click(app === 'copies' ? 'import-world' : 'load-world');
    return { get, click, calls, results, errors, value, root, host, verify, picker, book, pick, start };
}

for (const app of ['copies','writing','link']) {
    if (app !== 'copies') ui(app + ' · 唯一绑定书变化后重读会移除失效勾选', async t => {
        const e = fixture(t,app);
        const read = () => app === 'writing' ? e.picker.rows() : e.picker.read();
        e.host.listSourceBooks = async () => [books[0]];
        await e.start();
        e.get(e.pick).click();
        assert.equal(read().length,1);
        e.host.listSourceBooks = async () => [books[1]];
        await e.start();
        assert.deepEqual(read(),[]);
    });
    ui(app + ' · 只列目录，跨书选择同名条目不丢失，提交仅复核所选编号', async t => {
        const e = fixture(t,app);
        await e.start();
        assert.deepEqual(e.calls, []);
        assert.equal(e.get(e.pick),null);
        await e.book(0);
        e.get(e.pick).click();
        if (app === 'copies') e.get('as-person-0').click();
        await e.book(1);
        assert.equal(e.get(e.pick).checked,false);
        e.get(e.pick).click();
        await e.book(0);
        assert.equal(e.get(e.pick).checked,true);
        assert.deepEqual(e.calls.map(c => c.key), [books[0].key,books[1].key,books[0].key]);
        if (app === 'copies') {
            assert.equal(e.get('as-person-0').checked,true);
            await e.click('batch');
            assert.deepEqual(e.errors,[]);
            assert.deepEqual(e.value.items.map(item => item.origin.id),rows.map(r=>r.id));
            assert.equal(e.value.items[0].asPerson,true);
            assert.equal(e.value.items[1].asPerson,undefined);
        } else await e.verify();
        assert.deepEqual(e.calls.at(-1),{kind:'world',ids:rows.map(r=>r.id),key:undefined});
    });
    ui(app + ' · 单本直接打开，多本全读需要明确点击，迟到的旧书不会覆盖已选书', async t => {
        const e = fixture(t,app);
        e.host.listSourceBooks = async () => books.slice(0,1);
        await e.start();
        assert.equal(e.get('book-select'),null);
        assert.equal(e.calls[0].key,books[0].key);
        e.host.listSourceBooks = async () => books;
        await e.start();
        assert.equal(e.calls.length,1);
        await e.click('books-all');
        assert.deepEqual(e.calls[1],{kind:'world',ids:undefined,key:undefined});
        const previous = Promise.withResolvers();
        e.host.listSources = async (_kind, _ids, key) => key === books[0].key ? previous.promise : [rows[1]];
        const delayed = e.book(0);
        await e.book(1);
        previous.resolve([rows[0]]);
        await delayed;
        assert.ok(e.root.textContent.includes(rows[1].text));
        assert.ok(!e.root.textContent.includes(rows[0].text));
    });
    ui(app + ' · 离开选书界面后旧目录响应不能恢复选项或读取正文', async t => {
        const e = fixture(t,app);
        const previous = Promise.withResolvers();
        e.host.listSourceBooks = () => previous.promise;
        const delayed = e.start();
        if (app === 'copies') await e.click('cancel-import');
        else e.picker.clear();
        previous.resolve([books[0]]);
        await delayed;
        assert.equal(e.get(e.pick),null);
        assert.deepEqual(e.calls,[]);
    });
}

ui('资料副本 · 导入单项、刷新匹配原文都只复查当前来源', async t => {
    const e = fixture(t,'copies');
    await e.start();
    await e.book(1);
    await e.click('source-0');
    e.results[1].text = '更新后的值班员';
    await e.click('match-0');
    assert.deepEqual(e.errors,[]);
    assert.equal(e.value.items[0].matching, e.results[1].text);
    assert.equal(e.value.items[0].text, rows[1].text);
    assert.deepEqual(e.calls.slice(1).map(c => c.ids), Array(3).fill([rows[1].id]));
});

ui('资料副本 · 换书时上一批次的迟到核对不得写入', async t => {
    const e = fixture(t,'copies');
    await e.start();
    await e.book(0);
    e.get(e.pick).click();
    const started = Promise.withResolvers(), prior = Promise.withResolvers();
    const list = e.host.listSources;
    e.host.listSources = (kind,ids,key) => {
        if (!ids) return list(kind,ids,key);
        started.resolve();
        return prior.promise;
    };
    const delayed = e.click('batch');
    await started.promise;
    await e.book(1);
    prior.resolve([rows[0]]);
    await delayed;
    assert.deepEqual(e.value.items,[]);
    assert.equal(e.get('batch').disabled,false);
});

ui('写作 · 恢复经核对的勾选后不叠加其他选择', async t => {
    const e = fixture(t,'writing');
    await e.start();
    await e.book(0);
    e.get(e.pick).click();
    const picked = e.picker.rows();
    e.picker.clear();
    e.picker.restore(picked);
    await e.start();
    await e.book(0);
    assert.equal(e.get(e.pick).checked,true);
    e.picker.restore([rows[1]]);
    assert.deepEqual(e.picker.rows(),picked);
});
