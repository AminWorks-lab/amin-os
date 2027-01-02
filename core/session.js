import { checkLive, connect, ensure, failure, own, unfinished, uniqueId, untilAborted } from './guard.js';
import { validateRecord, sameBackups } from './storage.js';
import { checkPresets, editPresets, presetPlan } from './app-presets.js';
import { bindCompletion } from '../host/completion.js';
import { selection } from '../host/selection.js';
import { registerBranchReceiver } from '../host/branch.js';
import { pages } from '../ui/pages.js';

// Keep a newly observed ambiguity through rapid A -> B -> A transitions,
// including the interval before its small local transaction finishes.
const observations = new WeakMap();

// A session belongs to exactly one load of one chat. Even a return to the same
// chat gets a new signal and new service instances. Only plain drafts can outlive it.
export async function openSession({ scope, directory, contracts, storage, signal, drafts,
    confirm, bindServices, changed, report, committed, sharedChanged, openApp, sessions = new Map(), clearAudio, firstLoad = true }) {
    const { key } = scope;
    const guard = () => { checkLive(signal); scope.assertActive(); };
    guard();
    const assertCompleted = scope.completed && (scope.assertCompleted ?? bindCompletion(() => scope.context().chat));
    let state = validateRecord(await storage.load(key, signal), key);
    guard();
    for (const [id, cached] of drafts) {
        if (!state.apps[id]?.enabled || state.apps[id].instance !== cached.instance) drafts.delete(id);
    }
    const runtimes = new Map(), listeners = new Set(), calls = new Set();
    const blocked = new Set(), retiring = new Set();
    let queue = Promise.resolve(), progress, completed = false;
    const approvals = new WeakMap();
    const automatic = new Map();
    const withdrawing = new Set();
    if (!observations.has(drafts)) observations.set(drafts, new Map());
    const byChat = observations.get(drafts);
    if (!byChat.has(key)) byChat.set(key, new Set());
    const uncertain = byChat.get(key);
    for (const hash of state.uncertain ?? []) uncertain.add(hash);
    let recording = false;
    function persistObservations() {
        if (!state.progress || recording || ![...uncertain].some(hash => !state.uncertain?.includes(hash))) return;
        recording = true;
        void serialize(next => {
            ensure(next.progress, 'EXPIRED', '进度已清除。');
            next.uncertain = [...uncertain];
        }).then(() => {
            recording = false;
            persistObservations();
        }, error => {
            recording = false;
            if (!signal.aborted && error.code !== 'EXPIRED') report({ error: true,
                text: '本机未能记录同文候选冲突。请先区分候选，再删除或重开聊天。' });
        });
    }
    const progressScope = Object.assign(Object.create(scope), { uncertain, noteCollision: persistObservations });

    // A pre-history grant covered individual active rules only. Full history
    // requires the one-time review for this chat, including on a preset grant.
    const effectsId = 'amin.effects';
    const effectsDisclosure = '能力面板会提供已发动能力的规则（留空用发动时的原文）、使用者、目标、指令和全部变更，包括旧记录、暂停、解除和到期经过。';
    function allowPrompt(next, id) {
        next.apps[id].prompt = true;
        if (id === effectsId) next.apps[id].effectHistory = true;
    }
    async function getProgress() {
        guard();
        if (!progress) {
            progress = import('../services/progress/index.js').then(({ createProgress }) => createProgress({
                scope: progressScope, directory, storage, signal, confirm, drafts, report,
                openApp, shortcutState: () => { guard(); return state; },
                shortcutEnabled: id => !retiring.has(id) && state.apps[id]?.enabled &&
                    directory.compatible(state, id),
                backups() { guard(); return structuredClone(state.progressBackups ?? []); },
                checkpoints() { guard(); return structuredClone(state.checkpoints ?? {}); },
                setCheckpoints(config, check) {
                    const copy = structuredClone(config);
                    return serialize(next => { next.checkpoints = copy; }, check);
                },
                current: () => { guard(); return state.progress; },
                commit(change, verify, after) {
                    return serialize(next => {
                        if (typeof change.effectPrompt === 'boolean') {
                            access(effectsId);
                            ensure(!withdrawing.has(effectsId) && !retiring.has(effectsId),
                                'EXPIRED', '能力面板正在停用或关闭正文提示。');
                            if (change.effectPrompt) allowPrompt(next, effectsId);
                            else {
                                next.apps[effectsId].effectHistory = true;
                                delete next.apps[effectsId].prompt;
                            }
                        }
                        if (change.dropPreferences && next.preferences) delete next.preferences[change.dropPreferences];
                        if (change.backups) next.progressBackups = change.backups.index;
                        if (change.meta) {
                            next.progress = change.meta;
                            const held = new Set([...uncertain, ...(change.uncertain ?? [])]);
                            if (held.size) next.uncertain = [...held];
                        } else {
                            delete next.progress;
                            delete next.uncertain;
                        }
                        return () => {
                            if (!change.meta) uncertain.clear();
                            else for (const hash of state.uncertain ?? []) uncertain.add(hash);
                            after();
                        };
                    }, verify, change);
                },
            })).catch(error => { progress = undefined; throw error; });
        }
        const service = await progress;
        guard();
        return service;
    }

    function access(id, instance) {
        guard();
        const app = state.apps[id];
        ensure(app?.enabled && (!instance || app.instance === instance) && directory.compatible(state, id),
            'UNAVAILABLE', '这个应用已停用、更新或卸载，请重新打开。');
        return app.instance;
    }
    function notifyChange() {
        if (signal.aborted) return;
        for (const listener of [...listeners]) {
            try { listener(); } catch { listeners.delete(listener); }
        }
        changed();
    }
    function stop(id) {
        automatic.get(id)?.abort();
        automatic.delete(id);
        const runtime = runtimes.get(id);
        if (!runtime) return;
        runtimes.delete(id);
        runtime.control.abort();
        try { runtime.app?.dispose?.(); } catch { /* release the other resources regardless */ }
        try { runtime.services?.dispose?.(); } catch { /* already isolated */ }
    }
    const cancelCalls = matches => {
        for (const call of [...calls]) if (matches(call)) call.control.abort();
    };
    signal.addEventListener('abort', () => {
        // Only copy unfinished edits, detached from the capabilities of this
        // session. A late callback holding its scratch object cannot edit A'
        // after A -> B -> A, even before the next session finishes loading.
        for (const [id, cached] of drafts) {
            const { draft, floorDrafts } = cached.memory;
            if (!unfinished(cached.memory)) drafts.delete(id);
            else {
                try {
                    const memory = {};
                    if (draft && draft.dirty !== false) memory.draft = structuredClone(draft);
                    if (floorDrafts instanceof Map) memory.floorDrafts = structuredClone(new Map(
                        [...floorDrafts].filter(([, item]) => item && item.dirty !== false)));
                    drafts.set(id, { instance: cached.instance, memory });
                }
                catch { drafts.delete(id); }
            }
        }
        cancelCalls(() => true);
        for (const id of [...runtimes.keys()]) stop(id);
        listeners.clear();
    }, { once: true });

    const hasProgress = id => !!state.progress?.owners?.[id] ||
        !!state.progressBackups?.some(row => row.owners.includes(id));
    function snapshot() {
        guard();
        return {
            key, label: scope.label, revision: state.revision,
            apps: directory.list().map(m => ({
                ...m, installed: !!state.apps[m.id], enabled: !!state.apps[m.id]?.enabled,
                floorVisible: m.surfaces.includes('floor') && state.apps[m.id]?.floorVisible !== false,
                compatible: directory.compatible(state, m.id),
                clearing: state.audioPending?.app === m.id,
                promptEnabled: !!state.apps[m.id]?.prompt,
                scanCount: state.apps[m.id]?.scan?.rows.length ?? 0,
                analysisCount: state.apps[m.id]?.analysis?.fields.length ?? 0,
                hasData: own(state.data, m.id) || hasProgress(m.id) || !!state.preferences?.[m.id],
                progressSaves: m.stores.includes('progress') ? state.progress?.pins || 0 : undefined,
                versionSaved: m.stores.includes('progress') ? state.progress?.revision || 0 : state.data[m.id]?.version || 0,
                bytes: (state.data[m.id] ? new TextEncoder().encode(JSON.stringify(state.data[m.id].value)).byteLength :
                    state.progress?.owners?.[m.id]?.bytes || 0) + (state.preferences?.[m.id] ?
                    new TextEncoder().encode(JSON.stringify(state.preferences[m.id])).byteLength : 0),
                running: !!runtimes.get(m.id)?.app, draft: unfinished(drafts.get(m.id)?.memory),
                providers: m.automation ? directory.providers(state, m.id, m.automation.name) : [],
                linked: state.grants[m.id]?.target ?? null,
            })),
            calls: [...calls].map(c => ({ source: c.source, target: c.target, auto: !!c.grant })),
        };
    }

    function serialize(mutate, verify = guard, attachment, preset) {
        const task = queue.then(async () => {
            verify();
            const previous = state, next = structuredClone(previous);
            const after = mutate(next);
            if (!previous.revision && scope.ensureProfile) await scope.ensureProfile();
            verify();
            next.revision++;
            next.token = uniqueId();
            validateRecord(next, key);
            verify();
            try { await storage.commit(previous, next, verify, signal, attachment, preset); }
            catch (error) {
                // Losing the acknowledgement must not cause a second restore.
                // Reconcile only the exact proposed transaction, never just its number.
                guard();
                if (!attachment || !storage.raw || error?.code === 'CONFLICT') throw error;
                let stored, body;
                try {
                    stored = await storage.raw(key, signal);
                    body = await storage.rawProgress(key, signal);
                    if (attachment.backups && !sameBackups((await storage.rawBackups(key, signal)) ?? [],
                        attachment.backups.records)) throw error;
                } catch { throw error; }
                guard();
                if (JSON.stringify(stored) !== JSON.stringify(next) || body !== attachment.raw) throw error;
            }
            committed?.(key, next.token);
            // A view may have closed after IDB committed. Update the still
            // live session's revision even when that one view is now stale.
            guard();
            state = next;
            after?.();
            if (!preset?.automatic) notifyChange();
        });
        queue = task.catch(() => {});
        return task;
    }

    // Audio blobs live in a different database. First revoke the old writer
    // epoch. A failure between the two databases leaves a visible retry and
    // prevents a delayed old tab from clearing a newly installed library.
    async function clearLibrary(id, inactive) {
        if (!state.audioPending) {
            await serialize(next => {
                ensure(!next.apps[id] && next.preferences?.[id] && !next.audioPending,
                    'DENIED', '请先卸载本聊天中的朗读应用。');
                next.audioPending = { app: id, previous: next.voiceEpoch ?? '' };
                next.voiceEpoch = uniqueId();
            }, inactive);
        }
        const pending = state.audioPending, epoch = state.voiceEpoch;
        const check = () => {
            inactive();
            ensure(pending?.app === id && state.audioPending?.app === id && epoch === state.voiceEpoch,
                'EXPIRED', '音频清除状态已变化，请重新核对。');
        };
        check();
        const stored = await storage.load(key, signal);
        check();
        ensure(stored.audioPending?.app === id && stored.voiceEpoch === epoch, 'CONFLICT', '音频库已在其他窗口变化。');
        try {
            const clear = clearAudio ?? (await import('../host/voice-library.js')).clearVoiceLibrary;
            check();
            await clear(key, signal, { previous: pending.previous, next: epoch });
        } catch {
            check();
            throw failure('STORAGE', '音频库未确认清空，原操作可重试。请稍后到数据页继续清除。');
        }
        await serialize(next => {
            delete next.audioPending;
            delete next.data[id];
            delete next.preferences[id];
            return () => {
                sessions.delete(id);
                drafts.delete(id);
                report({ text: '已清除本聊天的朗读资料与音频库。' });
            };
        }, check);
    }

    function installRecords(next, ids) {
        for (const id of ids) {
            const { manifest } = directory.get(id);
            ensure(next.audioPending?.app !== id, 'BUSY', '请先在数据页继续上次未完成的音频清除，再重新安装。');
            ensure(!next.apps[id] && directory.compatible(next, id), 'INCOMPATIBLE', '应用已安装或保留资料不兼容。');
            next.apps[id] = { instance: uniqueId(), enabled: true };
            // A separately stored audio library must remain clearable even
            // if the first playback never saved a text document.
            if (manifest.permissions.includes('voice')) {
                (next.preferences ??= {})[id] ??= { version: 1, value: null };
            }
        }
    }
    function installMany(ids, ready, preset) {
        return serialize(next => {
            installRecords(next, ids);
            if (ids.some(id => directory.get(id).manifest.permissions.includes('modelSettings'))) {
                const cleared = invalidateAnalysis(next, '', true);
                if (cleared) return cleared;
            }
            return () => report({ text: preset?.automatic
                ? '已按「' + preset.name + '」安装 ' + ids.length + ' 个应用。可在应用中心单独调整。'
                : '已为本聊天安装 ' + ids.length + ' 个应用。' });
        }, ready, undefined, preset);
    }
    async function installSelected(selected) {
        guard();
        ensure(selected === undefined || Array.isArray(selected) && selected.every(id => typeof id === 'string'),
            'INVALID_INPUT', '请重新选择应用。');
        const base = state.token;
        const ready = () => {
            guard();
            ensure(base === state.token, 'EXPIRED', '应用或资料已更新，请重新选择。');
        };
        const choices = snapshot().apps.filter(m => !m.installed && m.compatible && !m.clearing &&
            (!selected || selected.includes(m.id)));
        ensure(choices.length, 'UNAVAILABLE', '当前没有可选装的应用。');
        const chosen = await confirm({
            title: '为这段聊天选装应用',
            description: scope.label + '。只安装勾选的工具。原有资料保留，自动运行和外发仍需另外授权。',
            choices: choices.map(m => ({ title: m.name + (m.hasData ? ' · 有保留资料' : ''),
                text: m.description || m.name })), accept: '安装到本聊天', signal,
        });
        if (chosen === false) return false;
        ready();
        ensure(Array.isArray(chosen) && chosen.length && new Set(chosen).size === chosen.length &&
            chosen.every(n => Number.isInteger(n) && n >= 0 && n < choices.length),
            'INVALID_INPUT', '请重新选择要安装的应用。');
        await installMany(chosen.map(index => choices[index].id), ready);
        return true;
    }

    const account = scope.accountKey;
    const libraryAccess = !!(typeof account === 'string' && account.trim() && storage.readLibrary && storage.writeLibrary);
    let desktopEpoch = 0;
    function externalLibraryChange(owner) {
        if (!libraryAccess || signal.aborted || !state.apps[owner]?.enabled || retiring.has(owner) ||
            !directory.compatible(state, owner)) return false;
        const m = directory.get(owner).manifest;
        if (!m.permissions.includes('sharedLibrary')) return false;
        if (m.sharedDesktop) desktopEpoch++;
        if (runtimes.has(owner)) report?.({ text: m.name + '的共用库已在其他窗口更新，请重读或重新打开后查看。' });
        return !!m.sharedDesktop;
    }
    // Shared definitions use a separate account record and a per-app schema.
    // They never enter the chat preferences, progress graph or AI grant.
    function settingsLibrary(namespace, active, parent, registration) {
        if (!libraryAccess) return undefined;
        const binding = registration && Object.freeze({
            key, owner: namespace, instance: access(namespace), limit: registration.manifest.libraryMiB ?? 8,
        });
        async function validator() {
            const { validateSharedLibrary } = await registration.loadLibrary();
            ensure(typeof validateSharedLibrary === 'function', 'BAD_LIBRARY', '应用缺少共用库校验器。');
            return value => ensure(validateSharedLibrary(value) !== false, 'BAD_LIBRARY', '共用库格式异常，原资料已保留。');
        }
        async function run(caller, task, check) {
            const control = new AbortController();
            const detach = [connect(parent, control), connect(caller, control)];
            const ready = () => {
                active();
                checkLive(control.signal);
                check?.();
            };
            try {
                ready();
                const result = await task(control.signal, ready);
                ready();
                return result;
            } finally { for (const unbind of detach) unbind(); }
        }
        return Object.freeze({
            read: (caller, check) => run(caller, async (signal, ready) => {
                const item = await storage.readLibrary(account, namespace, signal, binding);
                ready();
                if (binding && item.value !== null) (await validator())(item.value);
                return item;
            }, check),
            write(value, version, caller, check) {
                return run(caller, async (signal, ready) => {
                    const next = { value: structuredClone(value), version: uniqueId() };
                    const validate = binding && await validator();
                    if (validate) {
                        ready();
                        validate(next.value);
                    }
                    // A settings template may be the first write in a fresh
                    // profile, before there is any app or chat record.
                    await scope.ensureProfile?.();
                    ready();
                    await storage.writeLibrary(account, namespace, version, next, ready, signal, binding, validate);
                    if (binding) {
                        if (registration.manifest.sharedDesktop) desktopEpoch++;
                        try { sharedChanged?.(account, namespace, next.version, registration.manifest.sharedDesktop); }
                        catch { /* a display refresh cannot invalidate a committed write */ }
                    }
                    return { version: next.version };
                }, check);
            },
            confirm: ({ signal, title, description, preview, accept, dangerous }) =>
                run(signal, scopeSignal => untilAborted(confirm({
                    title, description, preview, accept, dangerous: !!dangerous, signal: scopeSignal,
                }), scopeSignal)),
        });
    }
    async function readLibrary(caller) {
        guard();
        checkLive(caller);
        const library = await storage.loadPresets(account, signal);
        guard();
        checkLive(caller);
        return library;
    }
    async function installPreset(library, id, revision, caller, automatic = false) {
        const ready = () => {
            guard();
            checkLive(caller);
            ensure(state.revision === revision, 'CONFLICT', '本聊天的应用或资料已变化，请重新核对。');
        };
        ready();
        const preset = library.entries.find(entry => entry.id === id);
        ensure(preset, 'PRESET_CHANGED', '应用预设已变化，请重新载入。');
        const plan = presetPlan(preset, snapshot().apps);
        if (!plan.add.length && !plan.unavailable.length) return false;
        ensure(plan.add.length, 'UNAVAILABLE', '预设中的应用暂时不可用，可在应用中心修改预设。');
        await installMany(plan.add.map(item => item.id), ready, {
            account, token: library.token, name: preset.name, automatic,
        });
        if (plan.unavailable.length) report({ text: '已安装 ' + plan.add.length + ' 个应用，跳过不可用的' +
            plan.unavailable.join('、') + '。' });
        return true;
    }
    const presets = account && storage.loadPresets && storage.savePresets ? Object.freeze({
        read: readLibrary,
        async edit(command, caller = signal) {
            const input = structuredClone(command);
            const ready = () => { guard(); checkLive(caller); };
            const library = await readLibrary(caller);
            const next = editPresets(library, input, directory);
            await scope.ensureProfile?.();
            ready();
            await storage.savePresets(account, library.token, next, ready, signal);
            ready();
            return next;
        },
        async apply({ token, id, revision }, caller = signal) {
            const library = await readLibrary(caller);
            checkPresets(library, token);
            return installPreset(library, id, revision, caller);
        },
    }) : null;

    function manage(id, operation) {
        guard();
        const { manifest } = directory.get(id);
        const expected = state.apps[id]?.instance;
        const inactive = () => {
            guard();
            ensure(state.apps[id]?.instance === expected, 'EXPIRED', '应用状态已变化，请重新操作。');
        };
        if (operation === 'clear' && manifest.permissions.includes('voice') && (state.preferences?.[id] || clearAudio)) {
            return clearLibrary(id, inactive);
        }
        if (operation === 'clear' && manifest.stores.includes('progress') && hasProgress(id)) {
            ensure(!expected, 'DENIED', '请先卸载当前聊天中的应用。');
            return getProgress().then(service => service.clear(id, inactive)).then(() => {
                drafts.delete(id);
                report({ text: manifest.name + '的本聊天进度和历史资料已清除。' });
                notifyChange();
            });
        }
        const removing = ['disable', 'uninstall'].includes(operation);
        if (removing) {
            ensure(!retiring.has(id), 'BUSY', '该应用正在停止。');
            retiring.add(id);
            cancelCalls(c => c.source === id || c.target === id);
            for (const [owner, control] of automatic) {
                if (id === owner || manifest.permissions.includes('modelSettings') ||
                    state.apps[owner]?.analysis?.fields?.some(row => row.owner === id)) control.abort();
            }
        }
        return serialize(next => {
            const app = next.apps[id];
            if (operation === 'clear') {
                ensure(!app && (own(next.data, id) || next.preferences?.[id]), 'DENIED', '请先卸载当前聊天中的应用。');
                delete next.data[id];
                if (next.preferences) delete next.preferences[id];
            } else if (operation === 'install') {
                installRecords(next, [id]);
            } else {
                ensure(app && ['enable', 'disable', 'uninstall'].includes(operation), 'UNAVAILABLE', '应用未安装。');
                if (operation === 'uninstall') {
                    if (manifest.permissions.includes('voice')) (next.preferences ??= {})[id] ??= { version: 1, value: null };
                    delete next.apps[id];
                }
                else {
                    const enable = operation === 'enable';
                    ensure(enable !== app.enabled && (!enable || directory.compatible(next, id)),
                        'INCOMPATIBLE', '应用状态已变化或保留资料不兼容。');
                    next.apps[id] = { ...app, instance: uniqueId(), enabled: enable };
                    delete next.apps[id].prompt;
                    delete next.apps[id].scan;
                }
            }
            for (const [source, grant] of Object.entries(next.grants)) {
                if (source === id || grant.target === id) delete next.grants[source];
            }
            for (const [owner, app] of Object.entries(next.apps)) {
                if (app.analysis && (owner === id || manifest.permissions.includes('modelSettings') && app.analysis.delivery !== 'inline' ||
                    app.analysis.fields.some(row => row.owner === id))) delete app.analysis;
            }
            if (Array.isArray(next.appearance?.live)) next.appearance.live = next.appearance.live.filter(tile => tile.id !== id);
            return () => {
                cancelCalls(c => c.source === id || c.target === id);
                stop(id);
                sessions.delete(id);
                drafts.delete(id);
                report({ text: manifest.name + ({ install: '已安装到本聊天。', enable: '已启用。', disable: '已停用，相关授权已撤销。',
                    uninstall: '已卸载，已保存的资料仍在。', clear: '的本聊天资料已清除。' }[operation]) });
            };
        }, inactive).then(async () => {
            if ((removing || operation === 'clear') && manifest.permissions.includes('modelSettings')) {
                const { clearAI } = await import('../services/ai/index.js');
                clearAI(key);
            }
        }).finally(() => { if (removing) retiring.delete(id); });
    }

    function setFloorVisible(id, visible) {
        const instance = access(id);
        ensure(directory.get(id).manifest.surfaces.includes('floor') && typeof visible === 'boolean',
            'DENIED', '应用没有可用的楼层入口。');
        return serialize(next => {
            next.apps[id].floorVisible = visible;
        }, () => access(id, instance));
    }

    function link(source, target) {
        const from = access(source), to = target && access(target);
        const rule = directory.get(source).manifest.automation;
        const previous = state.grants[source]?.id;
        if (previous) {
            ensure(!blocked.has(previous), 'BUSY', '正在更新该授权。');
            blocked.add(previous);
            cancelCalls(c => c.source === source && c.grant);
        }
        return serialize(next => {
            if (target) {
                ensure(rule && directory.providers(next, source, rule.name).includes(target),
                    'DENIED', '没有匹配的可用服务。');
                next.grants[source] = { id: uniqueId(), name: rule.name, target, from, to };
            } else delete next.grants[source];
            return () => {
                cancelCalls(c => c.source === source && c.grant && c.grant.id === previous);
                report({ text: target ? '已在本聊天中开启自动联动。' : '已关闭这条自动联动。' });
            };
        }, () => {
            access(source, from);
            if (target) access(target, to);
            ensure(state.grants[source]?.id === previous, 'EXPIRED', '这条授权已经改变。');
        }).finally(() => blocked.delete(previous));
    }

    // The system owns the consent sheet for both the app shortcut and settings.
    // An app may request its declared rule only. It cannot grant itself access.
    async function configureLink(source, target, caller = signal) {
        const from = access(source);
        const spec = directory.get(source).manifest.automation;
        checkLive(caller);
        ensure(spec, 'DENIED', '应用未声明自动规则。');
        if (!target) {
            if (state.grants[source]) await link(source, null);
            return;
        }
        const to = access(target), previous = state.grants[source]?.id;
        ensure(directory.providers(state, source, spec.name).includes(target), 'DENIED', '没有匹配的可用服务。');
        const approved = await untilAborted(confirm({
            title: spec.label + '？',
            description: spec.description + ' 仅对“' + scope.label + '”启用，接收应用为“' +
                directory.get(target).manifest.name + '”。可在联动页撤销。',
            accept: '仅此聊天开启', signal: caller,
        }), caller);
        if (approved !== true) return;
        checkLive(caller);
        access(source, from);
        access(target, to);
        ensure(state.grants[source]?.id === previous, 'EXPIRED', '这条授权已经改变。');
        await link(source, target);
    }

    function participants(test = () => true) {
        guard();
        return directory.list().filter(m => state.apps[m.id]?.enabled && !retiring.has(m.id) &&
            directory.compatible(state, m.id) && m.stores.includes('progress') && test(m));
    }
    // This is a system surface. No app gets access to another app's history.
    let lastIndex;
    async function turnSummaries() {
        guard();
        if (scope.generating || !scope.context) return;
        const sources = participants(m => state.apps[m.id].floorVisible !== false && state.progress?.owners?.[m.id]);
        if (!sources.length) return;
        const owners = sources.map(m => m.id);
        const token = state.token;
        const check = () => {
            guard();
            ensure(state.token === token && !owners.some(id => retiring.has(id)), 'EXPIRED', '当前资料已更新，请重新核对本楼。');
        };
        if (lastIndex?.token !== token) {
            const task = getProgress().then(service => service.turns(owners, check));
            lastIndex = { token, task };
            task.catch(() => { if (lastIndex?.task === task) lastIndex = null; });
        }
        const index = await lastIndex.task;
        check();
        index.verifySelection();
        const labels = new Map(index.labels);
        const reviewer = directory.list().find(m => m.permissions.includes('analysis') &&
            state.apps[m.id]?.enabled && state.apps[m.id].analysis && !retiring.has(m.id));
        const pending = () => reviewer && runtimes.get(reviewer.id)?.app?.suggestions?.();
        const proposal = pending();
        if (proposal?.events.length) {
            const n = proposal.floor - 1;
            labels.set(n, '待核对 · ' + proposal.events.length + ' 件' + (labels.has(n) ? ' · ' + labels.get(n) : ''));
        }
        return {
            labels, verifySelection: index.verifySelection, reminder: index.reminder,
            detail(floor) {
                check();
                const data = index.detail(floor);
                const current = pending();
                const review = current?.floor === floor.index + 1 && current.events?.length;
                ensure(data || review, 'EXPIRED', '待核对内容已变，请从当前候选重新打开。');
                return { ...data, ...(review ? { review: { id: reviewer.id, events: current.events } } : {}) };
            },
        };
    }
    async function desktopFrame(list, check, base) {
        const clock = participants(m => m.clock && state.progress?.owners?.[m.id])[0]?.id;
        const ids = list.map(m => m.id);
        if (clock && !ids.includes(clock)) ids.push(clock);
        const frame = await (await getProgress()).inspect(ids, () => {
            check();
            ensure(!clock || !retiring.has(clock), 'EXPIRED', '时钟已变化，请重新核对。');
        }, { matches: stored => stored.token === base });
        await frame.verify();
        const time = frame.entries.get(clock);
        return { entries: frame.entries, now: time?.model.minutes?.(time.value) };
    }
    function onDesktop(m) {
        return state.progress?.owners?.[m.id] || state.preferences?.[m.id] || (libraryAccess && m.sharedDesktop);
    }
    const unavailableLibraries = new Set();
    async function desktopPreferences(id, model, caller, check) {
        const prefs = structuredClone(state.preferences?.[id]?.value ?? null);
        const pkg = directory.get(id);
        if (!pkg.manifest.sharedDesktop || !libraryAccess || !model.desktopPreferences) return prefs ?? {};
        const source = settingsLibrary(id, check, signal, pkg);
        let shared;
        try {
            shared = await source.read(caller);
            unavailableLibraries.delete(id);
        } catch (error) {
            check();
            if (error?.code === 'EXPIRED') throw error;
            // Keep unrelated tiles and local results usable. No empty record
            // is ever written back if the account library cannot be decoded.
            if (!unavailableLibraries.has(id)) {
                unavailableLibraries.add(id);
                report?.({ text: pkg.manifest.name + '的共用库暂时无法读取，桌面只显示该应用的本聊天资料。' });
            }
            return model.desktopPreferences(prefs, null);
        }
        check();
        return model.desktopPreferences(prefs, shared.value);
    }
    async function search(query, caller = signal) {
        const needle = String(query).trim().toLocaleLowerCase();
        ensure(needle && needle.length <= 200, 'SEARCH', '请填写 1 至 200 字的搜索词。');
        const list = participants(onDesktop);
        if (!list.length) return [];
        const base = state.token, epoch = desktopEpoch;
        const check = () => {
            guard();
            checkLive(caller);
            ensure(base === state.token && epoch === desktopEpoch && !list.some(m => retiring.has(m.id)),
                'EXPIRED', '资料或应用已更新，请再搜索一次。');
        };
        const frame = await desktopFrame(list, check, base);
        check();
        const results = [];
        for (const { id, name } of list) {
            const { model, value } = frame.entries.get(id);
            const prefs = await desktopPreferences(id, model, caller, check);
            check();
            const rows = model.searchEntries?.(value, prefs, frame.now) ?? model.references?.(value, prefs, 'tool', frame.now) ?? [];
            for (const row of rows) {
                if (![name, row.title, row.text].some(s => s.toLocaleLowerCase().includes(needle))) continue;
                const hit = row.text.toLocaleLowerCase().indexOf(needle);
                const start = Math.max(hit - 40, 0);
                results.push({ id, ...(row.ref || row.id ? { ref: row.ref || row.id } : {}), title: name + ' · ' + row.title,
                    text: (start ? '…' : '') + row.text.slice(start, start + 220) + (row.text.length > start + 220 ? '…' : '') });
                if (results.length >= 100) return results;
            }
        }
        return results;
    }
    async function tileData(request, caller = signal) {
        guard();
        const base = state.token, epoch = desktopEpoch;
        const choose = request?.pick;
        const requested = choose ? [] : (request?.tiles ?? []).slice(0, 6);
        const granted = (id, row) => requested.some(item => item.id === id && item.key === row) &&
            Array.isArray(state.appearance?.live) && state.appearance.live.some(item => item.id === id && item.key === row);
        const list = participants(m => onDesktop(m) &&
            (choose ? choose === m.id : requested.some(item => item.id === m.id && granted(item.id, item.key))));
        if (!list.length) return [];
        const active = () => {
            guard();
            checkLive(caller);
            ensure(base === state.token && epoch === desktopEpoch && !list.some(m => retiring.has(m.id)),
                'EXPIRED', '资料已更新，请重新加载本页。');
        };
        const frame = await desktopFrame(list, active, base);
        active();
        const result = [];
        for (const { id } of list) {
            const { model, value } = frame.entries.get(id);
            const prefs = await desktopPreferences(id, model, caller, active);
            active();
            const rows = model.tiles?.(value, prefs, frame.now) ?? model.references?.(value, prefs, 'tool', frame.now) ?? [];
            for (const row of rows) {
                if (!row.id || !choose && !granted(id, row.id)) continue;
                result.push({ id, key: row.id, title: row.title.slice(0, 80), text: row.text.slice(0, 160) });
                if (result.length >= (choose ? 100 : 6)) return result;
            }
        }
        return result;
    }
    async function protectedBlocks(active) {
        active();
        const list = participants(m => m.preservesInputs && state.progress?.owners?.[m.id]);
        if (!list.length) return () => {
            active();
            ensure(!participants(m => m.preservesInputs && state.progress?.owners?.[m.id]).length, 'EXPIRED',
                '登记的固定结果已变化，请重新打开写作。');
            return [];
        };
        const frame = await (await getProgress()).inspect(list.map(m => m.id), active);
        const owners = list.map(({ id }) => [id, access(id)]);
        return () => {
            frame.check();
            return owners.flatMap(([owner, instance]) => {
                access(owner, instance);
                const { model, value } = frame.entries.get(owner);
                return model.blocks(value);
            });
        };
    }
    async function materials({ signal: caller = signal, excludeLast = false, preview, review = false } = {}) {
        guard();
        const base = state.token;
        const previewIds = preview && new Set(Array.isArray(preview) ? preview : [preview]);
        const list = participants(m => (previewIds ? previewIds.has(m.id) : state.apps[m.id]?.prompt === true && !withdrawing.has(m.id)) &&
            state.progress?.owners?.[m.id]);
        if (!list.length) return { reminders: [], replacements: [] };
        const active = () => {
            guard();
            checkLive(caller);
            ensure(base === state.token && !list.some(m => retiring.has(m.id) || withdrawing.has(m.id)),
                'EXPIRED', '生成前的资料或授权已经变化。');
        };
        const clock = participants(m => m.clock && state.progress?.owners?.[m.id])[0]?.id;
        const prefs = id => {
            const value = structuredClone(state.preferences?.[id]?.value ?? {});
            if (id === effectsId) value.legacyEffects = !preview && state.apps[id]?.effectHistory !== true;
            return value;
        };
        return (await getProgress()).material({ owners: list.map(m => m.id), active, prefs, clock,
            matches: record => record.token === base, preparing: !preview && !review, excludeLast });
    }
    function reviewer() {
        return directory.list().find(m => m.permissions.includes('analysis') && !retiring.has(m.id) &&
            state.apps[m.id]?.enabled && state.apps[m.id].analysis);
    }
    // Only the live generation hook can request an inline attachment. The
    // ordinary materials preview and app selectors never receive its fields.
    async function generationMaterials({ signal: caller = signal, excludeLast = false } = {}) {
        const regular = await materials({ signal:caller, excludeLast });
        const m = reviewer(), rule = state.apps[m?.id]?.analysis;
        if (rule?.delivery !== 'inline' || !scope.generating) return regular;
        const base = state.token;
        try {
            const { app, runtime } = await load(m.id);
            const { background, host } = runtime.services;
            const { prepareInline } = await import('../services/inline-analysis.js');
            const check = () => {
                runtime.active();
                checkLive(caller);
                ensure(base === state.token && !withdrawing.has(rule.id) && !retiring.has(m.id) &&
                    !rule.fields.some(f => retiring.has(f.owner)) && background.inlineRoute().stamp === rule.stamp,
                    'EXPIRED', '当前正文连接或资料权限已变化，请重新核对同次生成授权。');
            };
            check();
            const permission = runtime.analysis.authorization(rule, state, background.inlineRoute(), host.timeline);
            const list = participants(row => permission.owners.includes(row.id));
            const ticket = selection(progressScope, undefined, { preparing:true, excludeLast });
            const frame = await (await getProgress()).inspect(list.map(o => o.id), check,
                { ticket, matches:stored => stored.token === base });
            await frame.verify();
            const inline = prepareInline({ app, permission, rule, frame, list, base, parent:ticket.key,
                preferences:id => structuredClone(state.preferences?.[id]?.value ?? {}) });
            return { ...regular, inline };
        } catch (error) {
            guard();
            checkLive(caller);
            report?.({ error:true, text:'同次更新未附加。' + error.message });
            return regular;
        }
    }
    async function configurePrompt(id, enable, caller = signal, active = guard) {
        active();
        const base = state.token, instance = access(id), m = directory.get(id).manifest;
        const check = () => {
            active();
            access(id, instance);
            checkLive(caller);
            ensure(state.token === base && !retiring.has(id), 'EXPIRED', '资料或授权已经更新。');
        };
        check();
        ensure(typeof enable === 'boolean' && m.stores.includes('progress'), 'DENIED', '请选择授权范围。');
        if (!enable) {
            if (state.apps[id].prompt) await revoke(id, 'prompt');
            return true;
        }
        if (state.apps[id].prompt && (id !== effectsId || state.apps[id].effectHistory)) return true;
        const data = await materials({ signal: caller, preview: id });
        check();
        const preview = [...data.reminders, ...data.replacements].map(r => r.title + '\n' + r.text);
        const ok = await confirm({
            title: '允许“' + m.name + '”参与正文提示？',
            description: '仅对“' + scope.label + '”开启。每次正式生成时，符合应用条件的已存内容（含之后新增和读档恢复的内容）' +
                '会随正文请求发送给酒馆模型。可在这里随时关闭。原件和聊天正文保持不变。' +
                (id === effectsId ? effectsDisclosure : ''),
            preview: preview.join('\n\n') || '当前没有符合条件的记录。请在应用内选择要提供的资料并保存。',
            accept: '允许本聊天', signal: caller,
        });
        if (ok !== true) return false;
        await data.assertActive?.();
        await serialize(next => allowPrompt(next, id), () => { check(); data.check?.(); });
        return true;
    }
    async function enablePrompt(id, caller) {
        ensure(directory.get(id).manifest.promptSource, 'DENIED', '这个应用没有正文提示。');
        return configurePrompt(id, true, caller);
    }
    // A checklist only suggests app ids. It cannot grant access. Review the
    // actual data of this chat and commit all newly allowed sources together.
    async function enablePrompts(ids, caller = signal) {
        guard();
        ensure(Array.isArray(ids) && ids.length && new Set(ids).size === ids.length,
            'DENIED', '请选择要新增的正文提示来源。');
        const requested = ids.map(id => {
            const m = directory.get(id).manifest;
            ensure(m.promptSource && m.stores.includes('progress') && !state.apps[id]?.prompt,
                'DENIED', '请重新核对尚未开启的来源。');
            return { id, name: m.name, instance: access(id) };
        });
        const base = state.token, ticket = selection(progressScope);
        function ready() {
            guard();
            ticket.assertActive();
            checkLive(caller);
            ensure(state.token === base && requested.every(({ id, instance }) =>
                !retiring.has(id) && !withdrawing.has(id) && access(id, instance) === instance),
                'EXPIRED', '本聊天的来源或授权已变化，请重新核对。');
        }
        ready();
        const data = await materials({ signal: caller, preview: requested.map(r => r.id) });
        ready();
        const rows = [...data.reminders, ...data.replacements];
        const groups = requested.map(source => {
            const lines = rows.filter(row => JSON.parse(row.id)[0] === source.id)
                .map(row => row.title + '\n' + row.text);
            return '【' + source.name + '】\n' + (lines.join('\n\n') || '目前没有符合条件的资料。');
        });
        const allowed = await untilAborted(confirm({
            title: '在本聊天开启 ' + requested.length + ' 个正文提示来源？',
            description: '仅在“' + scope.label + '”中开启 ' + requested.map(r => r.name).join('、') +
                '。之后正式生成正文时，符合各应用条件的已存内容、后续新增和读档恢复的内容会发给酒馆模型。' +
                '其他开关保持原样。可逐项关闭，不会授权自动分析。' +
                (ids.includes(effectsId) ? effectsDisclosure : ''),
            preview: groups.join('\n\n'), accept: '允许本聊天', signal: caller,
        }), caller);
        if (allowed !== true) return false;
        ready();
        await data.assertActive?.();
        await serialize(next => {
            for (const { id } of requested) allowPrompt(next, id);
        }, () => { ready(); data.check?.(); });
        return true;
    }
    async function openBatch(m, runtime, options, trusted) {
        const caller = options.signal ?? runtime.control.signal;
        const base = state.token;
        const live = () => {
            runtime.active();
            checkLive(caller);
            options.assertActive?.();
            ensure(!retiring.has(m.id) && state.token === base, 'EXPIRED', '资料、应用或授权有变化，请重新发起联动。');
        };
        live();
        const { allowedOwners, transaction } = await import('../services/progress/batch.js');
        const list = allowedOwners(m.id, participants(row => !trusted || trusted.owners.includes(row.id)));
        ensure(list.length, 'UNAVAILABLE', '本聊天还没有启用可联动的资料应用。');
        const check = () => {
            live();
            ensure(!list.some(item => retiring.has(item.id)), 'EXPIRED', '参与应用正在停用，请重新发起联动。');
        };
        check();
        const frame = await (await getProgress()).inspect(list.map(o => o.id), check,
            { floor: options.floor, matches: stored => stored.token === base });
        if (!trusted) {
            const ok = await confirm({
                title: '允许“' + m.name + '”查看本次联动资料？',
                description: scope.label + ' · ' + frame.label + '。仅限已保存的可用字段、选项和结算依据。' +
                    (m.permissions.includes('analysis') ? '状态更新规则需要另选。' : '') +
                    '不会自动向模型发送，保存前还会显示差异。',
                preview: list.map(o => o.name).join('、'), accept: '本次允许', signal: caller,
            });
            if (ok !== true) return null;
        }
        await frame.verify();
        const prefs = owner => structuredClone(state.preferences?.[owner]?.value ?? {});
        const tx = transaction({ source: m.id, frame, list, prefs, assertActive: check, caller,
            preferenceVersion: owner => state.preferences?.[owner]?.version ?? 0,
            refresh: options.refresh, background: !!trusted, mayAuto: trusted?.mayAuto,
            permitted: trusted?.permitted, canWrite: trusted?.canWrite });
        if (!trusted) approvals.set(tx, runtime);
        return tx;
    }
    function revoke(id, permission) {
        const instance = access(id);
        ensure(['analysis', 'prompt', 'scan'].includes(permission), 'DENIED', '这项授权不支持在此撤销。');
        const expected = state.apps[id][permission];
        ensure(expected, 'EXPIRED', '这项授权已撤销。');
        const withdrawal = permission === 'prompt' ? id : expected.id;
        ensure(!withdrawing.has(withdrawal), 'BUSY', '正在撤销授权。');
        withdrawing.add(withdrawal);
        if (permission === 'analysis') automatic.get(id)?.abort();
        return serialize(next => {
            ensure(JSON.stringify(expected) === JSON.stringify(next.apps[id][permission]),
                'EXPIRED', '授权已经变化。');
            // Remember explicit opt-out. Future activations must not re-enable it.
            if (id === effectsId && permission === 'prompt') next.apps[id].effectHistory = true;
            delete next.apps[id][permission];
            return () => report({ text: '已撤销' + directory.get(id).manifest.name + '的' +
                ({ prompt: '正文提示权限。', analysis: '自动分析权限。', scan: '世界书生成快照。' })[permission] });
        }, () => access(id, instance)).finally(() => withdrawing.delete(withdrawal));
    }
    // A world scan is permission to filter the host's own scan, not to
    // supply arbitrary text. It lives on the installation, outside exports.
    function scanStore(id, active) {
        return Object.freeze({
            read() { active(); return structuredClone(state.apps[id].scan ?? null); },
            save(grant, previous, check) {
                const copy = structuredClone(grant);
                return serialize(next => { next.apps[id].scan = copy; }, () => {
                    active();
                    check();
                    ensure(!retiring.has(id) && !withdrawing.has(previous) && state.apps[id].scan?.id === previous,
                        'EXPIRED', '生成快照或应用已变化，请重新核对。');
                });
            },
            revoke() { active(); return revoke(id, 'scan'); },
        });
    }
    function worldScan(caller) {
        guard();
        const list = directory.list().filter(m => m.permissions.includes('worldbooks') &&
            state.apps[m.id]?.enabled && state.apps[m.id].scan && directory.compatible(state, m.id));
        if (list.length !== 1) return null;
        const { id } = list[0], { scan, instance } = state.apps[id], base = state.token;
        function check() {
            access(id, instance);
            checkLive(caller);
            ensure(base === state.token && !retiring.has(id) && !withdrawing.has(scan.id),
                'EXPIRED', '世界书生成授权已变化。');
        }
        check();
        return {
            rows: structuredClone(scan.rows),
            async verify() {
                check();
                const stored = await storage.load(key, caller);
                check();
                ensure(stored.token === base && stored.apps[id]?.enabled && stored.apps[id]?.instance === instance &&
                    stored.apps[id]?.scan?.id === scan.id, 'EXPIRED', '世界书生成授权已变化。');
            }, check,
        };
    }
    function analysis(id, runtime) {
        const { active, services, analysis:rules } = runtime;
        const routeFor = (rule, preview = false) => rule?.delivery === 'inline'
            ? services.background.inlineRoute() : services.background.route(preview);
        const api = {
            canAutoStatus: rules.canAutoStatus,
            async enableStatus(caller) {
                const check = () => {
                    active();
                    checkLive(caller);
                    ensure(!state.apps[id]?.analysis, 'CONFLICT', '已有自动分析范围，请在自动分析页核对。');
                };
                check();
                ensure(state.apps['amin.status']?.enabled && state.progress?.owners?.['amin.status'], 'UNAVAILABLE',
                    '请先启用状态面板并保存要跟踪的字段。');
                const tx = await openBatch(directory.get(id).manifest, runtime,
                    { signal:caller, assertActive:check }, { owners:['amin.status'], canWrite:() => false });
                check();
                const fields = rules.quickStatusFields(tx);
                approvals.set(tx, runtime);
                return api.enable({ delivery:'inline', limit:null, includeUser:false, fields }, tx, caller);
            },
            // Reuse just the authorized targets. Retrying an analysis is a
            // manual transaction and must never inherit automatic writes.
            async reopen(grant, caller) {
                active();
                const saved = state.apps[id]?.analysis;
                const check = () => {
                    active();
                    checkLive(caller);
                    ensure(saved && saved.id === grant && saved === state.apps[id]?.analysis &&
                        !withdrawing.has(grant) && routeFor(saved).stamp === saved.stamp,
                        'EXPIRED', '本聊天的授权已发生变化，请重新核对。');
                };
                check();
                const { owners, permitted, canWrite } = rules.authorization(saved, state, routeFor(saved), services.host.timeline);
                const tx = await openBatch(directory.get(id).manifest, runtime,
                    { signal:caller, assertActive:check }, { owners, permitted, canWrite });
                check();
                ensure(tx.owners.reduce((n,g) => n + g.targets.length, 0) === saved.fields.length,
                    'EXPIRED', '已授权的字段已改变，请重新核对授权范围。');
                return tx;
            },
            permitted(owner, target) {
                active();
                const saved = state.apps[id]?.analysis;
                if (!saved || withdrawing.has(saved.id)) return false;
                try {
                    const permission = rules.authorization(saved, state, routeFor(saved), services.host.timeline);
                    return permission.permitted(owner, target);
                } catch { return false; }
            },
            fixedChars() { active(); return services.background.fixedChars(); },
            refresh() { active(); changed(); },
            current() {
                active();
                const saved = structuredClone(state.apps[id]?.analysis ?? null);
                if (saved) {
                    try {
                        if (routeFor(saved).stamp !== saved.stamp ||
                            saved.fields.some(r => r.version !== (state.preferences?.[r.owner]?.version ?? 0))) {
                            saved.paused = '连接或资料权限已变化，请重新核对范围。';
                        }
                    } catch { saved.paused = '模型连接暂不可用，请先核对连接。'; }
                }
                return saved;
            },
            async enable(options, tx, caller) {
                active();
                ensure(approvals.get(tx) === runtime && services?.background, 'DENIED', '本次资料或模型未获授权。');
                const route = routeFor(options, true);
                const rule = rules.makeRule(tx, options, { state, route });
                const verify = () => {
                    active();
                    checkLive(caller);
                    tx.assertActive();
                    ensure(rule.stamp === routeFor(rule).stamp, 'EXPIRED', '模型设置已经变化。');
                };
                let example;
                if (rule.delivery === 'inline') {
                    const { previewInline } = await import('../services/inline-analysis.js');
                    const permission = rules.authorization(rule, state, route, services.host.timeline);
                    example = previewInline(runtime.app, permission, tx.owners).text;
                }
                verify();
                const ok = await confirm({ ...rules.confirmRule(rule, scope.label, route.preset, example), signal: caller });
                if (ok !== true) return false;
                await tx.verify();
                await serialize(next => { next.apps[id].analysis = rule; }, verify);
                return true;
            },
            async disable() {
                active();
                await revoke(id, 'analysis');
            },
        };
        return Object.freeze(api);
    }
    async function afterReply() {
        guard();
        if (!scope.completed || completed || scope.generating) return;
        completed = true;
        const m = reviewer();
        if (!m) return;
        const rule = state.apps[m.id].analysis, base = state.token;
        if (withdrawing.has(rule.id)) return;
        const inline = rule.delivery === 'inline';
        if (!inline && scope.inlineResult) return;
        if (inline && !scope.inlineResult?.output) {
            report?.({ text:'本楼没有收到可用的同次更新。已保留正文，需要时可在剧情联动点「手动再分析本楼」。' });
            return;
        }
        assertCompleted();
        const { app, runtime } = await load(m.id);
        const { background, host } = runtime.services;
        const control = new AbortController(), disconnect = connect(runtime.control.signal, control);
        automatic.set(m.id, control);
        try {
            const route = () => inline ? background.inlineRoute() : background.route();
            const check = () => {
                runtime.active();
                checkLive(control.signal);
                assertCompleted();
                ensure(!withdrawing.has(rule.id) && base === state.token && state.apps[m.id].analysis?.id === rule.id &&
                    route().stamp === rule.stamp, 'EXPIRED', '自动分析已撤销或设置有变动。');
            };
            check();
            const permission = runtime.analysis.authorization(rule, state, route(), host.timeline);
            const tx = await openBatch(m, runtime, { signal: control.signal, assertActive: check }, permission);
            const fields = permission.fields(tx);
            let sent = false;
            const { limit } = permission;
            if (inline) {
                const { acceptInline } = await import('../services/inline-analysis.js');
                await tx.verify();
                check();
                const inlineOutput = acceptInline(scope.inlineResult, rule, base, selection(progressScope), fields);
                return await app.afterReply({ tx, fields, includeUser:false, inlineOutput, limit });
            }
            await app.afterReply({ tx, fields, includeUser: rule.includeUser, limit, request: async prompt => {
                ensure(!sent, 'DENIED', '当前回复已触发过一次分析。');
                ensure(typeof prompt === 'string', 'BUDGET', '自动分析请求格式无效，本次未发送。');
                ensure(limit === null || prompt.length <= limit,
                    'BUDGET', '超出本聊天自动分析的 ' + limit + ' 字符上限，本次未发送。');
                sent = true;
                await tx.verify();
                return background.generate(prompt, { signal: control.signal, verify: tx.verify,
                    assertActive: tx.assertActive }, rule.stamp, limit);
            } });
        } finally {
            automatic.delete(m.id);
            disconnect();
        }
    }
    function invalidateAnalysis(next, id, all = false) {
        const cleared = [];
        for (const [owner, app] of Object.entries(next.apps)) {
            if (!app.analysis || (all ? app.analysis.delivery === 'inline' : !app.analysis.fields.some(row => row.owner === id))) continue;
            delete app.analysis;
            cleared.push(owner);
        }
        if (cleared.length) return () => {
            for (const owner of cleared) automatic.get(owner)?.abort();
            report({ text: '连接或参与分析的应用设置已修改。请在剧情联动中重新确认自动分析范围。' });
        };
    }
    function sdk(id, runtime, namePicker, locationPicker) {
        const { manifest: m } = directory.get(id);
        const { active, control } = runtime;
        const read = () => {
            active();
            ensure(m.stores.includes('chat'), 'DENIED', '应用未声明聊天存储。');
            const record = state.data[id];
            return record ? { version: record.version, value: structuredClone(record.value) } : { version: 0, value: null };
        };
        const write = async (value, version) => {
            active();
            const grant = state.grants[id];
            const copy = structuredClone(value);
            const syncAI = m.permissions.includes('modelSettings') && (await import('../services/ai/index.js')).syncAI;
            await serialize(next => {
                ensure(read().version === version, 'CONFLICT', '保存版本已变化，请核对最新资料。');
                next.data[id] = { schema: m.dataVersion, version: version + 1, value: copy };
                if (syncAI) {
                    const cleared = JSON.stringify(state.data[id]?.value) !== JSON.stringify(copy)
                        && invalidateAnalysis(next, id, true);
                    return () => {
                        syncAI(key, { instance: next.apps[id].instance, version: version + 1 }, copy);
                        if (cleared) cleared();
                    };
                }
            }, active);
            active();
            if (grant && !blocked.has(grant.id) && state.grants[id]?.id === grant.id) {
                void automate(id, version + 1, grant, runtime);
            }
            return { version: version + 1 };
        };
        if (!drafts.has(id)) drafts.set(id, { instance: state.apps[id].instance, memory: {} });
        const preferences = m.permissions.includes('preferences') && Object.freeze({
            read() {
                active();
                return structuredClone(state.preferences?.[id] ?? { value: null, version: 0 });
            },
            async write(value, version) {
                active();
                const copy = structuredClone(value);
                const same = id === 'amin.status' && Object.values(state.apps).some(app => app.analysis)
                    ? (await import('../services/analysis.js')).sameStatusPermissions : null;
                await serialize(next => {
                    ensure((next.preferences?.[id]?.version ?? 0) === version,
                        'CONFLICT', '应用偏好已经更新，请核对后重试。');
                    const keep = same?.(next.preferences?.[id]?.value, copy);
                    (next.preferences ??= {})[id] = { value: copy, version: version + 1 };
                    if (keep) {
                        for (const app of Object.values(next.apps)) {
                            for (const row of app.analysis?.fields ?? []) {
                                if (row.owner === id && row.version === version) row.version++;
                            }
                        }
                        return;
                    }
                    return invalidateAnalysis(next, id);
                }, active);
                active();
                return { version: version + 1 };
            },
        });
        function sources() {
            active();
            return directory.list().filter(other => other.id !== id && other.stores.includes('progress') &&
                state.apps[other.id]?.enabled && state.progress?.owners?.[other.id] &&
                directory.compatible(state, other.id) && !retiring.has(other.id)).map(other => other.id);
        }
        const mapSources = locationPicker
            ? directory.list().filter(other => other.locationSource === true && other.id !== id && other.stores.includes('progress'))
            : [];
        const mapSource = mapSources.length === 1 && mapSources[0].id;
        function canPickLocation() {
            active();
            return !!(mapSource && !retiring.has(id) && !retiring.has(mapSource) && state.apps[mapSource]?.enabled &&
                state.progress?.owners?.[mapSource] && directory.compatible(state, mapSource));
        }
        async function pickLocation({ signal: caller } = {}) {
            ensure(canPickLocation(), 'UNAVAILABLE', '请先启用地图并保存地点。');
            const base = state, life = new AbortController();
            const detach = [connect(control.signal, life), connect(caller, life)];
            const check = () => {
                active();
                checkLive(caller);
                checkLive(life.signal);
                ensure(state === base && canPickLocation(), 'EXPIRED', '地图或聊天已变化，请重新选择。');
            };
            const matches = record => record.token === base.token && [id, mapSource].every(owner =>
                record.apps[owner]?.enabled && record.apps[owner].instance === base.apps[owner].instance &&
                record.preferences?.[owner]?.version === base.preferences?.[owner]?.version);
            const stale = () => { if (state !== base) life.abort(); };
            listeners.add(stale);
            try {
                check();
                const result = await locationPicker.selectLocation({
                    receiver: m.name, source: mapSource, scope: progressScope, signal: life.signal, confirm,
                    inspect: async ticket => (await getProgress()).inspect([mapSource], check, { ticket, matches }),
                    dirty: ticket => !!drafts.get(mapSource)?.memory.draft?.entries?.[ticket.key],
                });
                check();
                return result;
            } finally {
                listeners.delete(stale);
                for (const unbind of detach) unbind();
            }
        }
        const nameSources = namePicker
            ? directory.list().filter(other => other.nameSource === true && other.id !== id && other.stores.includes('progress'))
            : [];
        const nameSource = nameSources.length === 1 && nameSources[0].id;
        function canPickNames() {
            active();
            return !!(nameSource && !retiring.has(id) && !retiring.has(nameSource) && state.apps[nameSource]?.enabled &&
                state.progress?.owners?.[nameSource] && directory.compatible(state, nameSource));
        }
        async function pickNames({ floor, signal: caller, multiple = false } = {}) {
            ensure(typeof multiple === 'boolean', 'DENIED', '请选择单选或多选。');
            ensure(canPickNames(), 'UNAVAILABLE', '请先在本聊天中启用人物卡并保存人物。');
            const base = state, life = new AbortController();
            const detach = [connect(control.signal, life), connect(caller, life)];
            const check = () => {
                checkLive(life.signal);
                ensure(state === base && canPickNames(), 'EXPIRED', '人物卡或应用状态已变化，请重新选择。');
            };
            const matches = record => record.token === base.token && [id, nameSource].every(owner =>
                record.apps[owner]?.enabled && record.apps[owner].instance === base.apps[owner].instance &&
                record.preferences?.[owner]?.version === base.preferences?.[owner]?.version);
            const stale = () => { if (state !== base) life.abort(); };
            listeners.add(stale);
            try {
                check();
                const result = await namePicker.selectNames({
                    receiver: m.name, source: nameSource, scope: progressScope, floor, multiple, signal: life.signal, confirm,
                    inspect: async ticket => (await getProgress()).inspect([nameSource], check, { ticket, matches }),
                });
                check();
                return result;
            } finally {
                listeners.delete(stale);
                for (const unbind of detach) unbind();
            }
        }
        return Object.freeze({
            signal: control.signal, assertActive: active, scratch: drafts.get(id).memory,
            store: Object.freeze({ read, write }),
            pages,
            analysis: m.permissions.includes('analysis') ? analysis(id, runtime) : undefined,
            rangePresets: m.permissions.includes('rangePresets') ? settingsLibrary(id, () => {
                active();
                ensure(!retiring.has(id), 'EXPIRED', '应用正在停用。');
            }, control.signal) : undefined,
            sharedLibrary: m.permissions.includes('sharedLibrary') ? settingsLibrary(id, () => {
                active();
                ensure(!retiring.has(id), 'EXPIRED', '应用正在停用。');
            }, control.signal, directory.get(id)) : undefined,
            preferences: preferences || undefined,
            prompt: m.stores.includes('progress') ? Object.freeze({
                enabled() { active(); return state.apps[id]?.prompt === true; },
                configure: (enable, caller) => configurePrompt(id, enable, caller ?? control.signal, active),
            }) : undefined,
            batch: m.permissions.includes('batch') ? Object.freeze({
                open: (options = {}) => openBatch(m, runtime, options),
            }) : undefined,
            confirm: settings => { active(); return confirm({ ...settings, signal: control.signal }); },
            get openAISettings() {
                if (!openApp || !m.permissions.includes('generate')) return undefined;
                active();
                const target = directory.list().find(other => other.permissions.includes('modelSettings') &&
                    state.apps[other.id]?.enabled && !retiring.has(other.id) && directory.compatible(state, other.id));
                if (!target) return undefined;
                const installed = access(target.id);
                return () => {
                    active();
                    access(target.id, installed);
                    return openApp(target.id, { keepSource: true });
                };
            },
            notify: text => { active(); report({ text }); },
            host: runtime.services?.host, voice: runtime.services?.voice,
            references: m.permissions.includes('references') ? Object.freeze({
                available: () => sources().length > 0,
                ...(namePicker ? { canPickNames, pickNames } : {}),
                ...(locationPicker ? { canPickLocation, pickLocation } : {}),
                ...(m.permissions.includes('people') ? {
                    async people({ personId, select = false, floor, signal: caller = control.signal } = {}) {
                        const base = state.token, owners = sources();
                        const check = () => {
                            active();
                            checkLive(caller);
                            ensure(state.token === base && !retiring.has(id) && !owners.some(owner => retiring.has(owner)),
                                'EXPIRED', '人物、权限或来源资料已变化，请重新核对。');
                        };
                        check();
                        const { people } = await import('../services/progress/people.js');
                        check();
                        return people({ personId, select, signal: caller }, {
                            owners, confirm, prefs: owner => structuredClone(state.preferences?.[owner]?.value ?? {}),
                            inspect: async ids => {
                                ensure(ids.every(owner => owner === id || owners.includes(owner)), 'DENIED', '来源不可用。');
                                return (await getProgress()).inspect(ids, check, { floor, matches: stored => stored.token === base });
                            },
                            openApp: openApp && ((owner, ref) => { check(); return openApp(owner, { floor, focusId: ref }); }),
                            subscribe(listener) {
                                check();
                                listeners.add(listener);
                                return () => listeners.delete(listener);
                            },
                        });
                    },
                } : {}),
                ...(m.directoryLinks ? { async resolve(request, { signal: caller = control.signal, floor } = {}) {
                    active();
                    const base = state.token;
                    const wanted = structuredClone(request);
                    ensure(Array.isArray(wanted) && wanted.length && wanted.length <= 400 &&
                        wanted.every(row => typeof row?.owner === 'string' && typeof row.ref === 'string'),
                        'DENIED', '请选择有效的关联。');
                    const clock = participants(item => item.clock && state.progress?.owners?.[item.id])[0]?.id;
                    const check = () => {
                        active();
                        checkLive(caller);
                        ensure(base === state.token && !retiring.has(clock) && !wanted.some(row => retiring.has(row.owner)),
                            'EXPIRED', '关联或来源已有变化，请重新核对。');
                    };
                    const owners = [...new Set(wanted.map(row => row.owner))].filter(owner => sources().includes(owner));
                    const ids = [...new Set([id, ...owners, clock].filter(Boolean))];
                    const frame = await (await getProgress()).inspect(ids, check,
                        { floor, matches: stored => stored.token === base });
                    const links = frame.entries.get(id).value.links ?? [];
                    const stored = links.flatMap(link => [link.left, link.right]);
                    ensure(wanted.every(pair => stored.some(s => s.owner === pair.owner && s.ref === pair.ref)),
                        'DENIED', '只能检查当前候选已保存的关联。');
                    const ok = await confirm({ title: '检查这些已保存的关联？',
                        description: scope.label + ' · ' + frame.label + '。仅向“' + m.name +
                            '”提供对应条目的已保存标题和摘录，不会调用模型。',
                        preview: owners.map(owner => directory.get(owner).manifest.name).join('、') || '来源当前不可用。',
                        accept: '仅检查这一次', signal: caller });
                    if (ok !== true) return null;
                    await frame.verify();
                    const time = frame.entries.get(clock);
                    const now = time?.model.minutes?.(time.value);
                    const tables = new Map(owners.map(owner => {
                        const { model, value } = frame.entries.get(owner);
                        return [owner, model.references?.(value, structuredClone(state.preferences?.[owner]?.value ?? {}), 'tool', now) ?? []];
                    }));
                    const items = wanted.map(({ owner, ref }) => {
                        const rows = tables.get(owner)?.filter(row => row.id === ref);
                        return rows?.length === 1 ? { owner, ref, title: rows[0].title, text: rows[0].text, missing: false }
                            : { owner, ref, title: '', text: '', missing: true };
                    });
                    // Keep the allowlist separate from the rows returned to the app.
                    const allowed = items.filter(row => !row.missing).map(({ owner, ref }) => ({ owner, ref }));
                    return { items, verify: frame.verify, assertActive: frame.check, async open(owner, ref) {
                        ensure(openApp && allowed.some(row => row.owner === owner &&
                            (ref === undefined || row.ref === ref)), 'DENIED', '来源不可用。');
                        await frame.verify();
                        return openApp(owner, { floor, ...(ref === undefined ? {} : { focusId: ref }) });
                    } };
                } } : {}),
                async pick({ floor, signal: caller = control.signal } = {}) {
                    const owners = sources();
                    ensure(owners.length, 'UNAVAILABLE', '本聊天没有已启用且保存过资料的来源。');
                    const participants = [id, ...owners].map(owner =>
                        [owner, access(owner), state.preferences?.[owner]?.version]);
                    const matches = record => participants.every(([owner, instance, version]) =>
                        record.apps[owner]?.enabled && record.apps[owner].instance === instance && !retiring.has(owner) &&
                        (owner === id || record.preferences?.[owner]?.version === version));
                    const check = () => {
                        active();
                        checkLive(caller);
                        ensure(matches(state), 'EXPIRED', '应用状态已变化，请重新选择参考内容。');
                    };
                    check();
                    const service = await getProgress();
                    const analyzing = m.permissions.includes('analysis');
                    const result = await service.pick({ owners, receiver: m.name, floor, caller, check, matches,
                        prefs: owner => structuredClone(state.preferences?.[owner]?.value ?? {}),
                        purpose: analyzing ? 'analysis' : 'tool', includeRef: !!m.directoryLinks || analyzing });
                    if (!result || !openApp) return result;
                    return { ...result, async open(owner) {
                        ensure(result.items.some(item => item.owner === owner), 'DENIED', '只能打开已勾选的来源应用。');
                        await result.verify();
                        return openApp(owner, { floor });
                    } };
                },
            }) : undefined,
            capabilities: Object.freeze({
                list(name) { active(); return directory.providers(state, id, name); },
                linked(name) {
                    active();
                    return !!m.automation && m.automation.name === name && state.grants[id]?.name === name;
                },
                async setLinked(name, enable, { signal: caller = control.signal } = {}) {
                    active();
                    ensure(m.automation?.name === name && typeof enable === 'boolean', 'DENIED', '应用未声明这条自动规则。');
                    const choices = directory.providers(state, id, name);
                    ensure(!enable || choices.length === 1, 'UNAVAILABLE', '请在联动页选择接收应用。');
                    await configureLink(id, enable ? choices[0] : null, caller);
                },
                subscribe(fn) {
                    active();
                    const handler = () => { active(); fn(); };
                    listeners.add(handler);
                    const remove = () => listeners.delete(handler);
                    control.signal.addEventListener('abort', remove, { once: true });
                    return remove;
                },
                request(name, input, options = {}) {
                    active();
                    return invoke(id, name, input, { external: options.signal });
                },
            }),
        });
    }

    async function load(id) {
        const instance = access(id);
        let runtime = runtimes.get(id);
        if (!runtime) {
            const control = new AbortController();
            const active = () => { checkLive(control.signal); access(id, instance); };
            runtime = { active, control };
            runtimes.set(id, runtime);
            runtime.ready = Promise.resolve().then(async () => {
                active();
                const pkg = directory.get(id);
                const module = await pkg.load();
                active();
                if (!sessions.has(id)) sessions.set(id, {});
                if (pkg.manifest.permissions.includes('protectInput')) {
                    let readBlocks;
                    runtime.refresh = async () => {
                        const next = await protectedBlocks(active).catch(error => () => { throw error; });
                        active();
                        readBlocks = next;
                    };
                    runtime.blocks = () => { active(); return readBlocks(); };
                }
                const configId = directory.list().find(entry => entry.permissions.includes('modelSettings'))?.id;
                const modelIdentity = record => {
                    const installed = configId && record.apps[configId];
                    return installed?.enabled && !retiring.has(configId)
                        ? { instance: installed.instance, version: record.data[configId]?.version ?? 0 }
                        : { instance: '', version: 0 };
                };
                const services = await bindServices?.(pkg.manifest, scope, {
                    assertActive: active, signal: control.signal, confirm, session: sessions.get(id),
                    scanStore: pkg.manifest.permissions.includes('worldbooks') ? scanStore(id, active) : undefined,
                    voiceEpoch: state.voiceEpoch ?? '',
                    async verifyVoice(caller = control.signal, targetKey) {
                        active();
                        checkLive(caller);
                        const stored = await storage.load(key, caller);
                        active();
                        checkLive(caller);
                        ensure(stored.apps[id]?.instance === instance && stored.apps[id].enabled && !retiring.has(id) &&
                            (stored.voiceEpoch ?? '') === (state.voiceEpoch ?? ''), 'EXPIRED', '本次朗读会话已结束。');
                        if (targetKey !== undefined) {
                            const { verifyVoiceTarget } = await import('../host/voice-library.js');
                            active();
                            const result = await verifyVoiceTarget(storage, key, targetKey, caller);
                            active();
                            return result;
                        }
                    },
                    settings() {
                        active();
                        return modelIdentity(state).instance ? structuredClone(state.data[configId]?.value ?? null) : null;
                    },
                    aiIdentity() { active(); return modelIdentity(state); },
                    async verifyAI(caller) {
                        active();
                        const stored = await storage.load(key, caller ?? control.signal);
                        active();
                        const now = modelIdentity(state), saved = modelIdentity(stored);
                        ensure(!retiring.has(id) && !retiring.has(configId) &&
                            stored.apps[id]?.enabled && stored.apps[id]?.instance === instance &&
                            now.instance === saved.instance && now.version === saved.version &&
                            (!now.instance || JSON.stringify(stored.data[configId]?.value) === JSON.stringify(state.data[configId]?.value)),
                            'EXPIRED', '应用或模型连接已在其他窗口变化，请重新载入本聊天。');
                    },
                    apps: () => directory.list().filter(item => item.permissions.includes('generate'))
                        .map(({ id, name }) => ({ id, name })),
                    blocks: async () => runtime.blocks,
                });
                if (control.signal.aborted) services?.dispose?.();
                active();
                runtime.services = services;
                if (pkg.manifest.permissions.includes('analysis')) runtime.analysis = await import('../services/analysis.js');
                const namePicker = pkg.manifest.namePicker === true && pkg.manifest.permissions.includes('references')
                    ? await import('../services/progress/names.js') : null;
                const locationPicker = pkg.manifest.locationPicker === true && pkg.manifest.permissions.includes('references')
                    ? await import('../services/progress/locations.js') : null;
                active();
                const context = sdk(id, runtime, namePicker, locationPicker);
                runtime.context = context;
                runtime.quick = module.quick;
                const app = pkg.manifest.stores.includes('progress')
                    ? (await getProgress()).activate(id, module, context) : module.activate(context);
                active();
                ensure(typeof app?.mount === 'function', 'BAD_ENTRY', '应用缺少可用的窗口。');
                runtime.app = app;
                return app;
            });
        }
        let app;
        try { app = await untilAborted(runtime.ready, runtime.control.signal); }
        catch (error) {
            if (runtimes.get(id) === runtime) stop(id);
            throw error;
        }
        runtime.active();
        return { app, runtime };
    }

    async function automate(source, version, grant, runtime) {
        try {
            runtime.active();
            const record = state.data[source];
            const spec = directory.get(source).manifest.automation;
            if (record?.version !== version || spec?.name !== grant.name || !own(record.value, spec.field)) return;
            let used = false;
            const send = payload => {
                runtime.active();
                ensure(!used && contracts[spec.name].acceptsField(payload, record.value[spec.field]),
                    'DENIED', '自动操作超出授权内容。');
                used = true;
                return invoke(source, spec.name, payload, { grant, version });
            };
            await runtime.app.events?.['self.saved@1']?.({
                version, value: structuredClone(record.value), signal: runtime.control.signal, send,
            });
        } catch (error) {
            if (!signal.aborted && !runtime.control.signal.aborted && state.grants[source]?.id === grant.id &&
                state.data[source]?.version === version && error.code !== 'EXPIRED') {
                report({ error: true, text: '资料已保存，自动联动未完成。' + error.message });
            }
        }
    }

    async function invoke(source, name, value, { grant, version, external }) {
        const from = access(source);
        const choices = directory.providers(state, source, name);
        const target = grant?.target ?? choices[0];
        ensure(target && choices.includes(target), 'UNAVAILABLE', '没有可用的接收应用。');
        const to = access(target), contract = contracts[name];
        const input = structuredClone(value);
        ensure(contract.input(input), 'INVALID_INPUT', '共享内容不符合要求或超过长度限制。');
        const control = new AbortController(), job = { control, source, target, grant };
        const { signal: request } = control;
        const disconnect = connect(external, control);
        const verify = () => {
            checkLive(request);
            access(source, from);
            access(target, to);
            ensure(!retiring.has(source) && !retiring.has(target), 'EXPIRED', '应用已开始停止。');
            if (grant) ensure(!blocked.has(grant.id) && state.grants[source]?.id === grant.id && grant.from === from && grant.to === to &&
                grant.name === name && state.data[source]?.version === version,
                'EXPIRED', '授权或保存版本已更新。');
        };
        const finish = error => {
            disconnect();
            if (!calls.delete(job) || signal.aborted) return;
            if (error && !request.aborted) report({ text: error.message, error: true });
            changed();
        };
        try {
            verify();
            calls.add(job);
            request.addEventListener('abort', () => finish(), { once: true });
            if (!grant) {
                const sourceName = directory.get(source).manifest.name, targetName = directory.get(target).manifest.name;
                const allowed = await untilAborted(confirm({
                    title: sourceName + ' → ' + targetName,
                    description: contract.explanation, preview: contract.preview(input), accept: '仅允许这一次', signal: request,
                }), request);
                ensure(allowed === true, 'DECLINED', '已取消分享。');
            }
            verify();
            const { app, runtime } = await load(target);
            verify();
            // Check durable authorization again after lazy loading, even in another tab.
            const stored = await storage.load(key, request);
            verify();
            ensure(stored.apps[source]?.instance === from && stored.apps[target]?.instance === to &&
                (!grant || (stored.grants[source]?.id === grant.id && stored.data[source]?.version === version)),
                'EXPIRED', '应用或授权已在其他窗口中变更。');
            runtime.active();
            const command = app.commands?.[name];
            ensure(typeof command === 'function', 'BAD_PROVIDER', '目标应用没有提供对应操作。');
            const result = await untilAborted(command(input, { signal: request, finished: finish }), request);
            verify();
            ensure(contract.output(result), 'BAD_PROVIDER', '应用返回的回执无效。');
            disconnect();
            if (calls.has(job)) changed();
            const receiver = directory.get(target).manifest.name;
            report({ text: grant ? '已保存，' + receiver + '已接收本次联动。' : receiver + '已接收，仅本次有效。' });
            return structuredClone(result);
        } catch (error) {
            control.abort();
            finish();
            throw error;
        }
    }

    // A committed record, including "later" or the last uninstall, is a
    // permanent per-chat choice. Renewing the same session on each message
    // must not turn a newly saved default into an unsolicited installation.
    if (firstLoad && presets && !state.revision && directory.list().length) {
        try {
            const library = await readLibrary(signal);
            if (library.defaultId) await installPreset(library, library.defaultId, 0, signal, true);
        } catch (error) {
            guard();
            // If another window initialized this chat first (or the receipt
            // was lost), open its committed data, never repeat the install.
            state = validateRecord(await storage.load(key, signal), key);
            guard();
            if (!state.revision) report({ error: true, text: '已跳过自动选装。' + error.message });
        }
    }
    if (state.progress && !scope.generating && scope.context &&
        Object.keys(state.progress.owners ?? {}).some(id => state.apps[id]?.enabled)) {
        persistObservations();
        void import('../host/selection.js').then(({ noteVisibleCollisions }) => {
            guard();
            noteVisibleCollisions(progressScope);
        }).catch(() => { /* selection is checked again before any use */ });
    }
    registerBranchReceiver({ scope: progressScope, signal, report, restore: async (file, check) =>
        (await getProgress()).restore(file, () => { guard(); check(); }, signal) });
    return {
        snapshot, manage, installSelected, presets, setFloorVisible, link, configureLink, revoke,
        promptPresets: settingsLibrary('prompts', guard, signal), externalLibraryChange,
        backups() { guard(); return structuredClone(state.progressBackups ?? []); },
        async protect(action, options) {
            const result = await (await getProgress()).protect(action, options);
            guard();
            return result;
        },
        async mountHistory(root, floor, viewSignal) {
            guard();
            checkLive(viewSignal);
            floor?.assertActive();
            const available = participants();
            const owner = (available.find(m => state.progress?.owners?.[m.id]) ?? available[0])?.id;
            ensure(owner, 'UNAVAILABLE', '请先启用一款记录剧情进度的应用。');
            const instance = access(owner);
            const ctx = { scratch: {}, signal, assertActive: () => access(owner, instance) };
            const service = await getProgress();
            return service.activate(owner, { mountEditor() {} }, ctx).mount(root, {
                floor, viewSignal, historyOnly: true, historyOwners: () => participants().map(m => m.id),
            });
        },
        async quick(id, action, { floor, signal: caller = signal } = {}) {
            checkLive(caller);
            guard();
            // A click belongs to the displayed candidate, before lazy loading
            // the app or progress service gives the host a chance to swipe.
            const ticket = selection(progressScope, floor);
            const { runtime } = await load(id);
            const active = () => {
                runtime.active();
                checkLive(caller);
                ticket.assertActive();
                ensure(!retiring.has(id), 'EXPIRED', '应用正在停止。');
            };
            active();
            ensure(typeof runtime.quick === 'function' && directory.get(id).manifest.stores.includes('progress'),
                'UNAVAILABLE', '应用没有此快捷操作。');
            const service = await getProgress();
            active();
            const view = await service.open(id, runtime.context, { floor, viewSignal: caller, beforeWrite: active });
            active();
            const saved = view.read();
            ensure(!saved.readOnly && !saved.draft, 'DIRTY', '请先到当前进度保存或放弃草稿。');
            const receipt = await runtime.quick(action, { view, host: runtime.services?.host, newId: uniqueId, assertActive: active });
            active();
            return { ...receipt, check() { active(); view.check(); } };
        },
        appearance() { guard(); return structuredClone(state.appearance ?? {}); },
        setAppearance(value) {
            guard();
            const copy = structuredClone(value);
            return serialize(next => { next.appearance = copy; });
        },
        search, tileData, materials, generationMaterials, enablePrompt, enablePrompts, afterReply, turnSummaries, worldScan,
        canExport() {
            guard();
            return !!state.progress || directory.list().some(m => m.shareBackup &&
                (own(state.data, m.id) || m.backupLibrary && !!state.preferences?.[m.id]?.value));
        },
        hasPrompts() { guard(); return Object.values(state.apps).some(app => app.enabled && app.prompt); },
        hasInline() { guard(); return state.apps[reviewer()?.id]?.analysis?.delivery === 'inline'; },
        async restoreChat(file) {
            guard();
            const { restoreChat } = await import('../services/transfer.js');
            return restoreChat({ file, scope, current: () => { guard(); return state; },
                directory, drafts, signal, confirm,
                save: (values, check, preferences = {}) => serialize(next => {
                    for (const [owner, value] of Object.entries(values)) {
                        const m = directory.get(owner).manifest;
                        ensure(m.shareBackup && m.stores.includes('chat') && next.audioPending?.app !== owner, 'DENIED',
                            '只能恢复未在清除中的普通应用数据。');
                        next.data[owner] = { schema: m.dataVersion, version: (next.data[owner]?.version ?? 0) + 1,
                            value: structuredClone(value) };
                    }
                    for (const [owner, value] of Object.entries(preferences)) {
                        const m = directory.get(owner).manifest;
                        ensure(m.backupLibrary && m.shareBackup && m.stores.includes('chat') && m.permissions.includes('preferences') &&
                            next.audioPending?.app !== owner, 'DENIED', '当前应用无法恢复预设库。');
                        (next.preferences ??= {})[owner] = {
                            version: (next.preferences[owner]?.version ?? 0) + 1, value: structuredClone(value),
                        };
                    }
                    return () => {
                        for (const owner of new Set([...Object.keys(values), ...Object.keys(preferences)])) {
                            cancelCalls(c => c.source === owner || c.target === owner);
                            stop(owner);
                            if (!unfinished(drafts.get(owner)?.memory)) drafts.delete(owner);
                        }
                    };
                }, check),
            });
        },
        async restoreProgress(file) {
            const service = await getProgress();
            const text = await service.restore(file);
            guard();
            for (const hash of state.uncertain ?? []) uncertain.add(hash);
            if (text) report({ text });
        },
        stopCalls() { guard(); cancelCalls(() => true); },
        async mount(id, root, options = {}, viewSignal) {
            const { app, runtime } = await load(id);
            if (runtime.refresh) await runtime.refresh();
            checkLive(viewSignal);
            runtime.active();
            options.floor?.assertActive();
            const release = await app.mount(root, { ...options, viewSignal });
            return typeof release === 'function' ? release : () => {};
        },
        exportData() {
            guard();
            const data = {};
            for (const m of directory.list()) {
                if (m.shareBackup && m.stores.includes('chat') && own(state.data, m.id))
                    data[m.id] = structuredClone(state.data[m.id]);
            }
            return { format: 'amin-app-content/1', scope: key, chat: scope.label, data };
        },
        async exportAll() {
            const output = this.exportData();
            const expected = state.token;
            const { exportLibraries } = await import('../services/transfer.js');
            guard();
            ensure(state.token === expected, 'CONFLICT', '导出期间资料已更新，请重试。');
            try {
                const libraries = exportLibraries(state);
                if (Object.keys(libraries).length) output.libraries = libraries;
            } catch {
                output.omitted = ['预设库无法核验，已排除。'];
            }
            if (state.progress) {
                const raw = await storage.rawProgress(key, signal);
                guard();
                ensure(state.token === expected, 'CONFLICT', '导出期间资料已更新，请重试。');
                let belongs = false;
                if (typeof raw === 'string') {
                    try { belongs = JSON.parse(raw)?.key === key; } catch { /* never export an unscoped record */ }
                }
                if (!belongs) (output.omitted ??= []).push('进度原始记录缺失或无法核实聊天归属，已排除。');
                else {
                    const { sha256HexSync } = await import('../services/progress/digest.js');
                    guard();
                    ensure(state.token === expected, 'CONFLICT', '导出期间资料已更新，请重试。');
                    output.progress = { index: structuredClone(state.progress), raw };
                    if (uncertain.size) output.progress.uncertain = [...uncertain];
                    if (sha256HexSync(raw) !== state.progress.digest) {
                        output.warning = '进度原始记录与保存索引不符，导出内容仅供核对。';
                    }
                }
            }
            return output;
        },
        isCurrent(token) { return state.token === token; },
    };
}
