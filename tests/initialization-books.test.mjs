import test from 'node:test';
import assert from 'node:assert/strict';
import { mountGeneration } from '../apps/linkage/generation.js';
import { listSourceBooks, listSources } from '../host/sources.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const ui = dom ? test : test.skip;

async function fixture(t) {
    const win = new dom.JSDOM('<main></main>').window;
    const root = win.document.querySelector('main'), ctrl = new AbortController();
    t.after(() => { ctrl.abort(); win.close(); });
    const calls = [], notes = [], entries = new Map();
    for (const key of ['A','B']) entries.set(key, { uid:0, comment:'同名', content:'原文' + key });
    const ctx = {
        aminPreview:true, characterId:0, characters:[{ avatar:'test.png', data:{ extensions:{ world:'B' } } }],
        chatMetadata:{ world_info:'A' }, world_info:{ charLore:[{ name:'test', extraBooks:['C'] }] },
        readPreviewWorld(key) {
            calls.push(key);
            if (!entries.has(key)) throw Error();
            return { entries:[entries.get(key)] };
        },
    };
    const config = { context:() => ctx, signal:ctrl.signal, assertActive() { ctrl.signal.throwIfAborted(); } };
    const tx = { owners:[{ id:'amin.characters', name:'人物', generation:{ example:{ name:'甲' } } }],
        assertActive:config.assertActive, async verify() {} };
    const host = {
        timeline:() => [],
        listSourceBooks:kind => listSourceBooks(kind,config),
        listSources:(kind,ids,bookKey) => listSources(kind,{ ...config,ids,bookKey }),
    };
    mountGeneration(root,{ ctx:{ host, batch:{open:async () => tx}, assertActive:config.assertActive },
        signal:ctrl.signal, notice:text => notes.push(text) });
    const get = id => root.querySelector('[data-testid="init-' + id + '"]');
    const click = id => get(id).onclick();
    const choose = async key => {
        const select = get('book-select');
        select.value = JSON.stringify(['world',key]);
        await select.onchange();
    };
    await click('open');
    get('amin.characters').click();
    await click('load-world');
    return { get, click, choose, calls, entries, notes, ctrl, host };
}

ui('联合初始化只读指定绑定书，跨书选同名同编号条目，预览只复查已选书', async t => {
    const { get, click, choose, calls } = await fixture(t);
    assert.deepEqual(calls,[]);
    assert.equal(get('load-world-global'),null);
    await choose('C');
    assert.match(get('book-status').textContent,/无法读取/);
    await choose('A');
    get('book-0').click();
    await choose('B');
    get('book-0').click();
    await choose('A');
    assert.equal(get('book-0').checked,true);
    await click('preview');
    assert.deepEqual(calls,['C','A','B','A','A','B']);
    assert.match(get('prompt').value,/原文A/);
    assert.match(get('prompt').value,/原文B/);
});

ui('联合初始化重选时移除已变化条目，预览时拒绝刚停用的来源', async t => {
    const { get, click, choose, entries, notes } = await fixture(t);
    await choose('A');
    get('book-0').click();
    await choose('B');
    entries.get('A').content = '新版';
    await choose('A');
    assert.equal(get('book-0').checked,false);
    get('book-0').click();
    entries.get('A').disable = true;
    await click('preview');
    assert.match(notes.at(-1),/已变化/);
    assert.equal(get('prompt'),null);
});

ui('联合初始化换书和切换候选后丢弃迟到结果', async t => {
    const { get, choose, host, ctrl } = await fixture(t);
    const list = host.listSources;
    let release;
    host.listSources = async (...args) => {
        const rows = await list(...args);
        if (args[2] === JSON.stringify(['world','A'])) await new Promise(resolve => { release = resolve; });
        return rows;
    };
    const first = choose('A');
    await choose('B');
    release();
    await first;
    assert.match(get('book-status').textContent,/^B/);
    const late = choose('A');
    await new Promise(resolve => setImmediate(resolve));
    ctrl.abort();
    release();
    await late;
    assert.equal(get('book-0'),null);
});
