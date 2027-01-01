import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorldbooks } from '../host/worldbooks.js';
import { manager, editBook, share, parseShare, rules, filterRows, shelfProfiles, updateShelf, readingList } from '../apps/worldbooks/model.js';
import { activate } from '../apps/worldbooks/index.js';

const key = JSON.stringify(['file', '旅行']);
const combo = { name: '昼', books: [{ name: '旅行', key, id: 'stable', global: true,
    entries: [{ uid: '0', enabled: false }, { uid: '1', enabled: true }] }] };
function room({shelf,username='甲',avatar='a.png',chat='1'}={}) {
    const life = new AbortController();
    const state = { calls: 0, confirmations: [], agree: true };
    const control = enabled => ({ enabled, revision: 'v1', operation: null });
    const book = { id: 'stable', name: '旅行', global: control(false), entries: {
        0: { ...control(true), uid: 0, comment: '灯塔', key: ['港口'], content: '白色的灯塔' },
        1: { ...control(false), uid: 1, comment: '夜班', content: '末班车' },
    } };
    const store = {
        version: 0, value: null,
        read() { return { value: structuredClone(this.value), version: this.version }; },
        async write(value, version) {
            if (version !== this.version || state.failSave) throw Error('保存冲突');
            this.value = structuredClone(value);
            return { version: ++this.version };
        },
    };
    const api = {
        async read() { return structuredClone(book); },
        async compareAndSet(changes) {
            state.calls++;
            assert.ok(store.value.log[0].detail.includes('待核对'));
            state.beforeWrite?.();
            const target = change => change.uid === null ? book.global : book.entries[change.uid];
            if (changes.some(c => c.id !== book.id || target(c).revision !== c.revision)) return false;
            for (const c of changes) Object.assign(target(c), { enabled: c.after, revision: c.revision + 'x', operation: c.operation });
            state.afterWrite?.();
            return true;
        },
    };
    const ctx = { aminPreview: true, worldNames: ['旅行', '城堡', '其他'], characterId: 0,
        characters: [{ avatar: 'a.png', name: '小明', data: { extensions: { world: '旅行' } } }],
        worldInfoSettings: { world_info: { globalSelect: ['城堡'], charLore: [{ name: 'a', extraBooks: ['城堡'] }] } },
        chatMetadata: { world_info: '旅行' }, aminWorldbookTransactionsV1: api,
        readPreviewWorld: async () => structuredClone(book), loadWorldInfo() { assert.fail('禁止调用会自动保存的加载器'); },
    };
    const runtime = { assertActive: () => life.signal.throwIfAborted(), signal: life.signal, store, scratch: {} };
    ctx.characters[0].avatar=avatar;
    const host = createWorldbooks({ ...runtime, scope: { label: '甲',
        key:JSON.stringify([['user',username],'character',avatar,chat,'identity-'+chat]) }, context: () => ctx,
        shelfStorage:()=>({getItem:key=>shelf.get(key)??null,setItem:(key,value)=>shelf.set(key,value),removeItem:key=>shelf.delete(key)}),
        confirm: async dialog => { state.confirmations.push(dialog); state.onConfirm?.(); return state.agree; } });
    runtime.host = { worldbooks: host };
    return { life, ctx, state, book, host, runtime, store, model: manager(runtime) };
}

test('不完整宿主采用只读视图，区分绑定、全局、其他，按关键词和正文筛选', async () => {
    const { ctx, host, model, state } = room();
    delete ctx.aminWorldbookTransactionsV1.compareAndSet;
    const list = await host.list();
    assert.equal(list.writable, false);
    assert.deepEqual(list.books.map(b => b.name), ['旅行', '城堡', '其他']);
    assert.deepEqual(list.books[0].sources, ['聊天', '角色 · 小明']);
    assert.deepEqual(list.books[1].sources, ['附加 · 小明']);
    assert.equal(list.books[1].global, true);
    const file = await host.read(key);
    assert.equal(filterRows(file.rows, '港口', 'on')[0].uid, '0');
    assert.equal(filterRows(file.rows, '末班车', 'off')[0].uid, '1');
    const changes = await host.preview(rules(parseShare(share(combo))));
    assert.match(changes[0], /全局启用.*关 → 开/);
    assert.match(changes[1], /灯塔.*开 → 关/);
    await assert.rejects(model.change(combo), /只读/);
    assert.equal(state.calls, 0);
});

test('角色组合只共享本机同账号和头像文件，跨聊需显式取用，群聊或换角不可读写',async()=>{
    const shelf=new Map();
    const a=room({shelf}),b=room({shelf,chat:'2'});
    const item=structuredClone(combo);item.books[0].picked=['1'];
    const raw=updateShelf(null,item);
    a.host.writeShelf(null,raw);
    assert.doesNotMatch(raw,/stable|picked|operation|灯塔|held|paused/);
    assert.deepEqual(shelfProfiles(b.host.readShelf()),[parseShare(share(item))]);
    assert.deepEqual(b.model.snapshot().profiles,[]);
    assert.equal(b.state.calls,0);
    assert.equal(room({shelf,username:'乙'}).host.readShelf(),null);
    assert.equal(room({shelf,avatar:'other.png'}).host.readShelf(),null);
    assert.throws(()=>b.host.writeShelf(null,raw),/重新读取/);
    a.ctx.groupId=0;
    assert.throws(()=>a.host.readShelf(),/单聊/);
    a.ctx.groupId=null;a.ctx.characters[0].avatar='new.png';
    assert.throws(()=>a.host.writeShelf(raw,null),/单聊/);
    b.host.writeShelf(raw,updateShelf(raw,item,true));
    assert.equal(shelf.size,0);
});

test('只读宿主清单保留原件，暂停、改用临时和撤销后恢复固定清单',async()=>{
    const {ctx,host,state,model,runtime}=room();
    delete ctx.aminWorldbookTransactionsV1;
    const book=await host.read(key),plan=parseShare(share(combo));
    const project=()=>readingList(model.snapshot(),book);
    await model.trial(plan);
    assert.deepEqual(project().rows.map(r=>r.enabled),[false,true]);
    assert.equal(project().global,true);
    await model.suspend();assert.equal(project(),null);
    await model.suspend();await model.promote();
    plan.books[0].entries=[{uid:'missing',enabled:false}];
    await model.trial(plan);
    assert.equal(project().missing,1);
    assert.deepEqual(project().rows.map(r=>r.enabled),[true,false]);
    await model.withdraw();
    assert.deepEqual(readingList(manager(runtime).snapshot(),book).rows.map(r=>r.enabled),[false,true]);
    await model.withdraw();
    assert.equal(project(),null);
    assert.deepEqual(await host.read(key),book);assert.equal(state.calls,0);
    assert.doesNotMatch(JSON.stringify(model.snapshot()),/灯塔|末班车/);
});

test('改回相同值、无回执或缺失事务接口不能转为永久，清除本地记录不回写',async()=>{
    const {ctx,model,book,state}=room();
    await model.change(combo);
    book.entries[0].revision='outer';
    await assert.rejects(model.keep(1),/变化/);
    delete ctx.aminWorldbookTransactionsV1;
    await assert.rejects(model.keep(0),/不能转为永久/);
    assert.equal(model.snapshot().held.length,3);
    await model.forget(1);assert.equal(model.snapshot().held.length,2);
    assert.equal(state.calls,1);
    const other=room();
    other.state.afterWrite=()=>{other.book.global.operation=null;};
    await assert.rejects(other.model.change(combo),/读回/);
    await assert.rejects(other.model.keep(1),/不能转为永久/);
});

test('群聊只列实际成员绑定，不继承单聊写权限，内嵌书不写回', async () => {
    const { ctx, host, model } = room();
    ctx.groupId = 0;
    ctx.groups = [{ id: 0, members: ['b.png'] }];
    ctx.characters.push({ avatar: 'b.png', name: '乙', data: { character_book: {
        name: '旅行', entries: [{ id: 1, content: '卡内' }],
    } } });
    const list = await host.list();
    assert.equal(list.writable, false);
    assert.deepEqual(list.books[0].sources, ['聊天']);
    const card = await host.read(list.books.find(b => b.embedded).key);
    assert.equal(card.rows[0].text, '卡内');
    assert.throws(() => editBook(combo, card, true, []), /卡内/);
    await assert.rejects(model.change(combo), /只读/);
});

test('批量、整书、保持、仅选中、勾选保存和无授权组合副本', async () => {
    const a = room(), b = room();
    const book = await a.host.read(key);
    const value = structuredClone(combo);
    const picked = new Set(['0']);
    value.books = editBook(value, book, null, picked, 'only');
    assert.deepEqual(rules(value).map(r => r.enabled), [true, false]);
    value.books = editBook(value, book, null, picked, null);
    assert.equal(rules(value).length, 1);
    await a.model.save(value);
    assert.deepEqual(manager(a.runtime).snapshot().profiles[0].books[0].picked, ['0']);
    assert.equal(b.model.snapshot().profiles.length, 0);
    const portable = share(value);
    assert.doesNotMatch(portable, /stable|picked|operation|灯塔/);
    const imported = parseShare(portable);
    await b.model.save(imported);
    assert.equal(b.state.calls, 0);
    assert.throws(() => share({ name: '甲', books: [...value.books, ...value.books] }));
    assert.throws(() => parseShare('{"format":"unknown"}'));
});

test('取消、确认中变化、版本竞争及日志写入失败都不会覆盖原件', async () => {
    const { model, state, book, store } = room();
    state.agree = false;
    assert.match(await model.change(combo), /取消/);
    assert.match(state.confirmations[0].preview, /灯塔.*开 → 关/);
    assert.equal(store.version, 0);
    state.agree = true;
    state.onConfirm = () => { book.entries[0].revision = 'edited'; };
    await assert.rejects(model.change(combo), /变化/);
    state.failSave = true;
    await assert.rejects(model.change(combo), /保存冲突/);
    assert.equal(state.calls, 0);
    state.failSave = false;
    state.beforeWrite = () => { book.entries[0].revision = 'new'; };
    await assert.rejects(model.change(combo), /写入未确认/);
    assert.equal(book.global.enabled, false);
    assert.equal(model.snapshot().held.length, 3);
});

test('暂停不写原件，逐项永久保留，撤回跳过外部手改与再改回相同值', async () => {
    const { model, state, book } = room();
    await model.pause();
    await assert.rejects(model.change(combo), /暂停/);
    await model.pause();
    assert.equal(state.calls, 0);
    assert.match(await model.change(combo), /读回 3/);
    await model.keep(0);
    book.entries[0].revision = 'other';
    book.entries[0].operation = null;
    await model.pause();
    assert.match(await model.change(null), /读回 1 项，跳过 1/);
    assert.equal(book.global.enabled, true);
    assert.equal(book.entries[0].enabled, false);
    assert.equal(book.entries[1].enabled, false);
    assert.equal(model.snapshot().held.length, 0);
});

test('写后读回不一致保留待核对日志，重开后仅撤回有本次凭证的条目', async () => {
    const { model, state, book, runtime } = room();
    state.afterWrite = () => { book.entries[1].operation = 'external'; };
    await assert.rejects(model.change(combo), /读回不一致/);
    assert.equal(model.snapshot().held.length, 3);
    const reopened = manager(runtime);
    assert.match(await reopened.change(null), /读回 2 项，跳过 1/);
    assert.equal(book.entries[1].enabled, true);
    assert.equal(book.global.enabled, false);
});

test('跨聊天、关闭预览、外部同名换书和并行操作不会重复写入', async () => {
    const { model, state, book, life } = room();
    const view = new AbortController();
    state.onConfirm = () => view.abort();
    await assert.rejects(model.change(combo, view.signal));
    book.id = 'replacement';
    await assert.rejects(model.change(combo), /变化/);
    book.id = 'stable';
    state.onConfirm = () => life.abort();
    const first = model.change(combo);
    await assert.rejects(model.change(combo), /等待/);
    await assert.rejects(first);
    assert.equal(state.calls, 0);
});

test('写后聊天切换只保留原聊天待核对记录，无法在另一个聊天恢复', async () => {
    const a = room(), b = room();
    a.state.afterWrite = () => a.life.abort();
    await assert.rejects(a.model.change(combo));
    assert.equal(a.store.value.held.length, 3);
    await assert.rejects(b.model.change(null), /尚未指定/);
    assert.equal(b.state.calls, 0);
});

test('只读页面打开、筛选、批量选择后保存，重开勾选仍在', async () => {
    const shelf=new Map();
    const { ctx, runtime, store } = room({shelf});
    delete ctx.aminWorldbookTransactionsV1;
    const ids = new Map();
    const doc = { defaultView: { confirm: () => true }, createElement(tag) {
        return { tag, ownerDocument: doc, dataset: {}, style: {}, value: '', options: [], classList: { add() {}, remove() {} },
            append(child) { if (child.dataset.testid) ids.set(child.dataset.testid, child); this.options.push(child); },
            replaceChildren() { this.options = []; }, remove() {}, setAttribute() {} };
    } };
    const get = id => ids.get('worldbooks-' + id);
    const root = doc.createElement('div');
    const app = activate(runtime);
    const open = async () => {
        app.mount(root);
        await new Promise(resolve => setImmediate(resolve));
        get('book').value = key;
        get('filter').value = 'all';
        await get('open').onclick();
    };
    await open();
    get('pick-0').checked = true;
    await get('pick-0').onchange();
    get('query').value = '末班';
    get('query').oninput();
    assert.match(get('count').textContent, /筛掉 1/);
    await get('all-only').onclick();
    await get('save').onclick();
    assert.deepEqual(store.value.profiles[0].books[0].entries.map(e => e.enabled), [true, false]);
    await get('save-shelf').onclick();
    assert.equal(shelf.size,1);
    await get('trial').onclick();
    assert.match(get('excerpt').value,/灯塔/);
    assert.doesNotMatch(get('excerpt').value,/末班车/);
    await get('promote').onclick();
    assert.equal(store.value.local.name,'常用组合');
    await get('new').onclick();await get('read-shelf').onclick();await get('take-0').onclick();
    assert.equal(runtime.scratch.draft.value.name,'常用组合');
    assert.equal(runtime.scratch.draft.value.books[0].picked,undefined);
    delete runtime.scratch.draft;
    await open();
    assert.equal(get('pick-0').checked, true);
    assert.equal(get('apply'), undefined);
    app.dispose();
});
