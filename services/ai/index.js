import { checkLive, connect, ensure, failure, uniqueId, untilAborted } from '../../core/guard.js';
import { assemble, independent, kinds, modes, parameters, profile, readConfig } from './config.js';
import { independentRequest, listModels, requestBody } from './transport.js';
import { sha256HexSync } from '../progress/digest.js';
import { hostBinding, profileBinding } from './route.js';

// Page-only, outside all chat records, history, previews and exports.
const credentials = new Map(), histories = new Map(), queues = new Map(), pending = new Map();
const changed = () => failure('MODEL_CHANGED', '连接、密钥或预设已变化，请重新确认。');
function track(key, id, control) {
    const jobs = pending.get(key) ?? new Map();
    pending.set(key, jobs);
    jobs.set(control, id);
    return () => {
        jobs.delete(control);
        if (!jobs.size && pending.get(key) === jobs) pending.delete(key);
    };
}
function revoke(key, id) {
    credentials.get(key)?.delete(id);
    for (const [control, profile] of pending.get(key) ?? []) {
        if (profile === id) control.abort(changed());
    }
}
export function clearAI(key) {
    credentials.delete(key);
    for (const control of pending.get(key)?.keys() ?? []) control.abort();
    histories.delete(key);
}

// A committed same-page edit can carry a key forward by one revision only.
// Missing revisions could hide deletion/recreation or a temporary change of
// address in a different tab. A failed reconciliation must never fail a save.
export function syncAI(key, identity, value) {
    try {
        const entries = credentials.get(key);
        if (!entries?.size) return;
        const { instance, version } = identity;
        const profiles = readConfig(value).profiles;
        for (const [id, entry] of entries) {
            const p = profiles.find(profile => profile.id === id);
            if (instance && entry.install === instance && entry.version + 1 === version &&
                p?.mode === entry.mode && p.base === entry.address) entry.version = version;
            else revoke(key, id);
        }
    } catch { clearAI(key); }
}

function connections(ctx, withBinding = false) {
    const service = ctx.ConnectionManagerRequestService;
    if (typeof service?.sendRequest !== 'function') return [];
    try {
        const rows = service.getSupportedProfiles();
        return rows.filter(p => typeof p?.id === 'string' && p.id && p.enabled !== false &&
            !(globalThis.__TAURI_RUNNING__ && ctx.CONNECT_API_MAP?.[p.api]?.selected === 'textgenerationwebui'))
            .map(p => ({ id: p.id, name: String(p.name || p.id), model: String(p.model ?? ''),
                api: String(p.api ?? ''), preset: String(p.preset ?? ''),
                ...(withBinding ? profileBinding(ctx, p) : {}) }));
    } catch { return []; }
}
function route(ctx, p, hasRelay) {
    if (p.mode === 'profile') {
        const list = connections(ctx, true).filter(c => c.id === p.connection);
        ensure(list.length === 1, 'UNAVAILABLE', '指定的酒馆连接不可用，请重新选择。');
        const selected = list[0];
        const kind = ctx.CONNECT_API_MAP?.[selected.api]?.selected;
        if (kind && selected.preset) {
            const manager = ctx.getPresetManager?.(kind);
            if (manager?.getCompletionPresetByName) ensure(manager.getCompletionPresetByName(selected.preset),
                'UNAVAILABLE', '指定的酒馆连接缺少原先的预设。');
        }
        return { selected, known: selected.known, call: ctx.ConnectionManagerRequestService.sendRequest,
            label: [modes.profile, selected.name, selected.api, selected.model, selected.preset, selected.hint].filter(Boolean).join(' · ') };
    }
    if (independent(p)) {
        ensure(p.model, 'UNAVAILABLE', '请在 AI 设置中手填模型或读取列表后保存。');
        ensure(p.mode !== 'relay' || hasRelay(), 'UNAVAILABLE', '当前宿主没有 TT 后台通道，不会改用直接连接。');
        return { label: modes[p.mode] + ' · ' + p.base + '/chat/completions · ' + p.model };
    }
    const quiet = p.mode === 'quiet';
    const call = quiet ? ctx.generateQuietPrompt : ctx.generateRaw;
    ensure(typeof call === 'function', 'UNAVAILABLE', '酒馆未提供该生成接口，请在 AI 设置中更换连接。');
    const settings = ctx.chatCompletionSettings;
    const source = settings?.chat_completion_source;
    let model, preset;
    try { model = settings && ctx.getChatCompletionModel?.(settings); } catch { /* optional host metadata */ }
    try { preset = ctx.getPresetManager?.(ctx.mainApi)?.getSelectedPresetName?.(); } catch { /* optional host metadata */ }
    const binding = hostBinding(ctx, model);
    return { call, engine: ctx.mainApi, source, model, preset, ...binding,
        label: ctx.aminPreview === true ? '本机示例（模拟回复，不联网）' :
            [modes[p.mode], ctx.mainApi, source, model, binding.hint, quiet && preset].filter(Boolean).join(' · ') };
}
function plan(config, app) {
    const id = config.routes.find(r => r.app === app)?.id ?? config.defaultId;
    const p = config.profiles.find(item => item.id === id);
    return { p, preset: config.presets.find(row => row.id === p.preset) };
}
function schedule(key, job) {
    if (!key) return job();
    const task = (queues.get(key) ?? Promise.resolve()).then(job);
    const tracked = task.then(() => {}, () => {}).finally(() => {
        if (queues.get(key) === tracked) queues.delete(key);
    });
    queues.set(key, tracked);
    return task;
}
const publicErrors = new Set(['EXPIRED','DECLINED','PROMPT_SIZE','MODEL_CHANGED','AI_CONFIG','UNAVAILABLE',
    'HTTP','FORMAT','INTERRUPTED','TRUNCATED','STREAM','LIMIT','EMPTY','EXPIRED_KEY','TIMEOUT']);

export function createAI({ scope, manifest, assertActive, signal, confirm, settings = () => null,
    aiIdentity = () => ({ instance: 'local', version: 0 }), verifyAI,
    apps = () => [], fetchImpl = globalThis.fetch, hasRelay = () => typeof globalThis.__TAURITAVERN__?.invoke?.safeInvoke === 'function' }) {
    const key = scope.key, app = manifest.id;
    const active = () => { checkLive(signal); assertActive(); ensure(scope.key === key, 'EXPIRED', '聊天已切换。'); };
    const context = () => { active(); return scope.context(); };
    const config = () => { active(); return readConfig(settings()); };
    const identity = () => {
        const { instance, version } = aiIdentity();
        return JSON.stringify([instance, version]);
    };
    function credential(p) {
        const item = credentials.get(key)?.get(p.id);
        if (!item) return;
        const { instance, version } = aiIdentity();
        if (instance && instance === item.install && version === item.version &&
            item.address === p.base && item.mode === p.mode) return item;
    }
    const saved = id => {
        const p = config().profiles.find(item => item.id === id);
        ensure(p && independent(p), 'AI_CONFIG', '请先保存独立接口配置。');
        return p;
    };
    const current = probe => {
        const selected = probe ? {
            p: { ...saved(probe), structured: true },
            preset: { name: '仅测试格式', blocks: [{ type: 'request', role: 'user', enabled: true }] },
        } : plan(config(), app);
        return { ...selected, target: route(context(), selected.p, hasRelay) };
    };
    function canGenerate() {
        active();
        try {
            const { p } = current();
            return p.mode !== 'relay' || !!credential(p);
        }
        catch { return false; }
    }
    function routeSnapshot() {
        const chosen = current(), { p, target, preset } = chosen;
        ensure(p.mode !== 'quiet', 'UNAVAILABLE', '静默预设可能另带历史和世界书。自动分析请改用明确的模型连接。');
        ensure(independent(p) || target.known, 'UNAVAILABLE',
            '无法核实自动分析的模型、目的地或代理，请手动逐次确认，或改用明确的独立连接。');
        const secret = independent(p) && credential(p);
        if (p.mode === 'relay') ensure(secret, 'EXPIRED_KEY', '请先提供本页后台凭据。');
        const stamp = sha256HexSync(JSON.stringify([chosen, secret?.instance ?? '', identity()]));
        return { stamp, label: target.label + ' · ' + preset.name + ' · 最多 ' + p.maxTokens + ' 输出' +
            (secret ? ' · 使用本页密钥' : '') };
    }
    async function run(prompt, { signal: caller, assertActive: verifySource, verify, materials, schema } = {}, probe, automatic) {
        const control = new AbortController(), stopped = control.signal;
        const detach = [connect(signal, control), connect(caller, control)];
        let timer, timedOut = false, task;
        const check = () => { checkLive(stopped); active(); verifySource?.(); };
        try {
            check();
            ensure(typeof prompt === 'string' && prompt.trim() && prompt.length <= 80000,
                'PROMPT_SIZE', '提示内容为空或超过 8 万字符，请减少参考范围。');
            const initial = current(probe), { p, preset, target } = initial;
            const stamp = JSON.stringify(initial);
            const install = identity();
            const secret = independent(p) ? credential(p) : undefined;
            detach.push(track(key, independent(p) ? p.id : null, control));
            if (p.mode === 'relay') ensure(secret, 'EXPIRED_KEY', 'TT 后台需要本页独立密钥，请到 AI 设置填写。');
            const { messages, missing } = assemble(preset, prompt, materials);
            const body = independent(p) ? requestBody(p, messages, schema) : null;
            const text = messages.length === 1 && messages[0].role === 'user' ? messages[0].content :
                messages.map(m => '[' + m.role + ']\n' + m.content).join('\n\n');
            const preview = body ? JSON.stringify(body, null, 2) : p.mode === 'profile' ? JSON.stringify(messages, null, 2) : text;
            ensure(preview.length <= 80000, 'PROMPT_SIZE', '完整请求超过 8 万字符，未发送。请减少参考范围。');
            const guard = () => {
                check();
                if (automatic) ensure(automatic === routeSnapshot().stamp, 'MODEL_CHANGED', '自动分析的连接或预设已变化，请重新授权。');
                let now;
                try { now = current(probe); } catch { /* unavailable configuration is also a change */ }
                ensure(now && identity() === install && JSON.stringify(now) === stamp &&
                    (!independent(p) || credential(p) === secret), 'MODEL_CHANGED', '连接、密钥或预设已变化，请重新确认。');
            };
            const verifyLive = async () => {
                guard();
                if (verify) { await untilAborted(verify(), stopped); guard(); }
                if (verifyAI) { await untilAborted(verifyAI(stopped), stopped); guard(); }
            };
            const details = independent(p) ? (secret ? '随请求携带本页密钥。' : '本次不携带密钥。') :
                p.mode === 'profile' ? '采用连接的采样参数，不切换主聊天。' :
                p.mode === 'quiet' ? '酒馆会按静默预设另行组装上下文，可能附带聊天和世界书。' : '宿主可能另附自身设置。';
            const ok = automatic ? automatic === routeSnapshot().stamp : await untilAborted(confirm({
                title: independent(p) ? '交给独立模型' : '交给酒馆模型',
                description: [manifest.name || app || '写作', '本次使用' + target.label + '，可能产生费用。', details,
                    '预设「' + preset.name + '」 · 输出上限 ' + p.maxTokens + ' · ' + p.timeout + ' 秒',
                    missing.length ? '未提供，已略过 ' + missing.join('、') : ''].filter(Boolean).join('\n'),
                preview, accept: probe ? '测试一次' : '生成候选', signal: stopped,
            }), stopped);
            check();
            ensure(ok === true, 'DECLINED', '已取消生成。');
            guard();
            const list = histories.get(key) ?? [];
            histories.set(key, list);
            task = { id: uniqueId(), app: manifest.name || app, name: p.name, state: '排队中', controller: control };
            list.unshift(task);
            timer = setTimeout(() => { timedOut = true; control.abort(); }, p.timeout * 1000);
            const queue = p.mode === 'quiet' ? 'quiet' : p.parallel ? null : JSON.stringify([key, aiIdentity().instance, p.id]);
            const result = await untilAborted(schedule(queue, async () => {
                await verifyLive();
                guard();
                task.state = '生成中';
                const ctx = context();
                if (body) return untilAborted(independentRequest(fetchImpl, p, body, secret?.value, stopped), stopped);
                if (p.mode === 'quiet') ensure(!scope.generating, 'UNAVAILABLE', '酒馆正在生成正文，请完成后再发起静默生成。');
                return hostRequest(ctx, p, messages, stopped, text);
            }), stopped);
            await verifyLive();
            guard();
            ensure(typeof result === 'string' && result.trim(), 'EMPTY', '模型未返回可用文字。');
            if (body?.response_format) {
                let parsed;
                try { parsed = JSON.parse(result); } catch { /* keep input and provider data private */ }
                ensure(parsed !== undefined && (body.response_format.type !== 'json_object' ||
                    (parsed && typeof parsed === 'object' && !Array.isArray(parsed))), 'FORMAT', '模型没有返回要求的 JSON 格式。');
                if (probe) ensure(parsed?.answer === 'ok' && Object.keys(parsed).length === 1, 'FORMAT', '模型没有按照测试结构返回，设置保持不变。');
            }
            task.state = '完成';
            return result;
        } catch (error) {
            if (task) task.state = timedOut ? '超时' : stopped.aborted ? '已取消' : '失败';
            if (timedOut) throw failure('TIMEOUT', '等待模型超时，未应用结果。已发出的请求仍可能计费。');
            if (stopped.reason?.code === 'MODEL_CHANGED') throw stopped.reason;
            checkLive(stopped);
            if (publicErrors.has(error?.code)) throw error;
            throw failure('GENERATION', '模型请求未完成，未应用结果。请检查网络、模型和权限。');
        } finally {
            clearTimeout(timer);
            for (const release of detach) release();
            if (task) {
                delete task.controller;
                const list = histories.get(key);
                if (list) histories.set(key, list.filter((item,i) => i < 30 || item.controller));
            }
        }
    }

    async function hostRequest(ctx, p, messages, stopped, text) {
        try {
            if (p.mode === 'profile') {
                const value = await ctx.ConnectionManagerRequestService.sendRequest(p.connection, messages, p.maxTokens,
                    { stream: false, signal: stopped, extractData: true, includePreset: true, includeInstruct: true });
                return value?.content;
            }
            if (p.mode === 'quiet') return await ctx.generateQuietPrompt({ quietPrompt: text, responseLength: p.maxTokens });
            return await ctx.generateRaw({ prompt: text, responseLength: p.maxTokens });
        } catch { throw failure('GENERATION', '酒馆生成失败。'); }
    }

    const admin = app === 'amin.ai' ? Object.freeze({
        read: readConfig, modes: { ...modes }, kinds: { ...kinds }, parameters, newProfile: () => profile(), newId: uniqueId,
        apps: () => { active(); return apps().map(({id,name}) => ({id,name})); },
        connections: () => connections(context()), hasRelay,
        hasKey(id) { return !!credential(saved(id)); },
        setKey(id, value) {
            const p = saved(id);
            ensure(typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/u.test(value), 'AI_CONFIG', '密钥为空或含有无效字符。');
            const {instance: install, version} = aiIdentity();
            ensure(install, 'EXPIRED', 'AI 设置已不可用，请重新打开。');
            revoke(key, id);
            if (!credentials.has(key)) credentials.set(key, new Map());
            credentials.get(key).set(id, { address: p.base, mode: p.mode, value, instance: uniqueId(), install, version });
        },
        forget(id) { active(); revoke(key,id); },
        async probe(id, caller) {
            await run('只返回一个 JSON 对象，唯一字段 answer 的值为字符串 ok。', { signal: caller,
                schema: { name: 'format_check', schema: { type: 'object', additionalProperties: false,
                    properties: { answer: { type: 'string', enum: ['ok'] } }, required: ['answer'] } },
            }, id);
        },
        tasks() { active(); return (histories.get(key) ?? []).map(({ controller, ...item }) => ({ ...item, running: !!controller })); },
        cancel(id) { active(); histories.get(key)?.find(item => item.id === id)?.controller?.abort(); },
        async models(id, caller) {
            const p = saved(id), secret = credential(p), install = identity();
            ensure(p.mode === 'direct', 'UNAVAILABLE', '仅支持从已保存的直连接口获取模型列表。');
            const control = new AbortController(), stopped = control.signal;
            const detach = [connect(signal, control), connect(caller, control), track(key, id, control)];
            let timer;
            try {
                const guard = () => {
                    checkLive(stopped);
                    ensure(identity() === install && JSON.stringify(saved(id)) === JSON.stringify(p) && credential(p) === secret,
                        'MODEL_CHANGED', '连接或密钥已变化。');
                };
                guard();
                const ok = await untilAborted(confirm({ title: '读取可用模型', description: secret ? '将携带该接口的本页密钥。' : '不携带密钥。',
                    preview: 'GET ' + p.base + '/models', accept: '读取列表', signal: stopped }), stopped);
                guard();
                ensure(ok === true, 'DECLINED', '已取消读取。');
                timer = setTimeout(() => control.abort(), p.timeout * 1000);
                if (verifyAI) { await untilAborted(verifyAI(stopped), stopped); guard(); }
                const models = await untilAborted(listModels(fetchImpl, p.base, secret?.value, stopped), stopped);
                guard();
                if (verifyAI) { await untilAborted(verifyAI(stopped), stopped); guard(); }
                return models;
            } catch (error) {
                if (stopped.reason?.code === 'MODEL_CHANGED') throw stopped.reason;
                if (publicErrors.has(error?.code)) throw error;
                throw failure('GENERATION', '无法读取模型列表，可手动填写。');
            } finally {
                clearTimeout(timer);
                detach.forEach(fn => fn());
            }
        },
    }) : undefined;
    return { canGenerate, generate: (prompt, options) => run(prompt, options), ...(admin ? { admin } : {}),
        ...(manifest.permissions?.includes('analysis') ? { background: Object.freeze({
            route: routeSnapshot,
            generate(prompt, options, stamp) {
                ensure(stamp && stamp === routeSnapshot().stamp, 'MODEL_CHANGED', '自动分析所用连接已经变化，请重新授权。');
                return run(prompt, options, undefined, stamp);
            },
        }) } : {}),
    };
}
