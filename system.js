import { catalog, contracts, presetExamples } from './catalog.js';
import { createDirectory } from './core/directory.js';
import { openSession } from './core/session.js';
import { createStorage } from './core/storage.js';
import { bindServices, watchTavern } from './host/tavern.js';
import { createFloors } from './host/floors.js';
import { watchPrompts } from './host/prompts.js';
import { createShell } from './ui/shell.js';

export function startPlatform({ document, getContext, surface, preview = false,
    storage = createStorage(), directory = createDirectory(catalog, contracts), channel } = {}) {
    let disposed = false, session, active, life, pending, initializedLoad;
    let turns, stopWatching, serial = 0;
    const drafts = new Map();
    const sessions = new Map();
    const shell = createShell({ document, directory, preview, presetExamples,
        retry: () => watcher.reload(),
        getLatestFloor: id => floors.latest(id),
        openLatestFloor: id => floors.openLatest(id),
        hasFloorSingle: id => floors.getSingle(id),
        closeFloorSingle: (id, record) => floors.closeSingle(id, record),
        exportRaw: () => storage.raw(active.key, life.signal),
    });
    const floors = createFloors(document, surface, shell.openApp, error => {
        shell.show();
        shell.report({ text: error.message, error: true });
    }, { session: () => session, styleURL: shell.styleURL,
        summary: ({ index, scope }) => scope === active && turns?.labels.get(index),
        summaryVersion: () => turns, beforeSingle: (id, signal, check) => shell.closeSingle(id, signal, check),
        confirm: shell.confirm,
        openSummary: shell.openSummary, openHistory: shell.openHistory });
    function floorPrefs(owner) {
        const prefs = owner.appearance?.() || {};
        // 0.8.0 persisted false on unrelated desktop edits. Only an explicit
        // new preference should move future launches out of the message.
        return { ...prefs, floorWindows: prefs.floorMode !== 'window' };
    }
    function clearTurns() {
        serial++;
        stopWatching?.();
        stopWatching = turns = null;
    }
    function syncTurns() {
        const target = session, number = ++serial;
        const apply = result => {
            if (disposed || session !== target || number !== serial) return;
            stopWatching?.();
            turns = result;
            stopWatching = result?.labels.size ? active.observeSelection?.(result.verifySelection) : null;
            floors.reset(active, target.snapshot().apps, floorPrefs(target));
        };
        // Expired/ambiguous candidates do not display badges from another
        // path. Opening a progress app still offers the normal recovery UI.
        void target.turnSummaries().then(apply, () => apply(null)).catch(() => {});
    }
    function changed() {
        if (!session || disposed) return;
        try {
            const { apps } = session.snapshot();
            floors.reset(active, apps, floorPrefs(session));
            shell.changed();
            syncTurns();
        } catch (error) {
            if (error.code !== 'EXPIRED') shell.report({ text: '更新界面失败，请重新打开。', error: true });
        }
    }
    function transition(next) {
        clearTurns();
        if (!next || next.key !== active?.key || next.reason === 'chat') sessions.clear();
        session = null;
        life?.abort();
        const task = life = new AbortController();
        active = next;
        if (disposed) return;
        floors.reset(null);
        shell.setScope(next, null, task.signal);
        if (!next) return;
        if (!drafts.has(next.key)) drafts.set(next.key, new Map());
        pending = openSession({
            scope: next, storage, directory, contracts, signal: task.signal, drafts: drafts.get(next.key),
            firstLoad: next.chatLoad !== initializedLoad,
            confirm: shell.confirm, bindServices, changed, openApp: shell.openApp, sessions,
            report: notice => { if (!task.signal.aborted) shell.report(notice); },
            sharedChanged(account, owner, version, desktop) {
                try { channel?.postMessage({ type:'shared-library', account, owner, version }); }
                catch { /* instance and version checks also run in storage */ }
                if (desktop && !task.signal.aborted && session) shell.changed();
            },
            committed(key, token) {
                try { channel?.postMessage({ key, token }); } catch { /* storage still checks versions */ }
            },
        }).then(ready => {
            if (task.signal.aborted) return;
            next.assertActive();
            initializedLoad = next.chatLoad;
            session = ready;
            shell.setScope(next, session, task.signal);
            changed();
            if (next.completed) void ready.afterReply().catch(error => {
                if (!task.signal.aborted) shell.report({ error: true, text: '本楼分析未启动。' + error.message });
            });
            return ready;
        }).catch(error => {
            if (!task.signal.aborted) shell.setScope(next, null, task.signal, error);
        });
    }
    const watcher = watchTavern(getContext, transition, {
        beforeRegenerate() {
            const message = turns?.reminder();
            if (message) shell.remind(message);
        },
    });
    const prompts = watchPrompts({
        getContext, current: () => active,
        async provideWorld(request) {
            const ready = session ?? await pending;
            if (!ready || request.scope !== active) return null;
            return ready.worldScan(request.signal);
        },
        async provide(request) {
            const ready = session ?? await pending;
            if (!ready || request.scope !== active || !ready.hasPrompts() && !ready.hasInline()) return null;
            return ready.generationMaterials({ signal: request.signal, excludeLast: request.excludeLast });
        },
        report: notice => { if (!disposed && active) shell.report(notice); },
    });
    if (channel) channel.onmessage = ({ data }) => {
        if (data?.type === 'shared-library') {
            // A library change never reloads an editor or its unsaved form.
            if (active && active.accountKey === data.account && typeof data.owner === 'string' &&
                session?.externalLibraryChange(data.owner)) shell.changed();
            return;
        }
        if (active && active.key === data?.key && (!session || !session.isCurrent(data.token))) watcher.reload();
    };
    const ui = {
        open: () => shell.show(), close: () => shell.hide(),
        openApp: id => shell.openApp(id),
        dispose() {
            if (disposed) return;
            disposed = true;
            clearTurns();
            prompts.dispose();
            watcher.dispose();
            shell.dispose();
            floors.dispose();
            drafts.clear();
            channel?.close();
            void storage.close?.();
        },
    };
    watcher.start();
    return ui;
}
