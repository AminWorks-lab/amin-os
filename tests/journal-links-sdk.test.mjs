import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { emptyRecord } from '../core/storage.js';
import { selection } from '../host/selection.js';
import { apply, emptyGraph, encode } from '../services/progress/model.js';
import { createDialog } from '../ui/dialog.js';
import { createShell } from '../ui/shell.js';
import * as characters from '../apps/characters/model.js';
import * as inventory from '../apps/inventory/model.js';
import * as scene from '../apps/scene/model.js';
import * as journal from '../apps/journal/model.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const run = (name, body) => test('档案关联 · ' + name, { skip: !dom }, body);
const cards = 'amin.characters', places = 'amin.scene', bag = 'amin.inventory', book = 'amin.journal';
const sources = { [cards]: characters, [places]: scene, [bag]: inventory, [book]: journal };
const links = [
    { kind: 'person', id: 'second', label: '小夏' },
    { kind: 'place', id: 'same', label: '渡口' },
    { kind: 'item', id: 'same', label: '小夏 · 包' },
];
const record = { recordId: 'entry' };

async function room(t, { disabled, stored = links, floor, deny, desktop = false } = {}) {
    const { window } = new dom.JSDOM('<main></main>', { pretendToBeVisual: desktop }), life = new AbortController();
    t.after(() => { life.abort(); window.close(); });
    const key = '甲', chat = [{ mes: '出发' }, { mes: '抵达' }];
    const scope = { key, label: key, context: () => ({ chat }), assertActive() {} };
    const disk = { ...emptyRecord(key), token: 'initial', revision: 1 };
    const h = { chat, disk, life, requests: [], routes: [], drafts: new Map(), editors: new Map(),
        root: () => window.document.createElement('main'), answer: () => false };
    const directory = createDirectory(catalog.map(pkg => {
        const { manifest: m } = pkg;
        if (!sources[m.id]) return pkg;
        disk.apps[m.id] = { instance: m.id + '-first', enabled: disabled !== m.id };
        if (desktop) return pkg;
        const manifest = m.id !== deny ? m : { ...m, permissions: m.permissions.filter(p => p !== 'references') };
        return { ...pkg, manifest, load: async () => ({ mountEditor: (_, opts) => { h.editors.set(m.id, opts); } }) };
    }), contracts);
    const models = new Map(Object.entries(sources).map(([id, model]) => [id, { ...model, schema: 1 }]));
    const values = {
        [cards]: { people: [characters.person('first', '小夏'),
            { ...characters.person('second', '小夏'), identity: '私密人物身份' }, characters.person('third', '未选人')] },
        [places]: { ...scene.empty(), places: [{ ...scene.place('same', '渡口'), description: '私密场景' }] },
        [bag]: { ...inventory.empty(), items: [{ id: 'same', owner: '小夏', name: '包', mode: 'reusable',
            charges: 0, action: '私密动作', slot: '', layer: '', appearance: '', quantity: 1, worn: false,
            locked: false, condition: '', damage: '' }] },
        [book]: { ...journal.empty(), records: [{ ...journal.record('entry', 'task'), links: stored }] },
    };
    let graph = emptyGraph(key);
    h.ticket = selection(scope);
    for (const [id, value] of Object.entries(values)) graph = apply(graph, h.ticket.tokens, id, models,
        { type: 'edit', value, head: graph.changes.length - 1 });
    const { meta, raw } = encode(graph, key, models);
    disk.progress = meta;
    const storage = { async load() { return structuredClone(disk); }, async rawProgress() { return raw; },
        async commit() { assert.fail('选择与定位不能写入进度'); } };
    if (desktop) {
        const shell = createShell({ document: window.document, directory });
        const shadow = window.document.getElementById('amin-platform').shadowRoot;
        t.after(() => shell.dispose());
        const session = await openSession({ scope, directory, contracts, storage, signal: life.signal, drafts: h.drafts,
            changed: shell.changed, report: shell.report, confirm: shell.confirm, openApp: shell.openApp });
        shell.setScope(scope, session, life.signal);
        return { shell, get: id => shadow.querySelector('[data-testid="' + id + '"]'), shadow, drafts: h.drafts };
    }
    h.session = await openSession({ scope, directory, contracts, storage, signal: life.signal, drafts: h.drafts,
        changed() {}, report() {}, confirm(request) { h.requests.push(request); return h.answer(request); },
        async openApp(id, opts) {
            opts.linkTicket.check();
            h.routes.push({ id, opts });
            h.close();
            h.transition?.();
            h.closeTarget = await h.session.mount(id, h.root(), opts);
        } });
    h.mount = async () => {
        h.close = await h.session.mount(book, h.root(), { floor });
        h.refs = h.editors.get(book).references;
    };
    await h.mount();
    return h;
}

run('真实桌面和应用重复往返，定位同名人、地点和物品后仍可再次定位', async t => {
    const { shell, get, shadow } = await room(t, { desktop: true });
    for (const [index, id, value] of [[0, 'characters-identity', '私密人物身份'],
        [1, 'scene-description', '私密场景'], [2, 'inventory-focus'], [0, 'characters-identity', '私密人物身份']]) {
        await shell.openApp(book);
        const button = get('journal-link-open-' + index);
        assert.ok(button, shadow.textContent.slice(-300));
        await button.onclick();
        const field = get(id);
        assert.ok(field, shadow.textContent.slice(-300));
        if (value) assert.equal(field.value, value);
        await get('return-source').onclick();
        assert.ok(get('journal-focus'), '从关联直接返回原本的私人档案');
        assert.ok(get('journal-link-open-' + index));
    }
    await shell.openApp(book, { focusId: 'entry' });
    assert.equal(get('journal-focus'), null, '普通定位不会变相开放工具分享');
    await shell.openApp(cards);
    await shell.openApp(book, { journalOrigin: { check() {} } });
    assert.equal(get('journal-focus'), null, '伪造的返回入口不会定位私人记录');
});

run('桌面实际勾选多个来源后仅修改档案草稿，返回仍保留选择', async t => {
    const { shell, get, shadow, drafts } = await room(t, { desktop: true, stored: [] });
    await shell.openApp(book);
    const task = get('journal-links-pick').onclick();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(get('consent-choices'), shadow.textContent.slice(-300));
    for (const i of [1, 3, 4]) get('consent-choice-' + i).click();
    get('consent-yes').click();
    await task;
    assert.equal(get('journal-link-open-0'), null);
    const draft = Object.values(drafts.get(book).memory.draft.entries)[0];
    assert.deepEqual(draft.value.records[0].links, links);
    await shell.openApp(cards);
    await shell.openApp(book);
    for (const [index, link] of links.entries()) assert.ok(get('journal-link-' + index).textContent.includes(link.label));
});

run('按稳定编号跨类别多选，同名可区分，只交付勾选的三字段', async t => {
    const h = await room(t);
    h.answer = request => {
        assert.doesNotMatch(JSON.stringify(request), /私密/);
        assert.deepEqual(request.choices.map(row => row.title), ['小夏', '小夏', '未选人', '渡口', '小夏 · 包']);
        assert.match(request.choices[1].text, /second/);
        return [1, 3, 4];
    };
    const result = await h.refs.pickLinks();
    result.verify();
    assert.deepEqual(result.links, links);
    assert.equal(h.editors.get(book).value.records[0].links.length, 3);
    assert.equal(h.drafts.get(book).memory.draft, undefined);
    h.chat[1].mes = '另一候选';
    assert.throws(result.verify, { code: 'EXPIRED' });
});

run('失效条目保留快照，取消不变，全部取消勾选可移除，不能按同名人代替已删除人物', async t => {
    const old = [{ ...links[0], id: 'deleted' }, links[1]];
    const h = await room(t, { disabled: places, stored: old });
    h.answer = request => {
        for (const row of request.choices.slice(0, 2)) {
            assert.equal(row.checked, true);
            assert.match(row.text, /不可用/);
        }
        return [0, 1];
    };
    assert.deepEqual((await h.refs.pickLinks({ current: old })).links, old);
    h.answer = () => false;
    assert.equal(await h.refs.pickLinks({ current: old }), null);
    h.answer = () => [];
    assert.deepEqual((await h.refs.pickLinks({ current: old })).links, []);
    for (const link of old) await assert.rejects(h.refs.openLink(link, record), { code: 'UNAVAILABLE' });
    assert.equal(h.routes.length, 0);
});

run('每次定位核实已保存的档案条目和目标，旧句柄不能重放，地点使用原生定位格式', async t => {
    const h = await room(t);
    await assert.rejects(h.refs.openLink({ ...links[0], id: 'first' }, record), { code: 'DENIED' });
    await assert.rejects(h.refs.openLink(links[0], { recordId: 'missing' }), { code: 'DENIED' });
    for (const [i, id] of [cards, places, bag].entries()) {
        const abort = new AbortController();
        h.transition = () => abort.abort();
        assert.equal(await h.refs.openLink(links[i], { ...record, signal: abort.signal }), true);
        assert.equal(h.editors.get(id).focusId, ['second', 'place:same', 'same'][i]);
        const { opts } = h.routes.at(-1);
        h.closeTarget();
        assert.throws(opts.linkTicket.check, { code: 'EXPIRED' });
        h.editors.delete(id);
        const close = await h.session.mount(id, h.root(), opts);
        assert.equal(h.editors.has(id), false);
        close();
        await h.mount();
    }
});

run('不覆盖两侧编辑，选择只读已保存来源，改名后需确认', async t => {
    const old = { ...links[0], label: '旧名称' };
    const h = await room(t, { stored: [old] });
    for (const id of [book, cards]) {
        const close = id === cards && await h.session.mount(cards, h.root());
        h.editors.get(id).change({ unsaved: true });
        await assert.rejects(h.refs.openLink(old, record), { code: 'DIRTY' });
        h.answer = () => [1];
        assert.deepEqual((await h.refs.pickLinks()).links, [links[0]]);
        assert.ok(h.drafts.get(id).memory.draft);
        h.editors.get(id).change(h.editors.get(id).saved);
        if (close) close();
    }
    h.answer = () => false;
    assert.equal(await h.refs.openLink(old, record), false);
    assert.match(h.requests.at(-1).description, /旧名称.*小夏/);
    h.answer = () => true;
    assert.equal(await h.refs.openLink(old, record), true);
});

run('跨聊天、切候选、撤权、重装、进度恢复或关闭编辑器后拒绝旧选择', async t => {
    for (const change of [h => h.life.abort(), h => h.close(), h => { h.chat[1].mes = '其他候选'; },
        h => { h.disk.apps[bag].enabled = false; }, h => { h.disk.apps[cards].instance = 'second'; },
        h => { h.disk.progress.digest = 'changed'; }, h => { h.disk.token = 'changed'; }]) {
        const h = await room(t);
        h.answer = () => { change(h); return [0]; };
        await assert.rejects(h.refs.pickLinks(), { code: 'EXPIRED' });
    }
    const h = await room(t);
    h.transition = () => { h.disk.apps[cards].instance = 'reinstalled'; };
    assert.equal(await h.refs.openLink(links[0], record), false);
    assert.equal(h.editors.has(cards), false);
});

run('历史、未授权和异常下标不交付关联', async t => {
    const history = await room(t, { floor: { index: 0, assertActive() {} } });
    assert.equal(history.refs?.pickLinks, undefined);
    assert.equal(history.refs?.openLink, undefined);
    assert.equal((await room(t, { deny: book })).refs?.pickLinks, undefined);
    const h = await room(t);
    for (const indices of [[], [-1], [0, 0], [1.5], [99], Array(1), true]) {
        h.answer = () => indices;
        await assert.rejects(h.refs.pickLinks(), { code: 'DENIED' });
    }
});

run('真实确认框可按类别和编号筛选，切换筛选保留勾选，允许清空旧关联', async t => {
    const { window } = new dom.JSDOM('<main></main>');
    t.after(() => window.close());
    const root = window.document.querySelector('main'), dialog = createDialog(root, window.document);
    const options = { title: '关联', description: '选择', linkChoices: true, choices: [
        { title: '<img>', text: 'id1', checked: true, category: '人物' },
        { title: '小夏', text: 'id2', category: '人物' }, { title: '小夏', text: 'id3', category: '地点' },
    ] };
    const result = dialog.confirm(options);
    assert.equal(root.querySelector('img'), null);
    const group = root.querySelector('select'), search = root.querySelector('[type=search]');
    group.value = '地点';
    group.onchange();
    assert.equal(root.querySelectorAll('[type=checkbox]').length, 1);
    root.querySelector('[type=checkbox]').click();
    group.value = '已选';
    group.onchange();
    search.value = 'ID1';
    search.oninput();
    assert.equal(root.querySelectorAll('[type=checkbox]').length, 1);
    root.querySelector('[data-testid=consent-yes]').click();
    assert.deepEqual(await result, [0, 2]);
    const clear = dialog.confirm(options);
    root.querySelector('[type=checkbox]').click();
    root.querySelector('[data-testid=consent-yes]').click();
    assert.deepEqual(await clear, []);
});
