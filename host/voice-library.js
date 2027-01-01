// V2 adds a per-chat generation without re-keying the existing metadata or
// blobs. Every operation checks it in the same transaction as its data access.
const database = 'amin-os-platform-voice-v1';
const expired = () => Object.assign(Error('本聊天的音频库已清除，请重新载入。'), { code: 'VOICE_EXPIRED' });
const timeout = () => Object.assign(Error('音频库响应超时，请关闭其他旧版窗口后重试。'), { code: 'VOICE_TIMEOUT' });

function open(factory, signal, timeoutMs) {
    return new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        const request = factory.open(database, 2);
        let done = false;
        const timer = setTimeout(() => fail(timeout()), timeoutMs);
        const cancel = () => fail(signal.reason);
        function detach() {
            done = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
        }
        function fail(error) {
            if (done) return;
            detach();
            try { request.transaction?.abort(); } catch { /* opening may have finished */ }
            reject(error);
        }
        signal?.addEventListener('abort', cancel, { once: true });
        request.onupgradeneeded = event => {
            if (done) { request.transaction.abort(); return; }
            if (event.oldVersion < 1) {
                request.result.createObjectStore('entries');
                request.result.createObjectStore('audio');
            }
            request.result.createObjectStore('epochs');
        };
        request.onblocked = request.onerror = () => fail(Error('无法打开音频库，请关闭其他旧版窗口后重试。'));
        request.onsuccess = () => {
            const db = request.result;
            if (done) { db.close(); return; }
            detach();
            db.onversionchange = () => db.close();
            resolve(db);
        };
    });
}

export function createVoiceLibrary(scopeKey, factory = globalThis.indexedDB, ranges = globalThis.IDBKeyRange,
    { voiceEpoch, timeoutMs = 5000 } = {}) {
    if (typeof scopeKey !== 'string' || !scopeKey) throw Error('缺少聊天标识');
    if (voiceEpoch !== undefined && typeof voiceEpoch !== 'string') throw Error('无效音频库版本');
    const range = () => ranges.bound([scopeKey], [scopeKey, []], false, true);
    // The platform supplies a durable epoch. Standalone handles bind on first
    // use, allowing an old caller to read an already-cleared chat after reopen.
    let expected = voiceEpoch;
    async function transaction(write, signal, run, rotation) {
        const db = await open(factory, signal, timeoutMs);
        try {
            signal?.throwIfAborted();
            return await new Promise((resolve, reject) => {
                const tx = db.transaction(['epochs', 'entries', 'audio'], write ? 'readwrite' : 'readonly');
                let done = false, read;
                const timer = setTimeout(() => fail(timeout()), timeoutMs);
                const cancel = () => fail(signal.reason);
                function detach() {
                    done = true;
                    clearTimeout(timer);
                    signal?.removeEventListener('abort', cancel);
                }
                function fail(error) {
                    if (done) return;
                    detach();
                    try { tx.abort(); } catch { /* may have already committed */ }
                    reject(error);
                }
                signal?.addEventListener('abort', cancel, { once: true });
                tx.onabort = () => fail(Error('音频库操作未完成'));
                tx.oncomplete = () => {
                    if (done) return;
                    detach();
                    try { resolve(read?.()); } catch (error) { reject(error); }
                };
                try {
                    const epochs = tx.objectStore('epochs');
                    const query = epochs.get(scopeKey);
                    query.onsuccess = () => {
                        if (done) return;
                        try {
                            signal?.throwIfAborted();
                            const stored = query.result === undefined ? '' : query.result;
                            if (typeof stored !== 'string') throw expired();
                            // A delayed retry after a successful clear must not
                            // delete newer speech generated after reinstall.
                            if (rotation && stored === rotation.next) return;
                            expected ??= stored;
                            if (stored !== expected) throw expired();
                            read = run(tx.objectStore('entries'), tx.objectStore('audio'));
                            if (rotation) epochs.put(rotation.next, scopeKey);
                        } catch (error) { fail(error); }
                    };
                } catch (error) { fail(error); }
            });
        } finally { db.close(); }
    }
    return {
        verify: signal => transaction(false, signal, () => {}),
        list: signal => transaction(false, signal, entries => {
            const query = entries.getAll(range());
            return () => query.result;
        }),
        get: (id, signal) => transaction(false, signal, (entries, audio) => {
            const info = entries.get([scopeKey, id]), file = audio.get([scopeKey, id]);
            return () => info.result && file.result ? { ...info.result, blob: file.result } : null;
        }),
        put: ({ blob, ...info }, signal) => transaction(true, signal, (entries, audio) => {
            const key = [scopeKey, info.id];
            entries.add(info, key);
            audio.add(blob, key);
        }),
        remove: (id, signal) => transaction(true, signal, (entries, audio) => {
            entries.delete([scopeKey, id]);
            audio.delete([scopeKey, id]);
        }),
        clear(signal, next = globalThis.crypto.randomUUID()) {
            if (typeof next !== 'string' || !next || next === expected) throw Error('无效的音频清理版本');
            return transaction(true, signal, (entries, audio) => {
                entries.delete(range());
                audio.delete(range());
            }, { next });
        },
    };
}

export async function clearVoiceLibrary(scopeKey, signal, rotation) {
    if (rotation && (typeof rotation.previous !== 'string' || !rotation.next))
        throw Error('缺少音频清理版本');
    const library = createVoiceLibrary(scopeKey, undefined, undefined, { voiceEpoch: rotation?.previous });
    await library.clear(signal, rotation?.next);
}
