import test from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceLibrary, verifyVoiceTarget } from '../host/voice-library.js';

test('主库先核对账号再读取目标，仅返回音频版本，拒绝清除中或已换聊天', async () => {
    const key = (kind, user, identity) => JSON.stringify([[kind, user], 'group', '12', '同名聊天', identity]);
    const here = key('user', 'A', 'first'), other = key('user', 'A', 'second');
    const loads = [];
    let pending = false;
    const storage = { async load(id) {
        loads.push(id);
        return { key: id, voiceEpoch: 'v2', preferences: { sensitive: true }, audioPending: pending };
    } };
    for (const id of [here, key('profile', 'A', 'x'), key('user', 'B', 'x'), 'malformed'])
        await assert.rejects(verifyVoiceTarget(storage, here, id), { code: 'VOICE_EXPIRED' });
    assert.deepEqual(loads, []);
    assert.deepEqual(await verifyVoiceTarget(storage, here, other), { voiceEpoch: 'v2' });
    pending = true;
    await assert.rejects(verifyVoiceTarget(storage, here, other), { code: 'VOICE_EXPIRED' });
    await assert.rejects(verifyVoiceTarget(storage, here, other, AbortSignal.abort()), { name: 'AbortError' });
    assert.deepEqual(loads, [other, other]);
});
import { createVoiceService } from '../services/voice/index.js';

function hanging() {
    let closed = 0, aborted = 0;
    const request = {
        result: { close() { closed++; } },
        transaction: { abort() { aborted++; } },
    };
    const library = createVoiceLibrary('A', { open: () => request }, {}, { timeoutMs: 25, voiceEpoch: '' });
    return { library, request, closed: () => closed, aborted: () => aborted };
}

test('IDB 打开挂起会超时，迟到连接关闭，不能继续写', async () => {
    const { library, request, closed } = hanging();
    await assert.rejects(library.put({ id: 'late' }), { code: 'VOICE_TIMEOUT' });
    request.onsuccess();
    assert.equal(closed(), 1);
});

test('换聊天取消挂起的打开请求，迟到升级不会改库', async () => {
    const { library, request, closed, aborted } = hanging();
    const caller = new AbortController();
    const pending = library.clear(caller.signal, 'second');
    caller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    request.onupgradeneeded({ oldVersion: 0 });
    assert.ok(aborted());
    request.onsuccess();
    assert.equal(closed(), 1);
});

test('版本升级受阻后不能报告清除成功', async () => {
    const { library, request, closed } = hanging();
    const pending = library.clear(undefined, 'second');
    request.onblocked();
    await assert.rejects(pending, /无法打开/);
    request.onsuccess();
    assert.equal(closed(), 1);
});

test('挂起的事务也会超时中止，迟到版本查询不触发写入', async () => {
    const { library, request, closed } = hanging();
    let writes = 0, aborted = false;
    const query = { result: '' };
    const tx = {
        abort() { aborted = true; },
        objectStore: () => ({ get: () => query, add: () => writes++ }),
    };
    request.result.transaction = () => tx;
    const pending = library.put({ id: 'late' });
    request.onsuccess();
    await assert.rejects(pending, { code: 'VOICE_TIMEOUT' });
    query.onsuccess();
    assert.ok(aborted);
    assert.equal(writes, 0);
    assert.equal(closed(), 1);
});

// Deterministic single-transaction fake. Independent library handles share
// the same committed entries, audio and generations, just as two tabs do.
function records() {
    let stores = { entries: new Map(), audio: new Map(), epochs: new Map() };
    const ranges = { bound: ([scope]) => ({ scope }) };
    const factory = { open() {
        const request = { result: { close() {}, transaction() {
            const copy = structuredClone(stores);
            let aborted = false;
            const tx = {
                abort() { aborted = true; },
                objectStore(name) {
                    const store = copy[name];
                    const ids = range => [...store.keys()].filter(key => JSON.parse(key)[0] === range.scope);
                    return {
                        get(key) {
                            const query = { result: store.get(JSON.stringify(key)) };
                            if (name === 'epochs') queueMicrotask(() => {
                                query.onsuccess();
                                if (!aborted) { stores = copy; tx.oncomplete(); }
                            });
                            return query;
                        },
                        add: (value, key) => store.set(JSON.stringify(key), value),
                        put: (value, key) => store.set(JSON.stringify(key), value),
                        getAll: range => ({ result: ids(range).map(key => store.get(key)) }),
                        delete(range) {
                            if (Array.isArray(range)) store.delete(JSON.stringify(range));
                            else for (const key of ids(range)) store.delete(key);
                        },
                    };
                },
            };
            return tx;
        } } };
        queueMicrotask(() => request.onsuccess());
        return request;
    } };
    return (key, voiceEpoch = '') => createVoiceLibrary(key, factory, ranges, { voiceEpoch });
}

test('相同名称和音频编号按聊天键隔离，迟到旧写入与删除均失效，清除重试不影响重装', async () => {
    const open = records();
    const a = open('chat-1'), b = open('chat-2');
    const item = { id: 'same', text: '同名聊天', blob: new Blob(['old']) };
    await a.put(item);
    await b.put(item);
    await open('chat-1').clear(undefined, 'new');
    const fresh = open('chat-1', 'new');
    assert.deepEqual(await fresh.list(), []);
    await fresh.put({ ...item, text: '新录音' });
    for (const op of [() => a.put(item), () => a.remove('same'), () => a.get('same'), () => a.list()])
        await assert.rejects(op(), { code: 'VOICE_EXPIRED' });
    await a.clear(undefined, 'new');
    assert.equal((await fresh.get('same')).text, '新录音');
    assert.equal((await b.get('same')).text, '同名聊天');
    await fresh.clear(undefined, 'newer');
    await assert.rejects(a.clear(undefined, 'new'), { code: 'VOICE_EXPIRED' });
});

const part = { type: 'dialogue', text: '旧标签页', volume: 1, speed: 1, pauseMs: 0 };
function voice(options) {
    return createVoiceService({
        scopeKey: 'one', voiceEpoch: '', assertActive() {}, confirm: async () => true,
        getSettings: () => ({ provider: 'mimo-direct', cloud: { mimoKey: 'fake' } }),
        createAudio: () => assert.fail('禁止实际播放'),
        request: () => assert.fail('禁止实际合成'),
        ...options,
    });
}

test('清除后才返回的合成结果不转存临时记录', async () => {
    const open = records(), sent = Promise.withResolvers(), result = Promise.withResolvers();
    const service = voice({ library: open('one'), verifyVoice: () => true, request() { sent.resolve(); return result.promise; } });
    const pending = service.play([part], { generateOnly: true });
    await sent.promise;
    await open('one').clear(undefined, 'next');
    result.resolve(Response.json({ choices: [{ message: { audio: { data: btoa('a'.repeat(100)) } } }] }));
    await assert.rejects(pending, /状态已变化/);
    await assert.rejects(service.history(), { code: 'VOICE_EXPIRED' });
    assert.deepEqual(await open('one', 'next').list(), []);
});

test('确认期间主库应用已卸载时，不提交下一次合成', async () => {
    let installed = true, requests = 0;
    const service = voice({
        library: records()('one'),
        verifyVoice: signal => { signal.throwIfAborted(); return installed; },
        confirm() { installed = false; return true; },
        request() { requests++; },
    });
    await assert.rejects(service.play([part], { generateOnly: true }), /状态已变化/);
    assert.equal(requests, 0);
});

test('清除重装后即使复用会话对象也不沿用旧凭据和临时音频', async () => {
    const session = {}, old = voice({ session, library: records()('one') });
    await old.configure({ provider: 'mimo-direct', cloud: { mimoKey: 'temporary' } });
    const fresh = voice({ session, voiceEpoch: 'new', library: records()('one'), getSettings: () => null });
    assert.equal(fresh.available(), null);
    assert.deepEqual(await fresh.history(), []);
    await assert.rejects(old.history(), { code: 'VOICE_EXPIRED' });
});
