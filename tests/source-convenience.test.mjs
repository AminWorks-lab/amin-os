import assert from 'node:assert/strict';
import test from 'node:test';
import { mountEditor } from '../apps/copies/index.js';
import { validate } from '../apps/copies/model.js';
import { ruleFor } from '../apps/copies/rules.js';
import { activate } from '../apps/worldbooks/index.js';
import { empty } from '../apps/worldbooks/model.js';
import { createWorldbooks } from '../host/worldbooks.js';

const dom = await import('jsdom').catch(e => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; });
const ui = dom ? test : test.skip;

test('世界书管理 · 群聊同名卡内书在选择前即可区分', async () => {
    const members = ['one.png','two.png'];
    const ctx = {
        aminPreview:true, groupId:1, groups:[{id:1,members}],
        characters:members.map(avatar=>({name:'同名角色',avatar,data:{
            character_book:{name:'同名书',entries:[{uid:0,comment:'同名条目',content:avatar}]},
        }})),
    };
    const host = createWorldbooks({context:()=>ctx,assertActive(){},signal:new AbortController().signal});
    const { books } = await host.list();
    assert.deepEqual(books.map(b=>b.sources),members.map(name=>['卡内 · 同名角色 · '+name]));
    for (const [i, book] of books.entries()) {
        assert.equal((await host.read(book.key)).rows[0].text,members[i]);
    }
});

function page(t, app) {
    const win = new dom.JSDOM('<main></main>').window;
    const ctrl = new AbortController(), root = win.document.querySelector('main');
    t.after(() => { ctrl.abort(); win.close(); });
    const get = id => root.querySelector('[data-testid="' + app + '-' + id + '"]');
    const click = id => get(id).onclick();
    const input = (id, value) => { get(id).value = value; get(id).oninput(); };
    const select = (id, value) => { get(id).value = value; return get(id).onchange(); };
    return { win, root, get, click, input, select, ctrl };
}

function copies(t, panelRole, overrides = {}) {
    const p = page(t, 'copies');
    const calls = [], errors = [], value = { items:[] };
    const originals = ['A','B'].flatMap(key => Array.from({length:23}, (_,i) => ({
        id:key+i, kind:'world', title:'同名', source:key+' · '+i, text:'职业：'+(i % 2 ? '船员' : '向导'),
    })));
    let seq = 0;
    mountEditor(p.root,{
        value, panelRole, signal:p.ctrl.signal, change() {}, newId:()=>'local-'+(++seq),
        confirm:async()=>true, notice:(msg, error)=>{ if(error) errors.push(msg); },
        host:{
            listSourceBooks:async()=>['A','B'].map(key => ({key, name:key})),
            async listSources(kind,ids,key) {
                calls.push({kind,ids,key});
                if (kind === 'character') return [{kind,id:'avatar',source:'a.png',title:'人物',text:'职业：工人'}];
                return originals.filter(r => ids ? ids.includes(r.id) : r.id.startsWith(key));
            },
        },
        ...overrides,
    });
    return {...p, value, errors, calls, originals};
}

ui('面板直达只在主动选择后读取，切换人物和世界保留编辑与同名定位', async t => {
    const {get,click,input,select,value,calls,errors} = copies(t,'character');
    assert.equal(get('view-character').getAttribute('aria-pressed'),'true');
    assert.deepEqual(calls,[]);
    await click('panel-card');
    await click('source-0');
    assert.equal(value.items[0].kind,'character');
    assert.ok(value.items[0].sheet);
    await click('view-world');
    await click('new-panel-world');
    input('title-1','人物');
    assert.equal(get('card-0').hidden,true);
    assert.equal(ruleFor(value.items[1]).enabled,false);
    await click('view-character');
    await click('view-world');
    assert.equal(get('title-1').value,'人物');
    await click('view-all');
    get('card-0').open = false;
    select('switch',value.items[0].id);
    assert.equal(get('card-0').open,true);
    assert.equal(validate(value),true);
    assert.deepEqual(errors,[]);
});

ui('面板重绘保留当前分类和展开项，新窗口不沿用上次的分类', async t => {
    const { root, ctrl, get, click, value, input } = copies(t, 'character');
    await click('new-panel-character');
    input('title-0', '小雨');
    await click('view-world');
    await click('new-panel-world');
    input('title-1', '车站');
    const reopen = signal => {
        root.replaceChildren();
        return mountEditor(root, { value:structuredClone(value), signal, change() {}, newId:()=>'new' });
    };
    const stop = reopen(ctrl.signal);
    assert.equal(get('view-world').getAttribute('aria-pressed'), 'true');
    assert.equal(get('card-0').hidden, true);
    assert.equal(get('card-1').open, true);
    stop();
    const fresh = reopen(new AbortController().signal);
    assert.equal(get('view-all').getAttribute('aria-pressed'), 'true');
    assert.equal(get('card-0').hidden, false);
    fresh();
});

for (const role of ['character','world']) ui('世界书批量创建分区 · '+role+' · 跨页筛选、取消匹配与跨书保留',async t=>{
    const {get,click,input,select,value,calls,errors} = copies(t,role);
    await click('panel-book-'+role);
    await select('book-select','A');
    await click('pick-all');
    input('filter','船员');
    await click('pick-remove');
    assert.match(get('pick-count').textContent,/已选 12/);
    await select('book-select','B');
    assert.equal(get('filter').value,'');
    get('pick-source-0').click();
    await select('book-select','A');
    assert.equal(get('filter').value,'船员');
    assert.match(get('pick-count').textContent,/筛掉 13/);
    await click('batch');
    assert.deepEqual(errors,[]);
    assert.equal(value.items.length,13);
    assert.equal(calls.at(-1).ids.length,13);
    assert.equal(new Set(value.items.map(item => item.origin.id)).size,13);
    for (const item of value.items) {
        assert.equal(item.kind,'world');
        assert.ok(item.sheet);
        assert.equal(ruleFor(item).role,role);
        assert.equal(ruleFor(item).enabled,false);
    }
    assert.equal(validate(value),true);
    await click('panel-book-'+role);
    await select('book-select','A');
    assert.equal(get('source-0').disabled,true);
    assert.equal(get('pick-source-0'),null);
    await click('existing-0');
    assert.equal(get('card-0').open,true);
});

ui('面板批量导入在候选离开或选择变更时拒绝旧确认',async t=>{
    for (const leave of [false,true]) {
        let finish;
        const {get,click,select,value,ctrl} = copies(t,'character',{confirm:()=>new Promise(r=>{finish=r;})});
        await click('panel-book-character');
        await select('book-select','A');
        get('pick-source-0').click();
        const wait = click('batch');
        if (leave) ctrl.abort();
        else await click('pick-clear');
        finish(true);
        await wait;
        assert.deepEqual(value.items,[]);
    }
});

ui('切回原入口保留勾选，取消更换用途时不重复读取或清空', async t=>{
    const { get, click, select, calls } = copies(t,'character',{confirm:async()=>false});
    await click('panel-book-character');
    await select('book-select','A');
    get('pick-source-0').click();
    await click('view-world');
    await click('panel-book-world');
    await click('view-character');
    await click('panel-book-character');
    assert.equal(calls.length,1);
    assert.equal(get('pick-source-0').checked,true);
});

ui('世界书管理按书恢复筛选，复制仅含勾选项，同名替换不沿用旧状态',async t=>{
    const {root,get,click,input,ctrl,win} = page(t,'worldbooks');
    const copied = [], scratch = {};
    Object.defineProperty(win.navigator,'clipboard',{value:{writeText:async text=>copied.push(text)}});
    let version = 'one';
    const app = activate({
        scratch, signal:ctrl.signal, assertActive(){ctrl.signal.throwIfAborted();},
        store:{read:()=>({value:empty(),version:1}),write:()=>assert.fail()},
        host:{worldbooks:{
            list:async()=>({books:['A','B'].map(key=>({key,name:key,sources:[]}))}),
            read:async key=>({key,id:key+version,name:key,global:false,rows:['甲','乙'].map((text,i)=>({
                text, title:'同名', uid:String(i), enabled:true, keys:'',
            }))}),
        }},
    });
    t.after(()=>app.dispose());
    app.mount(root);
    await new Promise(resolve=>setImmediate(resolve));
    const open = async key => { get('book').value=key; await click('open'); };
    await open('A');
    await click('pick');
    input('query','乙');
    await click('unpick-matched');
    await open('B');
    assert.equal(get('query').value,'');
    await open('A');
    assert.equal(get('query').value,'乙');
    assert.match(get('count').textContent,/筛掉 1/);
    const preview=get('picked-preview');
    preview.open=true;
    preview.ontoggle();
    assert.deepEqual(copied,[]);
    await click('copy-picked');
    assert.deepEqual(copied,['#0 同名\n甲']);
    await click('reset-filter');
    assert.equal(get('pick-0').checked,true);
    input('query','甲');
    version='two';
    await open('A');
    assert.equal(get('query').value,'');
    assert.equal(get('picked-preview'),null);
    assert.match(get('count').textContent,/标识已变化/);
});
