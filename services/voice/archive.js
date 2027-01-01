import { createVoiceLibrary } from '../../host/voice-library.js';
import { uuid } from './cloud.js';
import { route } from './engine.js';
import { normalize, settingsView, safeSource } from './config.js';
import { otherLibraries } from './other.js';

const sessions = new WeakMap();

export function createArchive({ session, scopeKey, voiceEpoch, verifyVoice, library, getSettings, check, stop, lifetime,
    confirm, libraryFor }) {
    let state = sessions.get(session);
    if (!state || state.scopeKey !== scopeKey || state.voiceEpoch !== voiceEpoch) {
        state = { scopeKey, voiceEpoch, memory: new Map() };
        sessions.set(session, state);
    }
    let store = library;
    if (!store && scopeKey) {
        // Some privacy modes throw even when accessing the IDB factory.
        try {
            if (globalThis.indexedDB) store = createVoiceLibrary(scopeKey, undefined, undefined, { voiceEpoch });
        } catch { store = null; }
    }
    const read = () => state.config ?? getSettings?.() ?? null;
    function invalidate() {
        state.config = state.retry = undefined;
        state.memory.clear();
        throw Object.assign(Error('朗读应用状态已变化，请重新载入。'), { code: 'VOICE_EXPIRED' });
    }
    async function verify(signal = lifetime) {
        signal.throwIfAborted();
        check();
        if (sessions.get(session) !== state) invalidate();
        if (verifyVoice) {
            try {
                if (await verifyVoice(signal) === false) throw Error();
            } catch (error) {
                signal.throwIfAborted();
                if (error?.code === 'STORAGE') throw Object.assign(Error('无法核对朗读会话，请稍后重试。'), { code: 'STORAGE' });
                invalidate();
            }
        }
        check();
        signal.throwIfAborted();
        if (sessions.get(session) !== state) invalidate();
    }
    function checkFailure(error, signal) {
        signal.throwIfAborted();
        if (error?.code === 'VOICE_EXPIRED') invalidate();
    }
    async function begin(signal) {
        await verify(signal);
        // Standalone clients have no core epoch. Bind before the request so
        // a clear during synthesis cannot be mistaken for a new session.
        if (voiceEpoch === undefined && store?.verify) {
            try { await store.verify(signal); }
            catch (error) { checkFailure(error, signal); throw Error('无法确认音频库版本'); }
        }
    }

    async function settings() {
        check();
        try {
            const config = read();
            return settingsView(config, state.config ? 'session' : config ? 'legacy' : 'none');
        } catch { return settingsView(null, 'none'); }
    }
    async function configure(value) {
        check();
        const next = value === null ? null : normalize(structuredClone(value));
        stop();
        state.config = next;
        return settings();
    }
    async function history() {
        await verify();
        let rows = [];
        try { rows = await store?.list(lifetime) ?? []; }
        catch (error) {
            checkFailure(error, lifetime);
            if (!state.memory.size) throw Error('无法读取本机音频库');
        }
        await verify();
        for (const { blob, ...metadata } of state.memory.values()) rows.push(metadata);
        return structuredClone(rows.sort((a, b) => b.updatedAt - a.updatedAt));
    }
    async function lookup(id, signal = lifetime) {
        await verify(signal);
        if (typeof id !== 'string' || !id) throw Error('无效音频编号');
        let item;
        try {
            item = state.memory.get(id);
            if (!item) item = await store?.get(id, signal);
        } catch (error) { checkFailure(error, signal); throw Error('无法读取本机音频库'); }
        await verify(signal);
        if (!item || item.id !== id) throw Error('音频不存在或已删除');
        return item;
    }
    async function remove(id) {
        await verify();
        if (typeof id !== 'string' || !id) throw Error('无效音频编号');
        if (state.memory.delete(id)) return;
        try { await store?.remove(id, lifetime); }
        catch (error) { checkFailure(error, lifetime); throw Error('删除音频失败'); }
        check();
    }
    async function save(blob, { type, text, speed, volume, pauseMs, batch, position, total }, rate, config, source, signal) {
        await verify(signal);
        const { provider } = config;
        const profile = config.profiles?.[type];
        const emotion = provider === 'volcengine' ? profile?.volcEmotion :
            provider === 'azuma' ? '' : profile?.emotion ?? '日常';
        const item = {
            id: uuid(), type, text, speed, volume, pauseMs, rate, provider,
            emotion: typeof emotion === 'string' ? emotion : '',
            voiceName: provider === 'volcengine' ? config.cloud.speaker : route(config).name,
            updatedAt: Date.now(), size: blob.size, source: safeSource(source), temporary: false, blob,
        };
        if (typeof batch === 'string' && Number.isSafeInteger(position) && Number.isSafeInteger(total) &&
            position >= 1 && position <= total) Object.assign(item, { batch, position, total });
        if (store) {
            try {
                await store.put(item, signal);
                return false;
            } catch (error) { checkFailure(error, signal); }
        }
        await verify(signal);
        item.temporary = true;
        state.memory.set(item.id, item);
        return true;
    }
    function retry(id) {
        if (!id || state.retry?.id !== id) throw Error('重试已失效，请重新选择段落');
        return state.retry;
    }
    function result(failed, total, temporary, source, retryId) {
        if (retryId === state.retry?.id || failed.length) state.retry = undefined;
        if (failed.length) state.retry = {
            id: uuid(), source,
            parts: failed.map(({ text, type, speed, volume, pauseMs, batch, position, total }) =>
                ({ text, type, speed, volume, pauseMs, batch, position, total })),
        };
        return { failed: failed.length, total, temporary, retryId: failed.length ? state.retry.id : undefined };
    }
    const other = otherLibraries({ scopeKey, store, lifetime, verifyVoice, confirm, verify, libraryFor });
    return {
        other,
        read, lookup, save, retry, result, begin, verify,
        consume(id) { retry(id); state.retry = undefined; },
        api: { settings, configure, history, remove, download: async id => (await lookup(id)).blob, ...other.api },
    };
}
