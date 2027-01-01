import test from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../apps/worldbooks/index.js';

class Element {
    children = []; style = {}; value = ''; dataset = {};
    classList = { add(){}, remove(){} };
    constructor(doc) { this.ownerDocument = doc; }
    setAttribute() {}
    append(node) { this.children.push(node); }
    remove() { this.replaceChildren(); }
    replaceChildren() { this.children = []; }
    get options() { return this.children; }
    all() { return [this, ...this.children.flatMap(child => child.all())]; }
}
async function mount(scan, entries = [{ uid:'0', enabled:false }]) {
    const doc = { createElement: () => new Element(doc), defaultView:{ confirm:()=>true } };
    const root = new Element(doc);
    const value = { name:'原组合', books:[{ name:'模拟书', key:'["file","模拟书"]', global:true, entries }] };
    const writes = [];
    const app = activate({
        signal:new AbortController().signal, scratch:{ draft:{ value } }, assertActive(){},
        store:{ read:()=>({ version:0 }), async write(data) { writes.push(data); return { version:writes.length }; } },
        host:{ worldbooks:{ scan, async list(){return { books:[], writable:false };} } },
    });
    app.mount(root);
    await new Promise(resolve => setImmediate(resolve));
    const get = id => root.all().find(el => el.dataset.testid==='worldbooks-'+id);
    return { get, writes, close:app.dispose };
}

test('世界书生成界面 · 未保存的条目可独立授权，取消替换与暂停清单均保留旧授权', async () => {
    let current=null, accept=true;
    const calls=[];
    const {get, writes, close}=await mount({
        supported:true, current:()=>current,
        async set(name, rules, signal) {
            calls.push({ name, rules, signal });
            if (!accept) return false;
            current={ name, count:1, books:1, enabled:0, disabled:1, at:'2027-01-01T00:00:00Z',
                switches:[{ world:'模拟书',uid:'0',enabled:false }] };
            return true;
        },
        async revoke() { current=null; },
    });
    assert.equal(get('apply'),undefined);
    const rename=value=>{get('name').value=value;get('name').oninput();};
    rename('草稿');
    await get('scan-set').onclick();
    assert.equal(calls[0].name,'草稿');
    assert.equal(calls[0].rules.find(r=>r.uid==='0').enabled,false);
    assert.equal(calls[0].signal.aborted,false);
    assert.match(get('scan-current').textContent,/草稿.*1 本.*开 0，关 1/);
    assert.match(get('scan-details').all().map(n=>n.textContent).join('\n'),/模拟书.*#0 关/);
    assert.equal(writes.length,0);
    rename('新组合');
    await get('scan-to-draft').onclick();
    assert.equal(get('name').value,'草稿');
    assert.equal(writes.length,0);
    rename('新组合');
    accept=false;
    await get('scan-set').onclick();
    assert.match(get('notice').textContent,/取消/);
    await get('trial').onclick();
    await get('suspend').onclick();
    assert.equal(writes.at(-1).suspended,true);
    assert.match(get('scan-current').textContent,/草稿/);
    assert.equal(calls.length,2);
    accept=true;
    await get('scan-set').onclick();
    assert.match(get('scan-current').textContent,/新组合/);
    await get('scan-revoke').onclick();
    assert.equal(current,null);
    assert.equal(get('scan-revoke'),undefined);
    assert.equal(writes.length,2);
    close();
    assert.equal(calls[0].signal.aborted,true);
});

test('世界书生成界面 · 无接口、宿主不支持或只有全局开关时不能授权，阅读仍可用', async () => {
    for (const scan of [undefined,{supported:false},{supported:true,current:()=>null}]) {
        const {get,close}=await mount(scan,[]);
        assert.ok(get('trial') && !get('trial').disabled);
        if (scan?.supported) assert.equal(get('scan-set').disabled,true);
        else assert.equal(get('scan-set'),undefined);
        close();
    }
});
