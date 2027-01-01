import { ensure, checkLive, failure, object, packageId, own, untilAborted } from './guard.js';

const MAX_BYTES = 2 * 1024 * 1024;
const number = value => Number.isSafeInteger(value) && value >= 0;
const id = value => typeof value === 'string' && value.length > 0 && value.length < 160;
const corrupt = () => failure('CORRUPT', '本聊天的应用记录不完整，已停止写入。可从数据管理导出原记录。');

export function emptyRecord(key) {
    return { format: 1, key, revision: 0, token: '', apps: {}, data: {}, grants: {} };
}

// Reject unsupported data instead of serializing it differently on the next load.
function json(value, depth = 0) {
    if (depth > 24) throw corrupt();
    if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)) return;
    if (Array.isArray(value)) {
        if (value.length > 20000 || Object.keys(value).length !== value.length) throw corrupt();
        for (const item of value) json(item, depth + 1);
    } else {
        if (!object(value)) throw corrupt();
        for (const key of Object.keys(value)) {
            if (['__proto__', 'constructor', 'prototype'].includes(key)) throw corrupt();
            json(value[key], depth + 1);
        }
    }
}

export function validateRecord(record, key) {
    if (!object(record) || record.format !== 1 || record.key !== key ||
        !number(record.revision) || (record.revision ? !id(record.token) : record.token !== '') ||
        !object(record.apps) || !object(record.data) || !object(record.grants)) throw corrupt();
    json(record);
    if (own(record, 'appearance') && !object(record.appearance)) throw corrupt();
    if (own(record, 'voiceEpoch') && !id(record.voiceEpoch)) throw corrupt();
    if (own(record, 'audioPending')) {
        const pending = record.audioPending;
        if (!object(pending) || !packageId(pending.app) || !id(record.voiceEpoch) ||
            (pending.previous !== '' && !id(pending.previous)) || pending.previous === record.voiceEpoch ||
            own(record.apps, pending.app) || !record.preferences?.[pending.app]) throw corrupt();
    }
    if (own(record, 'preferences')) {
        if (!object(record.preferences)) throw corrupt();
        for (const [app, value] of Object.entries(record.preferences)) {
            if (!packageId(app) || !object(value) || !number(value.version) || value.version < 1 ||
                !own(value, 'value')) throw corrupt();
        }
    }
    if (record.uncertain !== undefined && (!Array.isArray(record.uncertain) ||
        !record.uncertain.every(id => typeof id === 'string' && /^[0-9a-f]{64}$/u.test(id)))) throw corrupt();
    for (const [app, value] of Object.entries(record.apps)) {
        if (!packageId(app) || !object(value) || !id(value.instance) || typeof value.enabled !== 'boolean' ||
            (own(value, 'floorVisible') && typeof value.floorVisible !== 'boolean') ||
            (own(value, 'prompt') && (value.prompt !== true || !value.enabled))) throw corrupt();
        if (own(value, 'analysis')) {
            const rule = value.analysis;
            if (!value.enabled || !object(rule) || !id(rule.id) || typeof rule.includeUser !== 'boolean' ||
                typeof rule.route !== 'string' || !/^[0-9a-f]{64}$/u.test(rule.stamp) ||
                !Array.isArray(rule.fields) || !rule.fields.length || rule.fields.length > 120 ||
                rule.fields.some(f => !object(f) || !packageId(f.owner) || !id(f.instance) ||
                    !record.apps[f.owner]?.enabled || record.apps[f.owner].instance !== f.instance ||
                    !['read', 'review', 'auto'].includes(f.mode) || !number(f.version) ||
                    typeof f.id !== 'string' || !f.id || typeof f.title !== 'string' ||
                    typeof f.name !== 'string' || f.key !== JSON.stringify([f.owner, f.id]) ||
                    !/^[0-9a-f]{64}$/u.test(f.signature))) throw corrupt();
        }
    }
    for (const [app, value] of Object.entries(record.data)) {
        if (!packageId(app) || !object(value) || !number(value.version) || value.version < 1 ||
            !number(value.schema) || value.schema < 1 || !own(value, 'value')) throw corrupt();
    }
    for (const [source, grant] of Object.entries(record.grants)) {
        if (!packageId(source) || !object(grant) || !id(grant.id) || !id(grant.name) ||
            !packageId(grant.target) || !record.apps[source]?.enabled || !record.apps[grant.target]?.enabled ||
            grant.from !== record.apps[source].instance || grant.to !== record.apps[grant.target].instance) throw corrupt();
    }
    ensure(new TextEncoder().encode(JSON.stringify(record)).byteLength <= MAX_BYTES, 'LIMIT',
        '本聊天的工作台资料超过 2 MiB。请先导出或精简长文本，原资料保持不变。');
    return record;
}

export function checkCommit(previous, next, stored) {
    const { key } = previous;
    validateRecord(next, key);
    const current = stored === undefined ? emptyRecord(key) : validateRecord(stored, key);
    ensure(current.revision === previous.revision && current.token === previous.token &&
        JSON.stringify(current) === JSON.stringify(previous), 'CONFLICT',
        '另一窗口已修改这个聊天的资料，请重新载入后核对。');
    ensure(next.revision === previous.revision + 1 && next.token !== previous.token,
        'BAD_REVISION', '写入版本无效，未覆盖原资料。');
}

// The chat settings and the optional, larger progress payload are separate
// keys in the same store. When both change they commit or abort together.
export function createStorage({ factory = globalThis.indexedDB, name = 'amin-os-platform-v1', openTimeout = 6000 } = {}) {
    let opening;
    function start() {
        const slot = { waiting: 0, ready: false };
        const clear = () => { if (opening === slot) opening = undefined; };
        slot.promise = new Promise((resolve, reject) => {
            const request = factory.open(name, 1);
            let expired = false;
            const timeout = setTimeout(() => slot.cancel(), openTimeout);
            slot.cancel = () => {
                if (slot.ready || expired) return;
                clearTimeout(timeout);
                expired = true;
                clear();
                reject(Error());
            };
            request.onupgradeneeded = () => request.result.createObjectStore('chats');
            request.onsuccess = () => {
                clearTimeout(timeout);
                const db = request.result;
                if (expired) { db.close(); return; }
                slot.ready = true;
                db.onversionchange = () => { db.close(); clear(); };
                db.onclose = clear;
                resolve(db);
            };
            request.onblocked = request.onerror = slot.cancel;
        }).catch(() => {
            clear();
            throw failure('STORAGE', '无法打开本机存储，请检查浏览器权限并关闭其他旧版窗口。');
        });
        return slot;
    }
    async function open(signal) {
        const slot = opening ??= start();
        slot.waiting++;
        try {
            return await (signal ? untilAborted(slot.promise, signal) : slot.promise);
        } finally {
            if (--slot.waiting === 0 && !slot.ready) slot.cancel?.();
        }
    }
    async function transaction(key, change, signal, progress) {
        checkLive(signal);
        const db = await open(signal);
        checkLive(signal);
        return new Promise((resolve, reject) => {
            const tx = db.transaction('chats', change ? 'readwrite' : 'readonly');
            const store = tx.objectStore('chats');
            let result, error;
            const cancel = () => { try { tx.abort(); } catch { /* already committed */ } };
            const detach = () => signal?.removeEventListener('abort', cancel);
            signal?.addEventListener('abort', cancel, { once: true });
            tx.onabort = () => {
                detach();
                reject(error || (signal?.aborted
                    ? failure('EXPIRED', '原聊天已离开。')
                    : failure('STORAGE', '本机存储未确认写入，请检查可用空间后重试。')));
            };
            tx.oncomplete = () => { detach(); resolve(result); };
            const sideKey = ['progress', key];
            const prior = progress ? store.get(sideKey) : null;
            const get = store.get(key);
            get.onsuccess = () => {
                try {
                    checkLive(signal);
                    result = get.result;
                    if (!change) return;
                    if (prior) ensure(prior.result === progress.previous, 'CONFLICT',
                        '进度内容已变化，本次修改没有覆盖原版本。请重新载入核对。');
                    const next = change(result);
                    if (progress) {
                        if (progress.raw === undefined) store.delete(sideKey);
                        else store.put(progress.raw, sideKey);
                    }
                    store.put(next, key);
                    result = next;
                } catch (cause) {
                    error = cause?.name === 'QuotaExceededError'
                        ? failure('QUOTA', '本机存储空间不足，未保存本次修改。请腾出空间后重试。')
                        : cause;
                    cancel();
                }
            };
        });
    }
    return {
        raw: (key, signal) => transaction(key, null, signal),
        rawProgress: (key, signal) => transaction(['progress', key], null, signal),
        async load(key, signal) {
            const stored = await transaction(key, null, signal);
            return stored === undefined ? emptyRecord(key) : validateRecord(stored, key);
        },
        commit(previous, next, guard, signal, progress) {
            ensure(!!progress === (JSON.stringify(previous.progress) !== JSON.stringify(next.progress)),
                'BAD_REVISION', '进度和保存索引必须一起提交。');
            return transaction(previous.key, stored => {
                checkCommit(previous, next, stored);
                guard();
                return next;
            }, signal, progress);
        },
        async close() {
            const slot = opening;
            opening = undefined;
            if (!slot) return;
            if (slot.ready) (await slot.promise).close();
            else slot.cancel?.();
        },
    };
}
