import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorage } from '../core/storage.js';

function mock(openTimeout = 1200) {
    const requests = [], closed = [];
    const factory = { open() {
        const request = { result: {
            close: () => closed.push(request),
            transaction() {
                const get = {};
                const tx = { objectStore: () => ({ get: () => get }) };
                queueMicrotask(() => { get.onsuccess(); tx.oncomplete(); });
                return tx;
            },
        } };
        requests.push(request);
        return request;
    } };
    const storage = createStorage({ factory, openTimeout });
    return { requests, storage, closed };
}

test('存储打开 · 请求没有任何回调也能立即离开，旧连接迟到后关闭，新聊天可重新打开', async () => {
    const { storage, requests, closed } = mock();
    const control = new AbortController();
    const read = storage.load('A', control.signal);
    control.abort();
    await assert.rejects(read, { code: 'EXPIRED' });
    const next = storage.load('B');
    assert.equal(requests.length, 2);
    requests[0].onsuccess();
    assert.deepEqual(closed, [requests[0]]);
    requests[1].onsuccess();
    assert.equal((await next).key, 'B');
    await storage.close();
    assert.deepEqual(closed, requests);
});

test('存储打开 · 两个读者共享一个连接，取消其中一个不会中止另一个', async () => {
    const { storage, requests } = mock();
    const control = new AbortController();
    const a = storage.load('A', control.signal);
    const b = storage.load('B');
    control.abort();
    await assert.rejects(a, { code: 'EXPIRED' });
    assert.equal(requests.length, 1);
    requests[0].onsuccess();
    assert.equal((await b).key, 'B');
    await storage.close();
});

test('存储打开 · 超时、被占用和浏览器拒绝操作都能退出等待并重新打开', async () => {
    const { requests, storage } = mock(15);
    await assert.rejects(storage.load('A'), { code: 'STORAGE' });
    for (const event of ['onblocked','onerror']) {
        const read = storage.load('A');
        requests.at(-1)[event]();
        await assert.rejects(read, { code: 'STORAGE' });
    }
    const recovery = storage.load('A');
    requests.at(-1).onsuccess();
    assert.equal((await recovery).key, 'A');
    await storage.close();
    await assert.rejects(createStorage({ factory: { open() { throw Error(); } } }).load('denied'), { code: 'STORAGE' });
});
