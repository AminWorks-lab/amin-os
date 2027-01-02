import { ensure, checkLive, failure, object, packageId, own, untilAborted } from './guard.js';
import { checkPresets, readPresets } from './app-presets.js';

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
    const backups = record.progressBackups;
    if (backups !== undefined && (!Array.isArray(backups) || backups.length > 3 ||
        !backups.every(row => object(row) && id(row.id) && number(row.when) && number(row.bytes) &&
            number(row.pins) && typeof row.digest === 'string' && /^[a-f0-9]{64}$/u.test(row.digest) &&
            Array.isArray(row.owners) && row.owners.length && row.owners.every(packageId)) ||
        new Set(backups.map(row => row.id)).size !== backups.length)) throw corrupt();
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
            (own(value, 'effectHistory') && (app !== 'amin.effects' || value.effectHistory !== true)) ||
            (own(value, 'prompt') && (value.prompt !== true || !value.enabled))) throw corrupt();
        if (own(value, 'scan')) {
            const scan = value.scan, name = s => typeof s === 'string' && !!s.trim() && s.length <= 512 && !/[\x00-\x1f]/u.test(s);
            if (!value.enabled || !object(scan) || !id(scan.id) || !name(scan.name) || !id(scan.at) ||
                !Number.isFinite(Date.parse(scan.at)) || !Array.isArray(scan.rows) || !scan.rows.length || scan.rows.length > 1000 ||
                scan.rows.some(row => !object(row) || !name(row.world) || !name(row.uid) || typeof row.enabled !== 'boolean' ||
                    typeof row.stamp !== 'string' || !/^[0-9a-f]{64}$/u.test(row.stamp)) ||
                new Set(scan.rows.map(row => JSON.stringify([row.world, row.uid]))).size !== scan.rows.length) throw corrupt();
        }
        if (own(value, 'analysis')) {
            const rule = value.analysis;
            if (!value.enabled || !object(rule) || !id(rule.id) || typeof rule.includeUser !== 'boolean' ||
                (own(rule, 'delivery') && rule.delivery !== 'separate' && !(rule.delivery === 'inline' && !rule.includeUser)) ||
                (own(rule, 'limit') && rule.limit !== null && (!number(rule.limit) || rule.limit < 1000 || rule.limit > 1000000)) ||
                typeof rule.route !== 'string' || !/^[0-9a-f]{64}$/u.test(rule.stamp) ||
                !Array.isArray(rule.fields) || !rule.fields.length || rule.fields.length > 120 ||
                rule.fields.some(f => !object(f) || !packageId(f.owner) || !id(f.instance) ||
                    (rule.delivery === 'inline' && f.mode === 'auto' &&
                        (f.owner !== 'amin.status' || !['number','text','boolean'].includes(f.kind))) ||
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
    function presetKey(account) {
        ensure(typeof account === 'string' && account.trim(), 'PROFILE', '无法确认当前账号，已停用应用预设。');
        return ['app-presets', account];
    }
    // Optional user-authored settings have their own account and purpose.
    // This key never aliases a chat or participates in progress restores.
    function libraryKey(account, namespace, binding) {
        ensure(typeof account === 'string' && account.trim() && (packageId(namespace) || namespace === 'prompts'),
            'PROFILE', '请先确认当前账号和模板用途。');
        if (binding) {
            ensure(packageId(namespace) && binding.owner === namespace && typeof binding.key === 'string' &&
                binding.key.trim() && id(binding.instance) && [8,32].includes(binding.limit),
                'PROFILE', '请先确认当前聊天和共用库。');
            return ['shared-library', account, namespace];
        }
        return ['settings-library', account, namespace];
    }
    function library(raw, binding) {
        if (raw === undefined) return { version: '', value: null };
        ensure(object(raw) && id(raw.version) && object(raw.value), 'BAD_LIBRARY', '本机模板记录异常，已停止写入。');
        json(raw.value);
        const capacity = binding ? binding.limit * 1024 * 1024 : 256 * 1024;
        ensure(new TextEncoder().encode(JSON.stringify(raw.value)).length <= capacity,
            'QUOTA', (binding ? '共用库最大为 ' + binding.limit + ' MiB' : '模板库最大为 256 KiB') + '，请减少条目或缩短文字。');
        return { version: raw.version, value: raw.value };
    }
    async function transaction(key, change, signal, progress, preset, binding) {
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
                reject(error || (tx.error?.name === 'QuotaExceededError'
                    ? failure('QUOTA', '本机存储空间不足，未保存本次修改。请腾出空间后重试。') : signal?.aborted
                    ? failure('EXPIRED', '原聊天已离开。')
                    : failure('STORAGE', '本机存储未确认写入，请检查可用空间后重试。')));
            };
            tx.oncomplete = () => { detach(); resolve(result); };
            const sideKey = ['progress', key];
            const vaultKey = ['progress-backups', key];
            const vault = progress?.backups ? store.get(vaultKey) : null;
            const prior = progress ? store.get(sideKey) : null;
            const oldProgress = preset?.automatic ? store.count(sideKey) : null;
            const oldBackups = preset?.automatic ? store.count(vaultKey) : null;
            // Fold the library version check into the very same write as
            // installation. Another window may have revoked the default.
            const library = preset ? store.get(presetKey(preset.account)) : null;
            // Verify the initiating installation in the SAME transaction as
            // the library. An old tab cannot outlive an uninstall/reinstall.
            const installed = binding ? store.get(binding.key) : null;
            const get = store.get(key);
            get.onsuccess = () => {
                try {
                    checkLive(signal);
                    result = get.result;
                    if (installed) {
                        const chat = installed.result, app = chat?.apps?.[binding.owner];
                        ensure(chat?.key === binding.key && app?.enabled === true && app.instance === binding.instance,
                            'EXPIRED', '发起操作的应用已停用或重新安装，请重新打开。');
                    }
                    if (!change) return;
                    if (preset?.automatic) ensure(result === undefined && !oldProgress.result && !oldBackups.result,
                        'CONFLICT', '发现原有记录，未自动安装应用。');
                    if (library) checkPresets(readPresets(library.result), preset.token);
                    if (prior) ensure(prior.result === progress.previous, 'CONFLICT',
                        '进度内容已变化，本次修改没有覆盖原版本。请重新载入核对。');
                    if (vault) ensure(sameBackups(vault.result ?? [], progress.backups.previous), 'CONFLICT',
                        '近期备份已发生变化，请重读后再试。');
                    const next = change(result);
                    if (vault && !progress.backups.verifyOnly) {
                        if (progress.backups.records.length) store.put(progress.backups.records, vaultKey);
                        else store.delete(vaultKey);
                    }
                    if (progress && progress.raw !== progress.previous) {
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
        rawBackups: (key, signal) => transaction(['progress-backups', key], null, signal),
        async readLibrary(account, namespace, signal, binding) {
            const key = libraryKey(account, namespace, binding);
            return library(await transaction(key, null, signal, undefined, undefined, binding), binding);
        },
        writeLibrary(account, namespace, version, change, guard, signal, binding, validate) {
            const key = libraryKey(account, namespace, binding);
            const next = library(structuredClone(change), binding);
            ensure(next.version && next.version !== version, 'BAD_REVISION', '模板版本无效。');
            return transaction(key, current => {
                const stored = library(current, binding);
                ensure(stored.version === version, 'CONFLICT',
                    binding ? '其他窗口已修改共用库，请重读后再保存。' : '模板库已变化，请刷新后再试。');
                // Validate the actual record in the transaction as well. Its
                // payload can be damaged without changing its revision.
                if (stored.value !== null) validate?.(stored.value);
                guard();
                return next;
            }, signal, undefined, undefined, binding);
        },
        async loadPresets(account, signal) {
            return readPresets(await transaction(presetKey(account), null, signal));
        },
        savePresets(account, token, next, guard, signal) {
            const copy = readPresets(structuredClone(next));
            ensure(copy.token && copy.token !== token, 'BAD_REVISION', '应用预设版本无效。');
            return transaction(presetKey(account), current => {
                checkPresets(readPresets(current), token);
                guard();
                return copy;
            }, signal);
        },
        async load(key, signal) {
            const stored = await transaction(key, null, signal);
            return stored === undefined ? emptyRecord(key) : validateRecord(stored, key);
        },
        commit(previous, next, guard, signal, progress, preset) {
            const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
            const vault = progress?.backups;
            ensure((vault ? same(next.progressBackups, vault.index) && vault.records.length === vault.index.length &&
                (!vault.verifyOnly || sameBackups(vault.previous, vault.records)) :
                same(previous.progressBackups, next.progressBackups)) &&
                (!!progress === (!same(previous.progress, next.progress) || !!vault)) &&
                (!vault || !same(previous.progress, next.progress) || progress.previous === progress.raw),
                'BAD_REVISION', '进度和保存索引必须一起提交。');
            return transaction(previous.key, stored => {
                checkCommit(previous, next, stored);
                guard();
                return next;
            }, signal, progress, preset);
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

// Compare the large JSON strings directly. Escaping 3 x 12 MiB twice inside
// the IDB transaction would create several additional full-size copies.
export function sameBackups(a, b) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => {
        if (!object(item) || !object(b[i])) return false;
        const { raw, ...meta } = item, { raw: other, ...rest } = b[i];
        return raw === other && JSON.stringify(meta) === JSON.stringify(rest);
    });
}
