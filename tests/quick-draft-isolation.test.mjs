import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { emptyRecord, checkCommit } from '../core/storage.js';
import { selection } from '../host/selection.js';
import { emptyGraph, apply, encode, decode, locate, content } from '../services/progress/model.js';
import { quickPanel } from '../ui/quick-actions.js';
import * as scene from '../apps/scene/model.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const owner = 'amin.scene';
const actions = [{ id: 'advance10', owner, label: '推进时间' }];

async function room(t, onCommit = () => {}) {
    const { window } = new dom.JSDOM('<main></main><aside></aside>');
    const life = new AbortController(), drafts = new Map();
    t.after(() => { life.abort(); window.close(); });
    const key = 'test-quick-draft', models = new Map([[owner, { ...scene, schema: 1 }]]);
    const graph = apply(emptyGraph(key), [], owner, models,
        { type: 'edit', head: -1, value: { ...scene.empty(), clock: 500 } });
    const initial = encode(graph, key, models);
    let file = initial.raw, record = { ...emptyRecord(key), revision: 1, token: 'start', progress: initial.meta };
    record.apps[owner] = { instance: owner, enabled: true };
    const storage = {
        async load() { return structuredClone(record); },
        async raw() { return structuredClone(record); },
        async rawProgress() { return file; },
        async commit(before, next, guard, signal, attachment) {
            checkCommit(before, next, record);
            onCommit('before');
            guard();
            if (attachment) file = attachment.raw;
            record = structuredClone(next);
            // Already durable, but the caller has yet to receive the acknowledgement.
            onCommit('after');
        },
    };
    const row = { name: '旅人', mes: '出发', swipe_id: 0, swipes: ['出发', '停留'] };
    const ctx = { chat: [row] };
    const scope = { key, label: '模拟', context: () => ctx, assertActive() { life.signal.throwIfAborted(); } };
    const session = await openSession({ scope, directory: createDirectory(catalog, contracts), contracts,
        storage, drafts, signal: life.signal, confirm: async () => true, report() {}, changed() {},
        committed() {}, async bindServices() { return { host: {} }; } });
    return {
        session, signal: life.signal, main: window.document.querySelector('main'), bar: window.document.querySelector('aside'),
        swipe() { row.swipe_id = 1; row.mes = row.swipes[1]; },
        draft() { return drafts.get(owner)?.memory.draft?.entries?.[selection(scope).key]; },
        clock() {
            const data = decode(key, record.progress, file, models);
            return content(data, locate(data, selection(scope).tokens).head, owner, models.get(owner)).clock;
        },
    };
}

for (const phase of ['before', 'after']) {
    test('快捷推进 · ' + (phase === 'before' ? '写入校验前' : '提交后回执前') + '在楼内新增场景，收起重开保留草稿',
        { skip: !dom }, async t => {
            let added;
            const h = await room(t, when => {
                if (when !== phase) return;
                h.main.querySelector('[data-testid="scene-add"]').click();
                added = structuredClone(h.draft());
            });
            const floor = { index: 0, assertActive() {} };
            const open = () => h.session.mount(owner, h.main, { floor }, h.signal);
            const close = await open();
            const task = h.session.quick(owner, 'advance10', { floor });
            if (phase === 'before') await assert.rejects(task, { code: 'DIRTY' });
            else await task;
            assert.ok(added);
            assert.equal(h.clock(), phase === 'before' ? 500 : 510);
            close();
            const release = await open();
            assert.deepEqual(h.draft(), added);
            assert.match(h.main.textContent, /场景 1/);
            release();
        });
}

for (const reset of [false, true]) {
    test('快捷回执 · ' + (reset ? '卸载清除再安装' : '换候选') + '后重开桌面不显示旧时钟和撤销按钮',
        { skip: !dom }, async t => {
            const h = await room(t);
            const detach = quickPanel(h.bar, h.session, actions);
            await h.bar.querySelector('[data-testid="home-quick-advance10"]').onclick();
            const undo = () => h.bar.querySelector('[data-testid="home-quick-undo"]');
            assert.ok(undo());
            assert.match(h.bar.textContent, /08:30/);
            detach();
            h.bar.replaceChildren();
            if (reset) {
                for (const op of ['uninstall', 'clear', 'install']) await h.session.manage(owner, op);
            } else h.swipe();
            const release = quickPanel(h.bar, h.session, actions);
            assert.equal(undo(), null);
            assert.doesNotMatch(h.bar.textContent, /08:30/);
            release();
        });
}
