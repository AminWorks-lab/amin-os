import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { createDirectory } from '../core/directory.js';
import { checkCommit, emptyRecord, validateRecord } from '../core/storage.js';
import { openSession } from '../core/session.js';
import { catalog, contracts } from '../catalog.js';

const [writer, voice] = catalog;
const W = writer.manifest.id, R = voice.manifest.id, speech = 'speech.speak@1';

function harness() {
    const records = new Map(), calls = [], reports = [], loaded = [];
    const h = {
        records, calls, reports, loaded,
        approve: async () => true,
        storage: {
            async load(key) { return structuredClone(records.get(key) ?? emptyRecord(key)); },
            async commit(old, next, verify) {
                if (h.beforeSave) await h.beforeSave(next);
                checkCommit(old, next, records.get(old.key));
                verify();
                records.set(old.key, structuredClone(next));
            },
        },
        async enter(key, memory = new Map(), entryOptions = {}) {
            const lifetime = new AbortController();
            const session = await openSession({
                scope: { key, label: key, assertActive: () => lifetime.signal.throwIfAborted(), ...entryOptions },
                storage: h.storage, directory: h.directory, contracts, signal: lifetime.signal, drafts: memory,
                confirm: input => h.approve(input), changed() {}, report: update => reports.push(update),
            });
            const mounted = async id => {
                const box = {};
                await session.mount(id, box);
                return box.context;
            };
            return { ...session, mounted, leave: () => lifetime.abort() };
        },
    };
    h.directory = createDirectory([{
        manifest: writer.manifest, loadLibrary: writer.loadLibrary,
        async load() {
            loaded.push(W);
            return { activate(context) {
                return {
                    mount(root) { root.context = context; },
                    events: { 'self.saved@1': ({ value, send }) => send({ text: value.text }) },
                };
            } };
        },
    }, {
        manifest: voice.manifest,
        async load() {
            loaded.push(R);
            await h.waitForReceiver?.();
            return { activate(context) {
                return {
                    mount(root) { root.context = context; },
                    commands: { [speech](payload, options) {
                        calls.push({ payload, options });
                        return h.answer?.() ?? { accepted: true };
                    } },
                };
            } };
        },
    }], contracts);
    return h;
}

async function install(h, key = 'A', memory) {
    const room = await h.enter(key, memory);
    await room.manage(W, 'install');
    await room.manage(R, 'install');
    return room;
}

test('批量选装 · 只装当前聊天所选工具，一次提交，无自动规则、启动或跨聊写入', async () => {
    const h = harness(), a = await h.enter('A'), b = await h.enter('B');
    h.approve = async options => {
        assert.deepEqual(options.choices.map(row => row.title), ['写作', '朗读']);
        return false;
    };
    assert.equal(await a.installSelected(), false);
    assert.equal(h.records.size, 0);
    for (const selection of [[], [2], [0,0], [-1], true, ['1']]) {
        h.approve = async () => selection;
        await assert.rejects(a.installSelected(), { code: 'INVALID_INPUT' });
    }
    assert.equal(h.records.size, 0);
    h.approve = async () => [0, 1];
    h.beforeSave = async record => {
        assert.deepEqual(Object.keys(record.apps), [W, R]);
        throw Error('磁盘空间不足');
    };
    await assert.rejects(a.installSelected(), /空间不足/u);
    assert.equal(a.snapshot().revision, 0);
    assert.ok(a.snapshot().apps.every(m => !m.installed));
    h.beforeSave = undefined;
    assert.equal(await a.installSelected(), true);
    assert.equal(h.records.size, 1);
    assert.equal(a.snapshot().revision, 1);
    assert.ok(a.snapshot().apps.every(m => m.enabled && m.installed && !m.linked && !m.promptEnabled));
    assert.ok(b.snapshot().apps.every(m => !m.installed));
    assert.deepEqual(h.loaded, []);
    assert.deepEqual(h.records.get('A').grants, {});
    assert.ok(h.records.get('A').preferences[R]);
    const original = h.records.get('A').apps[W].instance;
    const writer = await a.mounted(W);
    await writer.store.write({ text: '留下的内容' }, 0);
    await a.manage(W, 'uninstall');
    h.approve = async options => {
        assert.match(options.choices[0].title, /有保留资料/u);
        return [0];
    };
    assert.equal(await a.installSelected(), true);
    assert.notEqual(h.records.get('A').apps[W].instance, original);
    assert.equal((await a.mounted(W)).store.read().value.text, '留下的内容');
    assert.deepEqual(h.calls, []);
});

test('批量选装 · 确认中切换聊天、应用变化及异步写盘前撤销均不会补装', async () => {
    const h = harness(), a = await h.enter('A');
    let answer;
    h.approve = () => new Promise(resolve => { answer = resolve; });
    const old = a.installSelected();
    await a.manage(R, 'install');
    answer([0, 1]);
    await assert.rejects(old, { code: 'EXPIRED' });
    assert.deepEqual(Object.keys(h.records.get('A').apps), [R]);
    const late = a.installSelected();
    a.leave();
    const b = await h.enter('B');
    answer([0]);
    await assert.rejects(late, { code: 'EXPIRED' });
    h.approve = async () => [0,1];
    h.beforeSave = () => b.leave();
    await assert.rejects(b.installSelected(), { code: 'EXPIRED' });
    assert.equal(h.records.has('B'), false);
    assert.deepEqual(Object.keys(h.records.get('A').apps), [R]);
});

test('空系统与安装均不激活应用，窗口和服务按需加载，其他应用未安装时仍能保存', async () => {
    const h = harness(), room = await h.enter('A');
    assert.equal(h.records.size, 0);
    assert.ok(room.snapshot().apps.every(app => !app.installed));
    await room.manage(W, 'install');
    assert.deepEqual(h.loaded, []);
    const [x, y] = await Promise.all([room.mounted(W), room.mounted(W)]);
    assert.equal(x, y);
    assert.deepEqual(h.loaded, [W]);
    assert.deepEqual(x.capabilities.list(speech), []);
    await assert.rejects(x.capabilities.request(speech, { text: 'test' }), { code: 'UNAVAILABLE' });
    assert.deepEqual(await x.store.write({ text: '独立' }, 0), { version: 1 });
    assert.equal(y.store.read().value.text, '独立');
    await assert.rejects(room.mounted(R), { code: 'UNAVAILABLE' });
});

test('三段聊天反复切换 100 次，资料、未保存草稿、已装清单与授权互不混用', async () => {
    const h = harness(), cache = [new Map(), new Map(), new Map()];
    const keys = ['林岚/车站', '林岚/书房', '群聊/车站'];
    for (let i = 0; i < 3; i++) {
        const room = await h.enter(keys[i], cache[i]);
        await room.manage(W, 'install');
        if (i !== 1) await room.manage(R, 'install');
        if (i === 0) await room.link(W, R);
        const app = await room.mounted(W);
        await app.store.write({ text: keys[i] }, 0);
        app.scratch.draft = { text: '暂存' + i };
        await settle();
        room.leave();
    }
    let previous;
    for (let n = 0; n < 100; n++) {
        const index = n % 3;
        const room = await h.enter(keys[index], cache[index]);
        const app = await room.mounted(W);
        assert.equal(app.store.read().value.text, keys[index]);
        assert.equal(app.scratch.draft.text, '暂存' + index);
        assert.equal(room.snapshot().apps[0].linked, index === 0 ? R : null);
        assert.equal(room.snapshot().apps[1].installed, index !== 1);
        if (previous) await assert.rejects(previous.store.write({ text: '过期' }, 1), { code: 'EXPIRED' });
        previous = app;
        room.leave();
    }
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.calls[0].payload, { text: keys[0] });
    assert.equal(h.calls[0].options.signal.aborted, true);
    const restart = await h.enter(keys[0]);
    assert.deepEqual((await restart.mounted(W)).scratch, {});
    assert.equal((await restart.mounted(W)).store.read().value.text, keys[0]);
});

test('卸载、清除、重装只影响当前聊天。其他窗口遗留的内存草稿和授权不能重现', async () => {
    const h = harness(), memory = new Map(), a = await install(h, 'A', memory);
    const source = await a.mounted(W);
    await source.store.write({ text: 'A' }, 0);
    await a.link(W, R);
    source.scratch.draft = { text: '旧安装' };
    a.leave();
    const b = await install(h, 'B');
    await b.link(W, R);
    await (await b.mounted(W)).store.write({ text: 'B' }, 0);
    const other = await h.enter('A');
    await other.manage(W, 'uninstall');
    await other.manage(W, 'install');
    const back = await h.enter('A', memory);
    const rebound = await back.mounted(W);
    assert.equal(rebound.store.read().value.text, 'A');
    assert.deepEqual(rebound.scratch, {});
    assert.equal(back.snapshot().apps[0].linked, null);
    await assert.rejects(back.manage(W, 'clear'), { code: 'DENIED' });
    await back.manage(W, 'uninstall');
    await back.manage(W, 'clear');
    await back.manage(W, 'install');
    assert.equal((await back.mounted(W)).store.read().value, null);
    assert.equal(h.records.get('B').data[W].value.text, 'B');
    assert.equal(b.snapshot().apps[0].linked, R);
});

test('同聊天的两个窗口写入有版本检查，旧窗口和失败重试不会覆盖新资料', async () => {
    const h = harness(), a = await install(h);
    const b = await h.enter('A');
    const x = await a.mounted(W), y = await b.mounted(W);
    await y.store.write({ text: '第二个窗口' }, 0);
    await assert.rejects(x.store.write({ text: '旧版' }, 0), { code: 'CONFLICT' });
    await assert.rejects(x.store.write({ text: '重试旧版' }, 0), { code: 'CONFLICT' });
    assert.equal(h.records.get('A').data[W].value.text, '第二个窗口');
    const view = y.store.read();
    view.value.text = '外部修改副本';
    assert.equal(y.store.read().value.text, '第二个窗口');
});

test('一次确认仅分享选区，拒绝、多余字段和未声明能力都不会交付', async () => {
    const h = harness(), a = await install(h), x = await a.mounted(W);
    await x.store.write({ text: '保密 · 选区', style: '不分享' }, 0);
    const prompts = [];
    h.approve = p => { prompts.push(p.preview); return prompts.length === 1; };
    const input = { text: '选区' };
    const action = x.capabilities.request(speech, input);
    input.text = '确认后调包';
    await action;
    await assert.rejects(x.capabilities.request(speech, { text: '新内容' }), { code: 'DECLINED' });
    await assert.rejects(x.capabilities.request(speech, { text: '整段', style: 'other' }), { code: 'INVALID_INPUT' });
    await assert.rejects(x.capabilities.request('unknown@1', input), { code: 'DENIED' });
    assert.deepEqual(prompts, ['选区', '新内容']);
    assert.deepEqual(h.calls.map(c => c.payload), [{ text: '选区' }]);
    await a.manage(R, 'disable');
    assert.equal(h.calls[0].options.signal.aborted, true);
    assert.deepEqual(x.capabilities.list(speech), []);
    await a.manage(R, 'enable');
    assert.deepEqual(x.capabilities.list(speech), [R]);
    assert.equal(a.snapshot().apps[0].linked, null);
});

for (const action of ['leave', 'remove-provider', 'remove-source', 'close-window']) {
    test('确认弹窗等待期间 ' + action + ' 后，允许也不会朗读', async () => {
        const h = harness(), room = await install(h), x = await room.mounted(W);
        const wait = Promise.withResolvers(), view = new AbortController();
        h.approve = () => wait.promise;
        const request = assert.rejects(x.capabilities.request(speech, { text: '失效' }, { signal: view.signal }),
            error => ['EXPIRED','UNAVAILABLE'].includes(error.code));
        if (action === 'leave') room.leave();
        else if (action === 'close-window') view.abort();
        else await room.manage(action === 'remove-source' ? W : R, 'uninstall');
        wait.resolve(true);
        await request;
        assert.equal(h.calls.length, 0);
    });
}

test('保存落盘前撤销授权，队列中尚未提交的写入不得触发自动朗读', async () => {
    const h = harness(), a = await install(h), x = await a.mounted(W);
    await a.link(W, R);
    const blocks = [Promise.withResolvers(), Promise.withResolvers()];
    let n = 0;
    h.beforeSave = () => blocks[n++].promise;
    const pending = x.store.write({ text: '稍后提交' }, 0);
    await settle();
    const revoke = a.link(W, null);
    blocks[0].resolve();
    await pending;
    await settle();
    assert.equal(h.calls.length, 0);
    blocks[1].resolve();
    await revoke;
    assert.equal(h.calls.length, 0);
    assert.equal(x.store.read().version, 1);
});

test('已保存后加载接收方期间撤销再授权，旧动作不借用新权限', async () => {
    const h = harness(), a = await install(h), x = await a.mounted(W);
    await a.link(W, R);
    const delayed = Promise.withResolvers(), started = Promise.withResolvers();
    h.waitForReceiver = () => { started.resolve(); return delayed.promise; };
    await x.store.write({ text: '旧动作' }, 0);
    await started.promise;
    await a.link(W, null);
    await a.link(W, R);
    delayed.resolve();
    await settle();
    assert.equal(h.calls.length, 0);
    await x.store.write({ text: '新动作', style: '不共享' }, 1);
    await settle();
    assert.deepEqual(h.calls.map(c => c.payload), [{ text: '新动作' }]);
    await a.link(W, null);
    assert.equal(h.calls[0].options.signal.aborted, true);
    assert.equal(a.snapshot().calls.length, 0);
});

test('迟到的保存、排队操作与回执不能落入新聊天或重新打开的原聊天', async () => {
    const h = harness(), a = await install(h);
    const before = structuredClone(h.records.get('A'));
    const app = await a.mounted(W);
    const save = Promise.withResolvers();
    h.beforeSave = () => save.promise;
    const first = assert.rejects(app.store.write({ text: '过期' }, 0), { code: 'EXPIRED' });
    const second = assert.rejects(a.manage(R, 'uninstall'), { code: 'EXPIRED' });
    await settle();
    a.leave();
    await h.enter('B');
    const again = await h.enter('A');
    save.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(h.records.get('A'), before);
    assert.equal(h.records.has('B'), false);
    assert.equal((await again.mounted(W)).store.read().value, null);
});

test('跨窗口卸载后重装接收者，旧授权不向新实例交付', async () => {
    const h = harness(), a = await install(h), app = await a.mounted(W);
    const delayed = Promise.withResolvers();
    h.approve = () => delayed.promise;
    const answer = app.capabilities.request(speech, { text: '不要传' });
    const b = await h.enter('A');
    await b.manage(R, 'uninstall');
    await b.manage(R, 'install');
    delayed.resolve(true);
    await assert.rejects(answer, { code: 'EXPIRED' });
    assert.equal(h.calls.length, 0);
});

test('失败的保存不改可读版本、不触发联动，重试仅朗读一次。接收方出错不回滚手动保存', async () => {
    const h = harness(), a = await install(h), app = await a.mounted(W);
    await a.link(W, R);
    h.beforeSave = () => { throw Error('空间不足'); };
    await assert.rejects(app.store.write({ text: '一次' }, 0), /空间不足/);
    assert.equal(app.store.read().version, 0);
    assert.equal(h.calls.length, 0);
    h.beforeSave = undefined;
    h.answer = () => { throw Error('语音不可用'); };
    await app.store.write({ text: '一次' }, 0);
    await settle();
    assert.equal(app.store.read().version, 1);
    await assert.rejects(app.store.write({ text: '重复' }, 0), { code: 'CONFLICT' });
    assert.equal(h.calls.length, 1);
    assert.match(h.reports.at(-1).text, /已保存.*语音不可用/);
});

test('启动中遇到跨聊天归属、损坏记录、过大值和错误实例授权时拒绝覆盖', async () => {
    const h = harness(), a = await install(h), app = await a.mounted(W);
    await assert.rejects(app.store.write({ text: '长'.repeat(800000) }, 0), { code: 'LIMIT' });
    await a.link(W, R);
    const original = h.records.get('A');
    const damaged = structuredClone(original);
    damaged.grants[W].to = '错误来源';
    for (const record of [null, { ...original, key: 'B' }, { ...original, data: [] }, damaged,
        { ...original, format: 99 }]) assert.throws(() => validateRecord(record, 'A'), { code: 'CORRUPT' });
    assert.equal(h.records.get('A'), original);
});

test('拒绝重复目录、未知接口版本和不匹配的声明，其他应用照常注册', () => {
    const directory = createDirectory([writer, writer, { ...voice, manifest: { ...voice.manifest, api: 3 } },
        { ...voice, manifest: { ...voice.manifest, uses: ['speech.speak@2'] } }, voice], contracts);
    assert.equal(directory.errors.length, 3);
    assert.deepEqual(directory.list().map(item => item.id), [W,R]);
});

test('带回的编辑只保留草稿副本，旧应用的迟到回调不能改写新窗口的暂存内容', async () => {
    const h = harness(), memory = new Map(), a = await install(h, 'A', memory);
    const old = await a.mounted(W);
    old.scratch.draft = { text: '未保存', settings: { style: '初稿' } };
    old.scratch.temporary = '不跨会话';
    (await a.mounted(R)).scratch.draft = { text: '已经保存', dirty: false };
    a.leave();
    old.scratch.draft.text = '迟到的数据';
    const next = await h.enter('A', memory), latest = await next.mounted(W);
    old.scratch.draft.settings.style = '旧回调';
    assert.deepEqual(latest.scratch, { draft: { text: '未保存', settings: { style: '初稿' } } });
    assert.deepEqual((await next.mounted(R)).scratch, {});
    next.leave();
});

test('可选接收应用加载出错时仍显示原失败原因，写作可保存，接收方随后可重试', async () => {
    const h = harness(), a = await install(h), app = await a.mounted(W);
    h.waitForReceiver = () => { throw new Error('朗读模块暂不可用'); };
    await assert.rejects(app.capabilities.request(speech, { text: '单次' }), /朗读模块暂不可用/);
    assert.equal(a.snapshot().calls.length, 0);
    assert.equal(a.snapshot().apps[1].running, false);
    await app.store.write({ text: '独立保存' }, 0);
    h.waitForReceiver = undefined;
    await app.capabilities.request(speech, { text: '重试' });
    assert.deepEqual(h.calls.map(c => c.payload.text), ['重试']);
    a.leave();
});

test('应用内快捷联动也经过系统确认，拒绝、重新安装和关页后均不得借用旧许可', async () => {
    const h = harness(), a = await install(h);
    const x = (await a.mounted(W)).capabilities, y = (await a.mounted(R)).capabilities;
    await assert.rejects(y.setLinked(speech, true), { code: 'DENIED' });
    await assert.rejects(x.setLinked('other', true), { code: 'DENIED' });
    h.approve = spec => { assert.match(spec.description, /“A”/); return false; };
    await x.setLinked(speech, true);
    assert.equal(x.linked(speech), false);
    const approval = Promise.withResolvers(), view = new AbortController();
    h.approve = () => approval.promise;
    const closed = assert.rejects(x.setLinked(speech, true, { signal: view.signal }), { code: 'EXPIRED' });
    view.abort();
    await closed;
    const request = x.setLinked(speech, true);
    await a.manage(R, 'uninstall');
    await a.manage(R, 'install');
    approval.resolve(true);
    await assert.rejects(request, { code: 'UNAVAILABLE' });
    assert.equal(x.linked(speech), false);
    await x.setLinked(speech, true);
    assert.equal(x.linked(speech), true);
    await x.setLinked(speech, false);
    assert.equal(a.snapshot().apps[0].linked, null);
    a.leave();
});

test('隐藏楼层入口不等于停用，仍能用应用和联动，另一个聊天的同一入口不受影响', async () => {
    const h = harness(), a = await install(h), b = await install(h, 'B');
    await a.link(W, R);
    await a.setFloorVisible(R, false);
    assert.equal(a.snapshot().apps[1].floorVisible, false);
    assert.equal(a.snapshot().apps[1].enabled, true);
    assert.equal(b.snapshot().apps[1].floorVisible, true);
    const source = await a.mounted(W);
    await source.store.write({ text: '仍可联动' }, 0);
    await settle();
    assert.deepEqual(h.calls.map(c => c.payload.text), ['仍可联动']);
    await a.manage(R, 'disable');
    await a.manage(R, 'enable');
    a.leave();
    const back = await h.enter('A');
    assert.equal(back.snapshot().apps[1].floorVisible, false);
    assert.equal(back.snapshot().apps[0].linked, null);
    back.leave();
    b.leave();
});

test('更换朗读提供方必须重新选择，旧授权不会自动转交给仍可用的应用', async () => {
    const h = harness(), received = [], other = 'sample.speaker';
    const substitute = {
        manifest: { ...voice.manifest, id: other, name: '另一种朗读', permissions: [], stores: [] },
        load: async () => ({ activate: ctx => ({
            mount() {},
            commands: {
                [speech]({ text }, { finished }) {
                    assert.throws(() => ctx.capabilities.list(speech), { code: 'DENIED' });
                    assert.throws(ctx.store.read, { code: 'DENIED' });
                    received.push(text);
                    finished();
                    return { accepted: true };
                },
            },
        }) }),
    };
    h.directory = createDirectory([h.directory.get(W), h.directory.get(R), substitute], contracts);
    const room = await install(h), app = await room.mounted(W);
    await room.manage(other, 'install');
    assert.deepEqual(app.capabilities.list(speech), [R, other]);
    await assert.rejects(app.capabilities.setLinked(speech, true), { code: 'UNAVAILABLE' });
    await room.configureLink(W, R);
    await room.manage(R, 'uninstall');
    await app.store.write({ text: '旧授权失效' }, 0);
    await settle();
    assert.deepEqual(received, []);
    assert.equal(app.capabilities.linked(speech), false);
    h.approve = prompt => prompt.description.includes('另一种朗读');
    await app.capabilities.setLinked(speech, true);
    await room.manage(R, 'install');
    await app.store.write({ text: '只给选中的应用', style: '不传' }, 1);
    await settle();
    assert.deepEqual(received, ['只给选中的应用']);
    assert.equal(h.calls.length, 0);
    room.leave();
});
