export function failure(code, message) {
    return Object.assign(new Error(message), { code });
}

export function ensure(condition, code, message) {
    if (!condition) throw failure(code, message);
}

export function checkLive(signal) {
    ensure(!signal?.aborted, 'EXPIRED', '操作已经取消，或原聊天已切换。');
}

export function unfinished(memory) {
    return Boolean(memory?.draft && memory.draft.dirty !== false ||
        memory?.floorDrafts instanceof Map && [...memory.floorDrafts.values()].some(item => item && item.dirty !== false));
}

export function connect(signal, controller) {
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    return () => signal?.removeEventListener('abort', abort);
}

export function untilAborted(value, signal) {
    checkLive(signal);
    return new Promise((resolve, reject) => {
        const stop = () => reject(failure('EXPIRED', '这次操作已停止。'));
        signal.addEventListener('abort', stop, { once: true });
        Promise.resolve(value).then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    });
}

export function uniqueId() {
    if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
    return [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('');
}

export const object = value => value !== null && typeof value === 'object' &&
    !Array.isArray(value) && [null, Object.prototype].includes(Object.getPrototypeOf(value));
export const own = (o, key) => Object.prototype.hasOwnProperty.call(o, key);
export const packageId = value => typeof value === 'string' && value.length <= 100 &&
    /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/u.test(value);
