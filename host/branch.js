import { ensure, failure } from '../core/guard.js';

// The source session is normally disposed before branchChat resolves. Hold
// only live sessions here, never grant the source a general session lookup.
const receivers = new Set(), arrivals = new Set();
export function registerBranchReceiver(receiver) {
    const { signal } = receiver;
    if (signal.aborted) return;
    receivers.add(receiver);
    signal.addEventListener('abort', () => receivers.delete(receiver), { once: true });
    for (const arrive of arrivals) arrive(receiver);
}

export function waitForBranch(matches, timeout) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            arrivals.delete(arrive);
            reject(failure('BRANCH_TIMEOUT', '没有等到对应的新聊天。可回到原存档重试收纳，或手动导出分支副本。'));
        }, timeout);
        function arrive(receiver) {
            if (receiver.signal.aborted || !matches(receiver.scope.key)) return;
            clearTimeout(timer);
            arrivals.delete(arrive);
            resolve(receiver);
        }
        arrivals.add(arrive);
        for (const receiver of receivers) arrive(receiver);
    });
}

export async function branchHost(load = () => import('/scripts/bookmarks.js')) {
    const unsupported = '当前酒馆没有可用的新建分支接口。仍可导出分支副本。';
    let api;
    try { api = await load(); }
    catch { throw failure('BRANCH_HOST', unsupported); }
    ensure(typeof api?.branchChat === 'function', 'BRANCH_HOST', unsupported);
    return index => api.branchChat(index);
}

// One irreversible call per checkpoint, including across tabs and reloads.
// Only hashes and operation states go to disk. A failed storage check must
// happen before the host call. Never emulate a branch by truncating a chat.
export function withBranchReceipt(id, run, locks = globalThis.navigator?.locks, store = globalThis.localStorage) {
    const key = 'amin.branch.v1.' + id;
    ensure(locks?.request && store, 'BRANCH_STORAGE', '酒馆无法保护分支免于重复创建，请导出分支副本。');
    return locks.request(key, { ifAvailable: true }, lock => {
        ensure(lock, 'BUSY', '正在处理这个检查点的分支，请勿重复操作。');
        function read() {
            try { return store.getItem(key); }
            catch { throw failure('BRANCH_STORAGE', '无法读取分支记录。请先核对酒馆中的聊天列表。'); }
        }
        function write(value) {
            try {
                if (value === null) store.removeItem(key);
                else store.setItem(key, value);
                if (read() === value) return;
            } catch { /* Fail closed, including when storage is full. */ }
            throw failure('BRANCH_STORAGE', '无法核对分支记录。请查看酒馆中的聊天列表。');
        }
        return run(read(), write);
    });
}
