import assert from 'node:assert/strict';
import test from 'node:test';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { emptyRecord } from '../core/storage.js';
import { selection } from '../host/selection.js';
import { emptyGraph, apply, encode } from '../services/progress/model.js';
import * as characters from '../apps/characters/model.js';
import * as scene from '../apps/scene/model.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const run = (name, body) => test('快捷草稿 · ' + name, { skip: !dom }, body);
const cards = 'amin.characters', bag = 'amin.inventory', map = 'amin.map', places = 'amin.scene';

async function room(t, { source = cards, options = {}, deny } = {}) {
    const { window } = new dom.JSDOM('<main></main>'), life = new AbortController();
    t.after(() => { life.abort(); window.close(); });
    const key = '甲', chat = [{ mes: '第一楼' }, { mes: '最后一楼' }];
    const scope = { key, label: key, context: () => ({ chat }), assertActive() {} };
    const record = { ...emptyRecord(key), revision: 1, token: 'first' };
    const h = { life, chat, record, drafts: new Map(), requests: [], opened: [], editors: new Map(),
        root: () => window.document.createElement('main'), answer: () => true };
    const directory = createDirectory(catalog.map(pkg => {
        const { manifest: m } = pkg;
        if (!m.shortcutSource && !m.shortcutTargets) return pkg;
        record.apps[m.id] = { instance: m.id + '-first', enabled: true };
        const manifest = m.id === deny ? { ...m, permissions: m.permissions.filter(p => p !== 'references') } : m;
        return { ...pkg, manifest, load: async () => ({ mountEditor: (_, fields) => { h.editors.set(m.id, fields); } }) };
    }), contracts);
    const ticket = selection(scope);
    const models = new Map([[source, { ...(source === cards ? characters : scene), schema: 1 }]]);
    const value = source === cards ? { people: [
        { ...characters.person('private', '阿敏'), identity: '不共享的背景' }, characters.person('other', '未选人物'),
    ] } : { ...scene.empty(), places: [{ ...scene.place('private', '小镇'), mapId: 'M', nodeId: 'N', people: '未选人物' }] };
    const graph = apply(emptyGraph(key), ticket.tokens, source, models, { type: 'edit', head: -1, value });
    const { meta, raw } = encode(graph, key, models);
    record.progress = meta;
    const storage = { async load() { return structuredClone(record); }, async rawProgress() { return raw; },
        async commit() { assert.fail('草稿操作不应写盘'); } };
    h.session = await openSession({ scope, directory, contracts, storage, signal: life.signal, drafts: h.drafts,
        changed() {}, report() {}, confirm(request) { h.requests.push(request); return h.answer(); },
        async openApp(id, opts) {
            opts.shortcutTicket.check();
            h.opened.push({ id, opts });
            h.close();
            h.transition?.();
            h.closeTarget = await h.session.mount(id, h.root(), opts);
        } });
    h.close = await h.session.mount(source, h.root(), options);
    h.routes = h.editors.get(source).shortcuts;
    return h;
}

run('人物路线按权限列出，确认仅分享已选姓名，原窗口关闭后仅可兑换一次', async t => {
    const h = await room(t);
    assert.deepEqual(h.routes.list('scene'), []);
    assert.deepEqual(h.routes.list('person').map(row => row.id), ['relationship', 'memory', 'plan', 'item', 'account']);
    assert.equal(await h.routes.open('item', 'private'), true);
    assert.deepEqual(h.editors.get(bag).shortcut, { id: 'item', name: '阿敏' });
    assert.equal(h.opened[0].id, bag);
    assert.match(h.requests[0].description, /阿敏/);
    assert.doesNotMatch(JSON.stringify([h.requests, h.opened]), /private|未选人物|不共享/);
    assert.equal([...h.drafts.values()].some(entry => entry.memory.draft), false);
    assert.throws(h.opened[0].opts.shortcutTicket.check, { code: 'EXPIRED' });
    h.closeTarget();
    h.editors.delete(bag);
    const closeReplay = await h.session.mount(bag, h.root(), h.opened[0].opts);
    assert.equal(h.editors.has(bag), false);
    closeReplay();
    const fresh = h.root();
    await h.session.mount(bag, fresh);
    assert.ok(h.editors.has(bag), fresh.textContent);
    assert.equal(h.editors.get(bag).shortcut, undefined);
});

run('地图仅收到所选地点与关联定位标识，不能借此创建人物资料', async t => {
    const h = await room(t, { source: places });
    await assert.rejects(h.routes.open('item', 'private'), { code: 'DENIED' });
    assert.equal(await h.routes.open('travel', 'private'), true);
    assert.match(h.requests[0].description, /小镇.*定位标识/);
    assert.deepEqual(h.editors.get(map).shortcut, { id: 'travel', name: '小镇', mapId: 'M', nodeId: 'N' });
});

run('历史、缺少权限、未保存的来源、伪造请求和取消均不传值', async t => {
    const history = await room(t, { options: { floor: { index: 0, assertActive() {} } } });
    assert.equal(history.routes, undefined);
    assert.equal((await room(t, { deny: cards })).routes, undefined);
    const denied = await room(t, { deny: bag });
    assert.equal(denied.routes.list('person').some(row => row.id === 'item'), false);
    await assert.rejects(denied.routes.open('item', 'private'), { code: 'DENIED' });
    const h = await room(t);
    await assert.rejects(h.routes.open('item', { name: '伪造' }), { code: 'DENIED' });
    await assert.rejects(h.routes.open('item', 'missing'), { code: 'UNAVAILABLE' });
    assert.equal(h.requests.length, 0);
    h.answer = () => false;
    assert.equal(await h.routes.open('item', 'private'), false);
    assert.equal(h.opened.length, 0);
});

run('任意一边有未保存编辑，或用户确认期间另选了人物，保留原草稿', async t => {
    for (const id of [cards, bag]) {
        const h = await room(t);
        if (id === bag) await h.session.mount(bag, h.root());
        h.editors.get(id).change({ unsaved: true });
        await assert.rejects(h.routes.open('item', 'private'), { code: 'DIRTY' });
        assert.ok(h.drafts.get(id).memory.draft);
        assert.equal(h.requests.length, 0);
    }
    const h = await room(t);
    h.answer = () => true;
    await assert.rejects(h.routes.open('item', 'private', () => {
        if (h.requests.length) throw Error('另选了人物');
    }), /另选了人物/);
    assert.equal(h.opened.length, 0);
});

run('确认时及跳转中重新检查候选、聊天、安装实例和其他窗口的授权', async t => {
    for (const change of [h => { h.chat[1].mes = '换候选'; }, h => { h.record.apps[bag].enabled = false; },
        h => { h.record.apps[cards].instance = 'new'; }, h => { h.record.token = 'changed'; }, h => h.life.abort()]) {
        const h = await room(t);
        h.answer = () => { change(h); return true; };
        await assert.rejects(h.routes.open('item', 'private'), { code: /^(EXPIRED|CONFLICT)$/ });
        assert.equal(h.opened.length, 0);
    }
    const h = await room(t);
    h.transition = () => { h.record.apps[cards].enabled = false; };
    assert.equal(await h.routes.open('item', 'private'), false);
    assert.equal(h.editors.has(bag), false);
});
