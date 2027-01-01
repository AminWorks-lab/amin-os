import assert from 'node:assert/strict';
import test from 'node:test';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { emptyRecord } from '../core/storage.js';
import { selection } from '../host/selection.js';
import { emptyGraph, apply, encode } from '../services/progress/model.js';
import * as map from '../apps/map/model.js';

const source = 'amin.map', target = 'amin.scene';
async function room(t, { enabled = true, saved = true, picker = true, permission = true } = {}) {
    const life = new AbortController(), key = '本聊天', chat = [{ mes: '出发' }];
    t.after(() => life.abort());
    const scope = { key, label: key, context: () => ({ chat }), assertActive() {} };
    const record = { ...emptyRecord(key), revision: 1, token: 'first' };
    record.apps[source] = { instance: 'm', enabled };
    record.apps[target] = { instance: 's', enabled: true };
    const value = map.empty();
    value.maps.push(map.sheet('a', '城'));
    value.maps[0].nodes.push(map.point('p', '客栈', 1, 1));
    const models = new Map([[source, { ...map, schema: 1 }]]);
    const ticket = selection(scope);
    const graph = apply(emptyGraph(key), ticket.tokens, source, models, { type: 'edit', head: -1, value });
    const { meta, raw } = encode(graph, key, models);
    if (saved) record.progress = meta;
    const h = { chat, record, reads: 0, prompts: 0, answer: () => [0], drafts: new Map(), ticket };
    const storage = {
        async load() { return structuredClone(record); },
        async rawProgress() { h.reads++; return saved ? raw : undefined; },
        async commit() { assert.fail('只读选点不能写入'); },
    };
    const directory = createDirectory(catalog.map(pkg => {
        if (pkg.manifest.id !== target) return pkg;
        return {
            manifest: { ...pkg.manifest, stores: ['chat'], locationPicker: picker, permissions: permission ? ['references'] : [] },
            load: async () => ({ activate: sdk => ({ mount() { h.refs = sdk.references; } }) }),
        };
    }), contracts);
    h.session = await openSession({ scope, directory, contracts, storage, signal: life.signal,
        drafts: h.drafts, changed() {}, report() {}, confirm(req) { h.prompts++; return h.answer(req); } });
    await h.session.mount(target, {});
    return h;
}

test('地图引用接线 · 只向声明选点和引用权限的应用开放，未启用或未保存地图不可读', async t => {
    assert.deepEqual(catalog.filter(p => p.manifest.locationSource).map(p => p.manifest.id), [source]);
    assert.deepEqual(catalog.filter(p => p.manifest.locationPicker).map(p => p.manifest.id), [target]);
    assert.ok(catalog.find(p => p.manifest.id === target).manifest.permissions.includes('references'));
    for (const opts of [{ picker: false }, { permission: false }]) {
        const h = await room(t, opts);
        assert.equal(h.refs?.pickLocation, undefined);
    }
    for (const opts of [{ enabled: false }, { saved: false }]) {
        const h = await room(t, opts);
        assert.equal(h.refs.canPickLocation(), false);
        await assert.rejects(h.refs.pickLocation(), { code: 'UNAVAILABLE' });
        assert.equal(h.reads + h.prompts, 0);
    }
});

test('地图引用接线 · 只读本候选保存值，无需启动地图；新增地图草稿阻止继续使用', async t => {
    const h = await room(t);
    assert.equal(h.refs.canPickLocation(), true);
    const result = await h.refs.pickLocation();
    assert.equal(result.name, '客栈');
    assert.equal(result.verify(), true);
    assert.deepEqual(h.session.snapshot().apps.filter(m => m.running).map(m => m.id), [target]);
    h.drafts.set(source, { instance: 'm', memory: { draft: { dirty: true, entries: { [h.ticket.key]: {} } } } });
    assert.throws(result.verify, { code: 'DIRTY' });
    await assert.rejects(h.refs.pickLocation(), { code: 'DIRTY' });
    assert.equal(h.prompts, 1);
});

test('地图引用接线 · 选择过程中换候选、跨窗口停用或覆盖地图均丢弃选择', async t => {
    for (const mutate of [
        h => { h.chat[0].mes = '新候选'; },
        h => { h.record.apps[source].enabled = false; },
        h => { h.record.apps[source].instance = 'replacement'; },
        h => { h.record.progress.digest = 'f'.repeat(64); },
    ]) {
        const h = await room(t);
        h.answer = () => { mutate(h); return [0]; };
        await assert.rejects(h.refs.pickLocation(), { code: 'EXPIRED' });
        assert.equal(h.prompts, 1);
    }
});

test('地图引用接线 · 在首次异步读取前绑定候选，调用方关闭后旧引用失效', async t => {
    const h = await room(t), caller = new AbortController();
    const result = await h.refs.pickLocation({ signal: caller.signal });
    caller.abort();
    assert.throws(result.verify, { code: 'EXPIRED' });
    const pending = h.refs.pickLocation();
    h.chat[0].mes = '新候选';
    await assert.rejects(pending, { code: 'EXPIRED' });
    assert.equal(h.prompts, 1);
});
