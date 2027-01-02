import { ensure, uniqueId, failure } from '../core/guard.js';
import { bindCompletion } from './completion.js';
import { armReply, sameReply, separateReply } from './inline-reply.js';

const pendingProfiles = new WeakMap();
const profileKey = 'aminPlatformProfileV1';
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const identifier = value => nonempty(value) || (Number.isSafeInteger(value) && value >= 0);

function userScope(ctx) {
    const handle = ctx.user?.handle ?? ctx.userAccount?.handle;
    if (nonempty(handle)) return ['user', handle];
    const settings = ctx.extensionSettings;
    if (!settings || typeof settings !== 'object') return null;
    if (nonempty(settings[profileKey])) return ['profile', settings[profileKey]];
    // Until first installation this id stays in memory. Opening an empty system
    // never creates a character, chat entry, message id, setting or prompt.
    if (!pendingProfiles.has(settings)) pendingProfiles.set(settings, uniqueId());
    return ['profile', pendingProfiles.get(settings)];
}

export function describeChat(ctx, expected) {
    if (!ctx || !Array.isArray(ctx.chat) || !nonempty(ctx.chatMetadata?.integrity)) return null;
    const chat = typeof ctx.getCurrentChatId === 'function' ? ctx.getCurrentChatId() : ctx.chatId;
    if (!identifier(chat) || (expected != null && String(expected) !== String(chat))) return null;
    const user = userScope(ctx);
    if (!user) return null;
    const group = identifier(ctx.groupId);
    const owner = group ? ctx.groupId : ctx.characters?.[ctx.characterId]?.avatar;
    if (!identifier(owner)) return null;
    const who = group ? ctx.groups?.find?.(g => String(g.id) === String(ctx.groupId))?.name || '群聊'
        : ctx.characters?.[ctx.characterId]?.name || '角色';
    const key = JSON.stringify([user, group ? 'group' : 'character', String(owner), String(chat), ctx.chatMetadata.integrity]);
    return { key, chat: String(chat), label: who + ' · ' + String(chat), user, messages: ctx.chat };
}

export function watchTavern(getContext, onScope, { interval = 350, beforeRegenerate,
    profileLocks = typeof window === 'undefined' ? null : globalThis.navigator?.locks } = {}) {
    let current, disposed = false, generating = false, attempt;
    // Without an account handle two fresh tabs cannot prove that they
    // represent the same user. Never copy one tab's provisional ID into
    // another. A tab which loaded before the first save must reload before
    // registering. Existing handles / persisted profiles need no lock.
    let enrollment, releaseProfile;
    function firstWrite(id, write) {
        if (!profileLocks?.request) return write();
        if (enrollment?.id === id) return enrollment.task;
        const task = new Promise((resolve, reject) => {
            profileLocks.request('amin-platform/first-profile', { ifAvailable: true }, async lock => {
                ensure(lock, 'PROFILE', '另一个窗口正在首次登记本机账号。请等它保存设置后刷新本窗口再试。');
                await write();
                if (disposed) return reject(failure('EXPIRED', '本机账号已切换。'));
                const held = new Promise(done => { releaseProfile = done; });
                resolve();
                await held;
            }).catch(reject);
        });
        const record = enrollment = { id, task };
        task.catch(() => { if (enrollment === record) enrollment = null; });
        return task;
    }
    const ctx = getContext();
    const events = ctx?.eventTypes ?? ctx?.event_types ?? {}, bus = ctx?.eventSource;
    const subscriptions = [];
    function on(name, fn) {
        if (!events[name] || !bus?.on) return;
        bus.on(events[name], fn);
        subscriptions.push(() => (bus.removeListener ?? bus.off)?.call(bus, events[name], fn));
    }
    function clear() {
        current = null;
        generating = false;
        attempt = null;
        onScope(null);
    }
    function matches(ticket) {
        if (!ticket || current !== ticket || disposed) return false;
        const live = describeChat(getContext());
        // SillyTavern's updateChatMetadata replaces the entire object even
        // for an unrelated setting. Compare the durable key and live chat.
        return live?.key === ticket.key && live.messages === ticket.messages;
    }
    function accept(expected, reason, completed = false, inlineResult) {
        if (disposed) return;
        const selected = describeChat(getContext(), expected);
        if (!selected) {
            // An old CHAT_CHANGED callback can arrive after the newer payload.
            if (!matches(current)) clear();
            return;
        }
        // TT reuses the chat array when it replaces every row on a native
        // reload. Row object identity only has meaning within one load.
        const fresh = current?.key !== selected.key || reason === 'chat';
        selected.chatLoad = fresh ? Object.freeze({}) : current.chatLoad;
        if (fresh) { generating = false; attempt = null; }
        const ticket = current = selected;
        ticket.probes = new Set();
        const assertActive = () => {
            if (matches(ticket)) return;
            if (!disposed && current === ticket) clear();
            throw failure('EXPIRED', '聊天正在切换，本次操作已作废。');
        };
        const ensureProfile = async () => {
            assertActive();
            const live = getContext();
            if (ticket.user[0] !== 'profile') return;
            if (enrollment?.id === ticket.user[1]) {
                await enrollment.task;
                assertActive();
                if (live.extensionSettings[profileKey] === ticket.user[1]) return;
                throw failure('PROFILE', '本机用户标识已变化，请重新载入设置。');
            }
            const existing = live.extensionSettings[profileKey];
            if (existing === ticket.user[1]) return;
            ensure(existing == null || existing === '', 'PROFILE', '本机用户标识异常，未覆盖原配置。请先核对酒馆账号。');
            ensure(typeof live.saveSettingsDebounced === 'function', 'PROFILE', '当前酒馆无法保存用户标识。');
            await firstWrite(ticket.user[1], async () => {
                assertActive();
                const settings = getContext().extensionSettings;
                ensure(settings === live.extensionSettings && (settings[profileKey] == null || settings[profileKey] === ''),
                    'PROFILE', '本机用户标识已变化，请重新载入设置。');
                settings[profileKey] = ticket.user[1];
                try { await live.saveSettingsDebounced(); }
                catch {
                    if (settings[profileKey] === ticket.user[1]) delete settings[profileKey];
                    throw failure('PROFILE', '本机用户标识尚未保存，请稍后重试。');
                }
            });
            assertActive();
        };
        onScope({ key: ticket.key, chatLoad: ticket.chatLoad, accountKey: JSON.stringify(ticket.user), label: ticket.label, assertActive, ensureProfile, reason, generating, completed,
            ...(completed ? { assertCompleted: bindCompletion(() => { assertActive(); return ticket.messages; }) } : {}),
            ...(completed && inlineResult ? { inlineResult } : {}),
            canInline: !!(attempt && events.MESSAGE_RECEIVED && events.GENERATION_ENDED && events.GENERATION_STOPPED),
            armInline(value) {
                try {
                    return generating && !!events.MESSAGE_RECEIVED && !!events.GENERATION_ENDED &&
                        !!events.GENERATION_STOPPED && matches(ticket) && armReply(attempt, value);
                } catch { return false; }
            },
            observeSelection(verify) {
                assertActive();
                ticket.probes.add(verify);
                return () => ticket.probes.delete(verify);
            },
            context: () => { assertActive(); return getContext(); } });
    }
    function check() {
        const ticket = current;
        if (!ticket) return;
        if (!matches(ticket)) { clear(); return; }
        // Some host versions reorder rows in place without publishing any
        // move event. Only an open, selection-bound view subscribes here.
        for (const verify of ticket.probes) {
            try { verify(); }
            catch {
                if (matches(ticket)) accept(ticket.chat, 'message');
                return;
            }
        }
    }
    on('CHAT_CHANGED', id => accept(id, 'chat'));
    on('APP_READY', () => { if (!current) accept(undefined, 'startup'); });
    const renew = (reason, completed = false, inlineResult) => {
        if (current && !matches(current)) clear();
        if (current) accept(current.chat, reason, completed, inlineResult);
    };
    const streamFinished = processor => processor?.isFinished === true &&
        processor.isStopped === false && processor.abortController?.signal?.aborted === false;
    const validStream = () => !attempt.stream || (attempt.stream === getContext()?.streamingProcessor &&
        streamFinished(attempt.stream) && current?.messages.at(-1) === attempt.tail && Date.now() - attempt.ended <= 5000);
    function complete(stopped) {
        const last = current?.messages.at(-1);
        const confirmed = !!(attempt && !stopped && !attempt.options?.signal?.aborted &&
            current?.key === attempt.key && current.messages === attempt.chat && last && attempt.received === last &&
            nonempty(last.mes) && last.mes === attempt.text && (last.swipe_id ?? 0) === attempt.candidate && (last !== attempt.last ||
            last.mes !== attempt.previous && !attempt.known.includes(last.mes)) &&
            validStream() && (!attempt.inline?.output || sameReply(attempt, last)));
        const inline = attempt?.inline;
        attempt = null;
        generating = false;
        renew('message', confirmed, confirmed && inline ? { ticket: inline.ticket, output: inline.output } : undefined);
    }
    for (const name of ['MESSAGE_SWIPED', 'MESSAGE_SWIPE_DELETED', 'MESSAGE_DELETED', 'MESSAGE_EDITED',
        'MESSAGE_UPDATED', 'MESSAGE_SENT', 'MESSAGE_RECEIVED']) on(name, (index, receivedType) => {
        if (attempt?.stream && name !== 'MESSAGE_RECEIVED') attempt = null;
        if (attempt?.inline && (['MESSAGE_DELETED', 'MESSAGE_UPDATED', 'MESSAGE_SENT'].includes(name) ||
            (name === 'MESSAGE_SWIPED' && (attempt.type !== 'swipe' || Number(index) !== attempt.inline.index)) ||
            (name === 'MESSAGE_RECEIVED' && attempt.received))) attempt = null;
        if (attempt && name === 'MESSAGE_RECEIVED') {
            const chat = current?.messages;
            const row = chat?.[index];
            if (row && Number(index) === chat.length - 1 && !row.is_user && !row.is_system) {
                if (attempt.inline) {
                    try {
                        const stream = getContext()?.streamingProcessor;
                        if (!attempt.options?.signal?.aborted && matches(current) && validStream() &&
                            (!stream || streamFinished(stream))) separateReply(attempt, row, Number(index), receivedType);
                    } catch { /* Native messages and malformed replies remain usable. */ }
                }
                attempt.received = row;
                attempt.text = row.mes;
                attempt.candidate = row.swipe_id ?? 0;
            }
            if (attempt.stream) return complete(false);
        }
        if (attempt && ['MESSAGE_EDITED', 'MESSAGE_SWIPE_DELETED'].includes(name)) attempt = null;
        renew('message');
    });
    on('GENERATION_STARTED', (type, options, dryRun) => {
        if (!current || dryRun) return;
        if (type === 'quiet') {
            if (attempt?.inline) attempt = null;
            return;
        }
        const last = current.messages.at(-1);
        if (!generating && dryRun === false && ['regenerate', 'swipe'].includes(type) &&
            !options?.signal?.aborted && !options?.quiet_prompt && !options?.quietToLoud && !options?.quietImage &&
            last && !last.is_user && !last.is_system && matches(current)) {
            // Advisory only. Never block a native generation, silently undo
            // saved values, or interfere with a quiet extension request.
            try { beforeRegenerate?.(); } catch { /* skip stale or ambiguous advice */ }
        }
        attempt = !generating && dryRun === false && ['normal', 'regenerate', 'swipe'].includes(type) &&
            !options?.quiet_prompt && !options?.quietToLoud && !options?.quietImage
            ? { chat: current.messages, key: current.key, type, last, previous: last?.mes, options,
                known: [...(Array.isArray(last?.swipes) ? last.swipes : [])] } : null;
        generating = true;
        renew('message');
    });
    const finish = stopped => {
        if (stopped && attempt?.stream) { attempt = null; return; }
        if (!generating) return;
        // ST stops its streaming UI before publishing MESSAGE_RECEIVED.
        // Its error and manual-stop paths can also emit ENDED first. Require
        // positive evidence of a completed stream and the same live row.
        const stream = getContext()?.streamingProcessor;
        if (!stopped && attempt && !attempt.received && streamFinished(stream)) {
            Object.assign(attempt, { stream, tail: current?.messages.at(-1), ended: Date.now() });
            generating = false;
            renew('message');
            return;
        }
        complete(stopped || stream?.isStopped || stream?.abortController?.signal?.aborted);
    };
    on('GENERATION_ENDED', () => finish(false));
    on('GENERATION_STOPPED', () => finish(true));
    // Changes to an unfinished selection can precede CHAT_CHANGED by a long time.
    // Invalidate immediately, and don't attach to a new name until payload arrival.
    const timer = interval ? setInterval(check, interval) : null;
    return {
        start() { if (!current) accept(undefined, 'startup'); },
        reload() { if (current) renew('reload'); },
        check,
        dispose() {
            disposed = true;
            releaseProfile?.();
            if (timer) clearInterval(timer);
            for (const unsubscribe of subscriptions) unsubscribe();
            clear();
        },
    };
}

export function createInputAccess({ getNode, assertActive }) {
    const tokens = new WeakMap();
    function input() {
        assertActive();
        const node = getNode();
        ensure(node?.isConnected && typeof node.value === 'string', 'NO_INPUT', '未找到当前聊天输入框。');
        const token = {};
        tokens.set(token, { node, value: node.value });
        return { value: node.value, token };
    }
    function setInput(text, token) {
        assertActive();
        const before = tokens.get(token), node = getNode();
        ensure(before && node === before.node && node.isConnected && node.value === before.value,
            'INPUT_CHANGED', '聊天输入框已经改动，已保留手动输入。');
        ensure(typeof text === 'string' && !node.readOnly && !node.disabled, 'INPUT_DISABLED', '当前输入框暂不可用。');
        tokens.delete(token);
        node.value = text;
        node.dispatchEvent(new node.ownerDocument.defaultView.Event('input', { bubbles: true }));
        assertActive();
        ensure(node === getNode() && node.value === text, 'INPUT_CHANGED', '输入框已被其他功能修改。');
        return input();
    }
    return { input, setInput };
}

export function recentMessages(chat, limit, end = chat.length - 1) {
    ensure(Number.isInteger(limit) && limit > 0 && limit <= 40 && Number.isInteger(end) && end < chat.length && end >= -1,
        'RANGE', '聊天参考范围已经改变。');
    const result = [];
    for (let i = end; i >= 0 && result.length < limit; i--) {
        const item = chat[i];
        if (!item || item.is_system || !nonempty(item.mes)) continue;
        result.push({ name: String(item.name ?? ''), isUser: !!item.is_user, text: item.mes });
    }
    return result.reverse();
}

// Host and legacy settings remain behind this boundary. Only the allowed methods
// are exposed to an application. The caller never gets getContext or API keys.
export async function bindServices(manifest, scope, { assertActive, signal, confirm, settings, apps, session, blocks,
    voiceEpoch, verifyVoice, aiIdentity, verifyAI, scanStore }) {
    const host = {};
    let background;
    const context = () => { assertActive(); return scope.context(); };
    const allows = name => manifest.permissions.includes(name);
    if (allows('input')) {
        let access = createInputAccess({ getNode: () => document.getElementById('send_textarea'), assertActive });
        if (allows('protectInput') && blocks) {
            const { protectInput } = await import('./protected-input.js');
            const registered = await blocks().catch(error => () => { throw error; });
            assertActive();
            access = protectInput(access, registered);
        }
        Object.assign(host, access);
    }
    if (allows('timeline')) {
        const { timeline } = await import('./selection.js');
        assertActive();
        host.timeline = () => { assertActive(); return timeline(scope); };
    }
    if (allows('worldbooks')) {
        const { createWorldbooks } = await import('./worldbooks.js');
        assertActive();
        host.worldbooks = createWorldbooks({ scope, context, assertActive, signal, confirm, scanStore });
    }
    if (allows('recent')) host.recent = (limit, end) => recentMessages(context().chat, limit, end);
    if (allows('research')) {
        const { bindResearch } = await import('./research.js');
        assertActive();
        host.research = bindResearch({ assertActive, signal, confirm });
    }
    if (allows('bookLibrary') || allows('sources')) {
        const { mountBookSearch } = await import('../ui/source-picker.js');
        assertActive();
        host.mountBookSearch = mountBookSearch;
    }
    if (allows('bookLibrary')) {
        const { createBookLibrary } = await import('./worldbooks.js');
        assertActive();
        host.bookLibrary = createBookLibrary({ context, assertActive, signal });
    }
    if (allows('sources')) {
        const { listSources, listSourceBooks, statusContext } = await import('./sources.js');
        assertActive();
        host.listSources = (kind, ids, bookKey) => listSources(kind, { context, assertActive, signal, ids, bookKey });
        host.listSourceBooks = kind => listSourceBooks(kind, { context, assertActive, signal });
        if (manifest.id === 'amin.status') host.statusContext = () => statusContext({ context, assertActive, signal });
    }
    if (allows('generate') || allows('modelSettings')) {
        const { createAI } = await import('../services/ai/index.js');
        assertActive();
        const ai = createAI({ scope, manifest, assertActive, signal, confirm, settings, apps, aiIdentity, verifyAI });
        if (allows('generate')) {
            host.generate = ai.generate;
            host.canGenerate = ai.canGenerate;
        }
        if (allows('modelSettings')) host.ai = ai.admin;
        if (allows('analysis')) {
            background = ai.background;
            host.analysisPreset = ai.analysisPreset;
        }
    }
    let voice;
    if (allows('voice')) {
        const { createVoiceService } = await import('../services/voice/index.js');
        assertActive();
        voice = createVoiceService({ assertActive, signal, confirm, scopeKey: scope.key, session, voiceEpoch, verifyVoice,
            getSettings: () => structuredClone(context().extensionSettings?.aminTTS ?? null) });
    }
    return { host: Object.freeze(host), voice, background, dispose: () => voice?.dispose() };
}
