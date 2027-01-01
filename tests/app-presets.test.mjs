import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { editPresets, readPresets } from '../core/app-presets.js';
import { createStorage } from '../core/storage.js';
import { openSession } from '../core/session.js';
import { watchTavern } from '../host/tavern.js';

const W = 'amin.writing', R = 'amin.reading', S = 'amin.status';
const directory = createDirectory(catalog, contracts);
const accountKey = JSON.stringify(['user', 'test']);
const libraryKey = JSON.stringify(['app-presets', accountKey]);
const save = { action: 'save', token: '', id: '', name: '日常', apps: [R, W], makeDefault: true };
const installed = session => session.snapshot().apps.filter(m => m.installed).map(m => m.id);
const apply = (session, library) => session.presets.apply({
    token: library.token, id: library.defaultId, revision: session.snapshot().revision,
});

// Queue complete transactions, not just individual gets. Two callers may
// read the same version, but each writer must see the prior writer's commit.
function harness(t) {
    const data = new Map(), hooks = {};
    const db = { close() {}, transaction() {
        const reads = [], writes = new Map();
        let aborted = false;
        const read = (key, count = false) => {
            const request = {};
            const id = JSON.stringify(key);
            reads.push(() => {
                request.result = count ? Number(data.has(id)) : structuredClone(data.get(id));
                request.onsuccess?.();
            });
            return request;
        };
        const store = {
            get: read, count: key => read(key, true),
            put(value, key) {
                writes.set(JSON.stringify(key), structuredClone(value));
                hooks.beforeCommit?.();
            },
        };
        const tx = { objectStore: () => store, abort() { aborted = true; } };
        queueMicrotask(() => {
            for (const run of reads) if (!aborted) run();
            if (aborted) return tx.onabort();
            for (const [id, value] of writes) data.set(id, value);
            tx.oncomplete();
        });
        return tx;
    } };
    const storage = createStorage({ factory: { open() {
        const request = { result: db };
        queueMicrotask(() => request.onsuccess());
        return request;
    } } });
    t.after(() => storage.close());
    async function enter(key, options = {}) {
        const life = new AbortController(), reports = [];
        t.after(() => life.abort());
        const session = await openSession({
            scope: { key, label: key, accountKey, assertActive() {} }, signal: life.signal, storage,
            directory, contracts, drafts: new Map(), changed() {}, report: notice => reports.push(notice),
            confirm: () => assert.fail('预设不得申请授权'), ...options,
        });
        return { ...session, reports, leave: () => life.abort() };
    }
    return { storage, enter, data, hooks };
}

test('独立模板 · 先存正文来源也登记无句柄账号，换聊后可见，同名不同用途不混写', async t => {
    const { enter, data, storage } = harness(t);
    let scope, writes = 0;
    const ctx = { extensionSettings: {}, chat: [], chatId: '甲', chatMetadata: { integrity: '甲' },
        characterId: 0, characters: [{ avatar: 'test.png' }], saveSettingsDebounced() { writes++; } };
    const watch = watchTavern(() => ctx, next => { scope = next; }, { interval: 0 });
    t.after(() => watch.dispose());
    watch.start();
    const first = await enter('甲', { scope });
    const value = { sources: [S] };
    assert.deepEqual(await first.promptPresets.read(), { version: '', value: null });
    assert.equal(writes, 0);
    const saving = first.promptPresets.write(value, '');
    value.sources.push(W);
    const { version } = await saving;
    assert.equal(writes, 1);
    assert.equal(data.size, 1);
    assert.equal(await storage.raw(scope.key), undefined);
    const identity = scope.accountKey;
    ctx.extensionSettings = structuredClone(ctx.extensionSettings);
    ctx.chatId = '乙';
    watch.reload();
    watch.start();
    const second = await enter('乙', { scope });
    assert.equal(scope.accountKey, identity);
    assert.deepEqual(await second.promptPresets.read(), { version, value: { sources: [S] } });
    assert.equal((await storage.readLibrary(identity, 'amin.linkage')).value, null);
    assert.equal((await storage.readLibrary(accountKey, 'prompts')).value, null);
    assert.deepEqual(installed(second), []);
    assert.equal(data.size, 1);
});

test('独立模板 · 并发写不覆盖，关闭、额度和失效都不触及已存版本', async t => {
    const { enter, hooks } = harness(t);
    const a = (await enter('甲')).promptPresets, b = (await enter('乙')).promptPresets;
    const results = await Promise.allSettled([
        a.write({ title: '甲' }, ''), b.write({ title: '乙' }, ''),
    ]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(results.find(r => r.status === 'rejected').reason.code, 'CONFLICT');
    const stored = await a.read();
    await assert.rejects(b.write({ title: '超'.repeat(90000) }, stored.version), { code: 'QUOTA' });
    const life = new AbortController();
    hooks.beforeCommit = () => life.abort();
    await assert.rejects(a.write({ title: '取消' }, stored.version, life.signal));
    hooks.beforeCommit = null;
    const left = await enter('丙');
    left.leave();
    await assert.rejects(left.promptPresets.write({ title: '离开' }, stored.version));
    assert.deepEqual(await b.read(), stored);
});

test('应用预设 · 无句柄账号首次保存才登记身份，重载设置后跨聊天可用，异常标识不覆盖', async t => {
    const { enter, data } = harness(t);
    let scope, writes = 0;
    const ctx = { extensionSettings: {}, chat: [], chatId: '甲', chatMetadata: { integrity: '独立' },
        characterId: 0, characters: [{ avatar: 'test.png' }], saveSettingsDebounced() { writes++; } };
    const watch = watchTavern(() => ctx, next => { scope = next; }, { interval: 0 });
    t.after(() => watch.dispose());
    watch.start();
    const a = await enter('甲', { scope });
    assert.deepEqual(ctx.extensionSettings, {});
    assert.equal(data.size, 0);
    await a.presets.edit(save);
    assert.equal(writes, 1);
    assert.deepEqual(installed(a), []);
    const savedKey = scope.accountKey;
    ctx.extensionSettings = structuredClone(ctx.extensionSettings);
    ctx.chatId = '乙';
    watch.reload();
    watch.start();
    assert.equal(scope.accountKey, savedKey);
    assert.deepEqual(installed(await enter('乙', { scope })), [W, R]);
    for (const invalid of ['  ', {}, 42]) {
        ctx.extensionSettings = { aminPlatformProfileV1: invalid };
        watch.reload();
        watch.start();
        const room = await enter('乙', { scope });
        assert.deepEqual(installed(room), []);
        await assert.rejects(room.presets.edit(save), { code: 'PROFILE' });
        assert.deepEqual(ctx.extensionSettings.aminPlatformProfileV1, invalid);
    }
    assert.equal(data.size, 2);
    assert.equal(writes, 1);
});

test('应用预设 · 只保存清单，不带实例、楼层设置、联动授权或资料，其他账号与同聊续载不自动选装', async t => {
    const { enter, storage } = harness(t);
    const a = await enter('甲');
    for (const id of [W, R]) await a.manage(id, 'install');
    await a.link(W, R);
    await a.setFloorVisible(W, false);
    const before = await storage.raw('甲');
    const library = await a.presets.edit({ ...save, data: { private: true }, grants: before.grants });
    assert.deepEqual(library.entries, [{ id: library.defaultId, name: save.name, apps: [W, R] }]);
    assert.deepEqual(await storage.raw('甲'), before);
    assert.ok(!JSON.stringify(await a.exportAll()).includes(library.defaultId));
    const other = await enter('另一个账号', { scope: { key: '另一个账号', accountKey: 'other', assertActive() {} } });
    assert.deepEqual((await other.presets.read()).entries, []);
    assert.deepEqual(installed(other), []);
    assert.deepEqual(installed(await enter('乙', { firstLoad: false })), []);
    const b = await enter('乙');
    assert.deepEqual(installed(b), [W, R]);
    const record = await storage.raw('乙');
    assert.deepEqual(record.data, {});
    assert.deepEqual(record.grants, {});
    assert.notEqual(record.apps[W].instance, before.apps[W].instance);
    assert.ok(b.snapshot().apps.every(m => !m.running && !m.promptEnabled && !m.linked && !m.analysisCount));
    assert.ok(b.snapshot().apps.find(m => m.id === W).floorVisible);
});

test('应用预设 · 稍后再选、停用、全部卸载均保留，手动套用只补缺，重复套用不写入', async t => {
    const { enter } = harness(t);
    const a = await enter('甲');
    await a.setAppearance({ deferSetup: true });
    const library = await a.presets.edit(save);
    assert.deepEqual(installed(await enter('甲')), []);
    const b = await enter('乙');
    await b.manage(W, 'disable');
    await b.manage(R, 'uninstall');
    await b.manage(S, 'install');
    const again = await enter('乙');
    assert.deepEqual(installed(again), [W, S]);
    assert.equal(await apply(again, library), true);
    assert.deepEqual(installed(again), [W, R, S]);
    assert.equal(again.snapshot().apps.find(m => m.id === W).enabled, false);
    const revision = again.snapshot().revision;
    assert.equal(await apply(again, library), false);
    assert.equal(again.snapshot().revision, revision);
    for (const id of [W, R, S]) await again.manage(id, 'uninstall');
    assert.deepEqual(installed(await enter('乙')), []);
});

test('应用预设 · 预设库和聊天各自防并发覆盖，两窗口首次打开仅初始化一次', async t => {
    const { enter, storage } = harness(t);
    const a = await enter('甲'), b = await enter('乙');
    const edits = await Promise.allSettled([a.presets.edit(save), b.presets.edit({ ...save, name: '另一个' })]);
    assert.deepEqual(edits.filter(r => r.status === 'rejected').map(r => r.reason.code), ['PRESET_CHANGED']);
    const library = await a.presets.read();
    assert.equal(library.entries.length, 1);
    const [first, second] = await Promise.all([enter('丙'), enter('丙')]);
    for (const room of [first, second]) {
        assert.deepEqual(installed(room), [W, R]);
        assert.equal(room.snapshot().revision, 1);
    }
    assert.equal((await storage.raw('丙')).revision, 1);
    const stale = await enter('甲', { firstLoad: false });
    await a.manage(S, 'install');
    await assert.rejects(apply(stale, library), { code: 'CONFLICT' });
    assert.deepEqual(installed(await enter('甲')), [S]);
});

test('应用预设 · 另存不改默认，更新整套只影响未配置聊天，手动套用途中切走不补装', async t => {
    const { enter, storage } = harness(t);
    const editor = await enter('甲'), original = await editor.presets.edit(save);
    const both = await editor.presets.edit({ ...save, token: original.token, name: '备用', apps: [S], makeDefault: false });
    assert.equal(both.defaultId, original.defaultId);
    assert.deepEqual(installed(await enter('乙')), [W, R]);
    const edited = await editor.presets.edit({ ...save, token: both.token, id: both.defaultId, name: '轻量', apps: [W] });
    assert.equal(edited.defaultId, original.defaultId);
    assert.deepEqual(edited.entries.map(row => row.name), ['轻量', '备用']);
    assert.deepEqual(installed(await enter('乙')), [W, R]);
    assert.deepEqual(installed(await enter('丙')), [W]);
    const pending = apply(editor, edited);
    editor.leave();
    await assert.rejects(pending, { code: 'EXPIRED' });
    assert.equal(await storage.raw('甲'), undefined);
});

test('应用预设 · 提交前取消默认或离开聊天，中止旧清单且不误写，删除默认不卸载现有应用', async t => {
    const { enter, storage, hooks } = harness(t);
    const a = await enter('甲'), library = await a.presets.edit(save);
    const prior = await enter('已装');
    const blocked = await enter('乙', { storage: { ...storage, async commit(...args) {
        await a.presets.edit({ action: 'default', id: '', token: library.token });
        await storage.commit(...args);
    } } });
    assert.ok(blocked.reports.some(n => n.error));
    assert.equal(await storage.raw('乙'), undefined);
    await assert.rejects(apply(blocked, library), { code: 'PRESET_CHANGED' });
    const restored = await a.presets.edit({ action: 'default', id: library.defaultId, token: (await a.presets.read()).token });
    const life = new AbortController();
    hooks.beforeCommit = () => life.abort();
    await assert.rejects(enter('丙', { signal: life.signal }), { code: 'EXPIRED' });
    assert.equal(await storage.raw('丙'), undefined);
    hooks.beforeCommit = undefined;
    const result = await a.presets.edit({ action: 'delete', id: library.defaultId, token: restored.token });
    assert.equal(result.defaultId, '');
    assert.deepEqual(installed(await enter('丁')), []);
    assert.deepEqual(installed(prior), [W, R]);
    assert.deepEqual(installed(await enter('已装')), [W, R]);
});

test('应用预设 · 拒绝非法包、同名、重复、夹带字段及数组附加属性，损坏的库不影响单聊写入', async t => {
    const { enter, data } = harness(t);
    const library = editPresets(readPresets(), save, directory);
    for (const apps of [[], [W, W], ['missing.package'], [null]]) {
        assert.throws(() => editPresets(library, { ...save, token: library.token, name: '新建', apps }, directory),
            { code: 'PRESET_APPS' });
    }
    assert.throws(() => editPresets(library, { ...save, token: library.token }, directory), { code: 'PRESET_NAME' });
    for (const mutate of [
        lib => { lib.entries[0].grants = {}; },
        lib => { lib.entries[0].apps[0] = undefined; },
        lib => { lib.entries.extra = {}; },
        lib => { lib.entries[0].apps.secret = '合成资料'; },
        lib => { lib.defaultId = 'missing'; },
    ]) {
        const copy = structuredClone(library);
        mutate(copy);
        assert.throws(() => readPresets(copy), { code: 'PRESET_DATA' });
        data.set(libraryKey, copy);
        const room = await enter('甲');
        assert.deepEqual(installed(room), []);
        assert.ok(room.reports.some(n => n.error));
        await assert.rejects(room.presets.edit(save), { code: 'PRESET_DATA' });
        assert.deepEqual(data.get(libraryKey), copy);
    }
    const room = await enter('甲');
    await room.manage(S, 'install');
    assert.deepEqual(installed(await enter('甲')), [S]);
});

test('应用预设 · 缺失主记录但留有进度或备份，拒绝自动安装且保留原件', async t => {
    const { enter, data, storage } = harness(t);
    await (await enter('甲')).presets.edit(save);
    for (const part of ['progress', 'progress-backups']) {
        const key = JSON.stringify([part, part]);
        data.set(key, '保留原件');
        const room = await enter(part);
        assert.ok(room.reports.some(n => n.error));
        assert.equal(await storage.raw(part), undefined);
        assert.equal(data.get(key), '保留原件');
    }
});
