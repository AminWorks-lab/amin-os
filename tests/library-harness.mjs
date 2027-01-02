import { createStorage } from '../core/storage.js';

// Queue complete transactions, not just individual gets. Two callers may
// read the same version, but each writer must see the prior writer's commit.
export function libraryStorage(t) {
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
    return { storage, data, hooks };
}
