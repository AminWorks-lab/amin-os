import { checkLive, connect, ensure, failure, uniqueId, untilAborted } from '../../core/guard.js';
import { assemble, independent, kinds, modes, parameters, profile, readConfig, baseURL } from './config.js';
import { independentRequest, listModels, requestBody } from './transport.js';
import { sha256HexSync } from '../progress/digest.js';
import { hostBinding, profileBinding } from './route.js';
import { canOmitReasoning, generateCurrent } from './current.js';
import { checkWindow, requestWindow } from './context.js';
import { clearLocalKeys, keepLocalKeys, localEntry, replaceLocal, seal, unseal,
    publishTemplate, readTemplate, copyTemplate, libraryOf, saveLibrary } from './local.js';
import { appendDraft, editLibrary, fromHost, portable } from './library.js';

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
    try { clearLocalKeys(key); } catch { /* browser storage may be blocked */ }
    credentials.delete(key);
    for (const control of pending.get(key)?.keys() ?? []) control.abort();
    histories.delete(key);
}

// A committed same-page edit can carry a key forward by one revision only.
// Missing revisions could hide deletion/recreation or a temporary change of
// address in a different tab. A failed reconciliation must never fail a save.
export function syncAI(key, identity, value) {
    try {
        const { instance, version } = identity;
        const profiles = readConfig(value).profiles;
        try { keepLocalKeys(key,instance,profiles); } catch { /* optional storage */ }
        const entries = credentials.get(key);
        if (!entries?.size) return;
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
        ...(!quiet && canOmitReasoning(ctx) ? { omitReasoning: true } : {}),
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
function mergedPrompt(messages) {
    return messages.length === 1 && messages[0].role === 'user' ? messages[0].content :
        messages.map(m => '[' + m.role + ']\n' + m.content).join('\n\n');
}
function promptChars(p, messages) {
    return independent(p) || p.mode === 'profile'
        ? messages.reduce((n,m) => n+m.content.length,0)
        : mergedPrompt(messages).length;
}
function automaticPreset({p,preset}, preview = false) {
    // A nonempty placeholder keeps the request's role, position and separators.
    const slot = '〈每次实际组装的分析请求〉';
    const { messages, missing } = assemble(preset,slot);
    const fixed = promptChars(p,messages)-slot.length;
    if (!preview) return { fixed };
    return {
        fixed,
        preview: independent(p) || p.mode === 'profile' ? JSON.stringify(messages,null,2) : mergedPrompt(messages),
        missing,
    };
}
const publicErrors = new Set(['EXPIRED','DECLINED','PROMPT_SIZE','MODEL_CHANGED','AI_CONFIG','UNAVAILABLE','BUDGET',
    'HTTP','FORMAT','INTERRUPTED','TRUNCATED','STREAM','LIMIT','EMPTY','EXPIRED_KEY','TIMEOUT','RESPONSES_REASONING']);

export function createAI({ scope, manifest, assertActive, signal, confirm, settings = () => null,
    aiIdentity = () => ({ instance: 'local', version: 0 }), verifyAI,
    apps = () => [], fetchImpl = globalThis.fetch, hasRelay = () => typeof globalThis.__TAURITAVERN__?.invoke?.safeInvoke === 'function' }) {
    const key = scope.key, app = manifest.id, account = scope.accountKey;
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
            item.address === p.base && item.mode === p.mode) {
            if (item.seal && item.seal !== localEntry(key,instance,p)?.data)
                throw failure('EXPIRED_KEY','本机加密记录已变更，请重新解锁或清除。');
            return item;
        }
    }
    function forRequest(p) {
        const secret = credential(p);
        if (!secret) {
            let locked;
            try { locked = localEntry(key,aiIdentity().instance,p); }
            catch { /* page-only use remains possible when storage is inaccessible */ }
            ensure(!locked,'EXPIRED_KEY','请先在 AI 设置解锁或清除此连接的本机密钥。');
        }
        return secret;
    }
    const saved = id => {
        const p = config().profiles.find(item => item.id === id);
        ensure(p && independent(p), 'AI_CONFIG', '请先保存独立接口配置。');
        return p;
    };
    const current = probe => {
        const selected = probe ? {
            p: { ...saved(probe.id), structured: ['schema','object'].includes(probe.kind),
                stream: probe.kind === 'stream', params: probe.kind === 'params' ? saved(probe.id).params : {} },
            preset: { name: '兼容性测试 · '+probe.label, blocks: [{ type: 'request', role: 'user', enabled: true }] },
        } : plan(config(), app);
        return { ...selected, target: route(context(), selected.p, hasRelay) };
    };
    function canGenerate() {
        active();
        try {
            const { p } = current();
            return !independent(p) || !!forRequest(p) || p.mode !== 'relay';
        }
        catch { return false; }
    }
    function routeSnapshot(withPreview = false) {
        const chosen = current(), { p, target, preset } = chosen;
        ensure(p.mode !== 'quiet', 'UNAVAILABLE', '静默预设可能另带历史和世界书。自动分析请改用明确的模型连接。');
        ensure(independent(p) || target.known, 'UNAVAILABLE',
            '无法核实自动分析的模型、目的地或代理，请手动逐次确认，或改用明确的独立连接。');
        const secret = independent(p) && forRequest(p);
        if (p.mode === 'relay') ensure(secret, 'EXPIRED_KEY', '请先提供本页后台凭据。');
        const stamp = sha256HexSync(JSON.stringify([chosen, secret?.instance ?? '', identity()]));
        return { stamp, ...(withPreview ? { preset:automaticPreset(chosen,true) } : {}),
            label: target.label + ' · ' + preset.name + ' · 最多 ' + p.maxTokens + ' 输出' +
            (secret ? ' · 使用本页密钥' : '') };
    }
    // Same-pass updates travel with the ordinary chat, never with the AI
    // profile assigned to an independent analysis. Bind the actual recipient.
    function inlineRoute() {
        const ctx = context(), s = ctx.chatCompletionSettings;
        let model;
        try { model = ctx.mainApi === 'openai' && s ? ctx.getChatCompletionModel?.(s) : undefined; } catch { /* use binding */ }
        const binding = hostBinding(ctx, model);
        ensure(binding.known, 'UNAVAILABLE', '无法核实当前正文连接，暂不能授权同次生成。可在剧情联动手动分析本楼。');
        return {
            stamp: sha256HexSync(JSON.stringify(['chat-reply/1', binding.binding])),
            label: ctx.aminPreview ? '本机示例正文（不联网）' :
                ['当前正文连接', ctx.mainApi, ctx.mainApi === 'openai' && s?.chat_completion_source,
                    model, binding.hint].filter(Boolean).join(' · '),
        };
    }
    async function run(prompt, { signal: caller, assertActive: verifySource, verify, materials, schema, inputOnly = false } = {}, probe, automatic, limit) {
        const control = new AbortController(), stopped = control.signal;
        const detach = [connect(signal, control), connect(caller, control)];
        let timer, deadline, timedOut = false, task;
        const expire = () => { timedOut = true; control.abort(); };
        const check = () => {
            if (!stopped.aborted && deadline && Date.now() >= deadline) expire();
            checkLive(stopped); active(); verifySource?.();
        };
        try {
            check();
            ensure(typeof prompt === 'string' && prompt.trim(), 'PROMPT_SIZE', '提示内容为空，请填写本次要求。');
            const initial = current(probe), { p, preset, target } = initial;
            const windowSize = requestWindow(context(), p);
            ensure(!inputOnly || p.mode !== 'quiet', 'UNAVAILABLE',
                '静默生成可能附带聊天和世界书。仅提交输入内容时，请在 AI 设置中改用其他连接。');
            const stamp = JSON.stringify(initial);
            const install = identity();
            const secret = independent(p) ? forRequest(p) : undefined;
            detach.push(track(key, independent(p) ? p.id : null, control));
            if (p.mode === 'relay') ensure(secret, 'EXPIRED_KEY', 'TT 后台需要本页独立密钥，请到 AI 设置填写。');
            const { messages, missing } = inputOnly
                ? { messages: [{ role: 'user', content: prompt }], missing: [] }
                : assemble(preset, prompt, materials);
            const body = independent(p) ? requestBody(p, messages, schema) : null;
            const text = mergedPrompt(messages);
            if (automatic && limit !== null) {
                const total = promptChars(p,messages);
                ensure(total <= limit, 'BUDGET', '自动分析提示含预设共 ' + total + ' / ' + limit +
                    ' 字符，超出 ' + (total-limit) + ' 字符。已跳过，未向模型发送。');
            }
            const preview = body ? JSON.stringify(body, null, 2) : p.mode === 'profile' ? JSON.stringify(messages, null, 2) : text;
            const guard = () => {
                check();
                if (automatic) ensure(automatic === routeSnapshot().stamp, 'MODEL_CHANGED', '自动分析的连接或预设已变化，请重新授权。');
                let now;
                try { now = current(probe); } catch { /* unavailable configuration is also a change */ }
                ensure(now && identity() === install && JSON.stringify(now) === stamp &&
                    requestWindow(context(), p) === windowSize && (!independent(p) || forRequest(p) === secret),
                    'MODEL_CHANGED', '连接、上下文、密钥或预设已变化，请重新确认。');
            };
            const verifyLive = async () => {
                guard();
                if (verify) { await untilAborted(verify(), stopped); guard(); }
                if (verifyAI) { await untilAborted(verifyAI(stopped), stopped); guard(); }
            };
            const details = independent(p) ? (secret ? '随请求携带本页密钥。' : '本次不携带密钥。') :
                p.mode === 'profile' ? (inputOnly ? '不附加酒馆连接的预设与指令。' : '采用连接的采样参数，不切换主聊天。') :
                p.mode === 'quiet' ? '酒馆会按静默预设另行组装上下文，可能附带聊天和世界书。' :
                target.omitReasoning ? '本次使用 Responses，省略推理强度。酒馆聊天设置保持不变。' : '宿主可能另附自身设置。';
            const ok = automatic ? automatic === routeSnapshot().stamp : await untilAborted(confirm({
                title: independent(p) ? '交给独立模型' : '交给酒馆模型',
                description: [manifest.name || app || '写作', '本次使用' + target.label + '，可能产生费用。', details,
                    !independent(p) ? '以下预览为 AminOS 提交的内容，宿主后续另加的内容不可见。' : '',
                    p.mode === 'relay' ? '首次连接时 TT 可能另弹地址授权框。请核对地址，确认是你配置的服务后再决定是否信任。' : '',
                    (inputOnly ? '仅提交以下内容，跳过应用提示预设' : '预设「' + preset.name + '」') +
                        (windowSize ? ' · 本次上下文 ' + windowSize + ' token' : '') +
                        ' · 输出上限 ' + p.maxTokens + ' · ' + p.timeout + ' 秒',
                    missing.length ? '未提供，已略过 ' + missing.join('、') : ''].filter(Boolean).join('\n'),
                preview, accept: probe ? '测试一次' : '生成候选', signal: stopped,
            }), stopped);
            check();
            ensure(ok === true, 'DECLINED', '已取消生成。');
            guard();
            const list = histories.get(key) ?? [];
            histories.set(key, list);
            task = { id: uniqueId(), app: manifest.name || app, name: p.name, state: '排队中', controller: control,
                started: Date.now(), channel: modes[p.mode], model: p.model || target.selected?.model || target.model || '' };
            list.unshift(task);
            deadline = Date.now()+p.timeout*1000;
            timer = setTimeout(expire, p.timeout * 1000);
            const queue = p.mode === 'quiet' ? 'quiet' : p.parallel ? null : JSON.stringify([key, aiIdentity().instance, p.id]);
            const result = await untilAborted(schedule(queue, async () => {
                await verifyLive();
                guard();
                if (windowSize) {
                    if (await checkWindow(context(), text, windowSize, p.maxTokens, stopped)) await verifyLive();
                    guard();
                }
                task.state = '生成中';
                const ctx = context();
                if (body) return untilAborted(independentRequest(fetchImpl, p, body, secret?.value, stopped, probe?.kind === 'stream'), stopped);
                if (p.mode === 'quiet') ensure(!scope.generating, 'UNAVAILABLE', '酒馆正在生成正文，请完成后再发起静默生成。');
                return hostRequest(ctx, p, messages, stopped, text, inputOnly);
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
            if (probe && !body?.response_format) ensure(result.trim() === 'ok','FORMAT','测试未收到约定的 ok，无法确认兼容性。');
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
                task.ended = Date.now();
                delete task.controller;
                const list = histories.get(key);
                if (list) histories.set(key, list.filter((item,i) => i < 30 || item.controller));
            }
        }
    }

    async function hostRequest(ctx, p, messages, stopped, text, inputOnly) {
        try {
            if (p.mode === 'profile') {
                const value = await ctx.ConnectionManagerRequestService.sendRequest(p.connection, messages, p.maxTokens,
                    { stream: false, signal: stopped, extractData: true, includePreset: !inputOnly, includeInstruct: !inputOnly });
                return value?.content;
            }
            if (p.mode === 'quiet') return await ctx.generateQuietPrompt({ quietPrompt: text, responseLength: p.maxTokens });
            return await generateCurrent(ctx, text, p.maxTokens, stopped);
        } catch (error) {
            if (p.mode === 'current' && typeof error?.message === 'string' &&
                /unknown name\s+["']reasoning["']|unsupported parameter:?\s*["']reasoning["']/iu.test(error.message)) {
                throw failure('RESPONSES_REASONING', '接口拒绝了 reasoning 参数。请核对当前连接的附加请求参数或中转配置。未自动重试，原资料未改动。');
            }
            throw failure('GENERATION', '酒馆生成失败。');
        }
    }

    const probeKinds = { plain:'普通文本',params:'当前采样参数',object:'JSON 对象',schema:'JSON Schema',stream:'流式收齐' };
    async function encryptedKey(id, pass, caller, unlock) {
        const p = saved(id), before = identity(), instance = aiIdentity().instance;
        const old = localEntry(key,instance,p), secret = credentials.get(key)?.get(id);
        const control = new AbortController();
        const untrack = track(key,id,control);
        const release = [connect(signal,control),connect(caller,control),untrack];
        const check = () => {
            checkLive(control.signal);
            ensure(instance && before === identity() && JSON.stringify(saved(id)) === JSON.stringify(p) &&
                credentials.get(key)?.get(id) === secret &&
                JSON.stringify(localEntry(key,instance,p)) === JSON.stringify(old),
                'MODEL_CHANGED','连接或加密记录已变化，请重新操作。');
        };
        try {
            check();
            if (!unlock) ensure(credential(p),'EXPIRED_KEY','请先应用本页密钥。');
            const result = unlock ? await unseal(key,instance,p,old,pass)
                : await seal(key,instance,p,secret.value,pass);
            check();
            await verifyAI?.(control.signal);
            check();
            if (unlock) {
                untrack();
                admin.setKey(id,result);
                credentials.get(key).get(id).seal = old.data;
            } else {
                replaceLocal(key,instance,p,result);
                secret.seal = result.data;
            }
        } finally { release.forEach(fn => fn()); }
    }
    function accountActive() {
        active();
        ensure(account && scope.accountKey === account,'EXPIRED','账号不可用或已切换，请重新打开。');
    }
    async function confirmLocal(caller,options) {
        const before = identity(), original = JSON.stringify(config());
        const check = () => {
            active(); checkLive(caller);
            ensure(identity() === before && JSON.stringify(config()) === original,'CONFLICT','连接配置已变化，请重新载入。');
        };
        check();
        const ok = await confirm({...options,signal:caller ?? signal});
        check();
        if (ok !== true) return null;
        await verifyAI?.(caller ?? signal);
        check();
        return check;
    }
    const describe = item => item && ({连接:item.profile,静态预设:item.preset,应用分配:item.apps});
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
        hasLocal(id) { return !!localEntry(key,aiIdentity().instance,saved(id)); },
        remember(id, pass, caller) { return encryptedKey(id,pass,caller,false); },
        unlock(id, pass, caller) { return encryptedKey(id,pass,caller,true); },
        erase(id) {
            const p = saved(id);
            revoke(key,id);
            replaceLocal(key,aiIdentity().instance,p,null);
        },
        eraseAll() {
            active();
            credentials.delete(key);
            for (const [control, id] of pending.get(key) ?? []) if (id != null) control.abort(changed());
            clearLocalKeys(key);
        },
        relayInfo(id) {
            const p = saved(id);
            ensure(p.mode === 'relay','AI_CONFIG','请先保存 TT 后台连接。');
            return {available:!!hasRelay(),hasKey:!!credential(p),base:p.base,model:p.model,timeout:p.timeout};
        },
        template() { active(); return readTemplate(scope.accountKey); },
        library() { accountActive(); return libraryOf(account); },
        async editLibrary(command,caller) {
            accountActive();
            const {token,op,id} = command;
            ensure(typeof token === 'string','CONFLICT','请刷新本机连接库。');
            const before = libraryOf(account,token);
            const next = editLibrary(before,command,config());
            const previous = op==='new' ? undefined : before.items.find(item=>item.id===id);
            const entry = op==='new' ? next.items.at(-1) : next.items.find(item=>item.id===id);
            const verb = {new:'保存',update:'覆盖',rename:'重命名',remove:'删除'}[op];
            const check = await confirmLocal(caller,{
                title:verb+'本机连接配置？',accept:verb,dangerous:op==='remove'||op==='update',
                description:'同账号下本机明文保存。请检查下方内容，确保不含密钥或私人聊天资料。其他聊天的已有副本不会跟随修改。',
                preview:JSON.stringify({原配置:describe(previous),变更后:describe(entry)},null,2),
            });
            if (!check) return null;
            await saveLibrary(account,before,next,()=>{accountActive();check();});
            return {id:entry?.id,library:next};
        },
        async applyLibrary(command,value,caller) {
            accountActive();
            const {token,id,asDefault=false,preset=false,apps:includeApps=false} = command;
            ensure(typeof token === 'string','CONFLICT','请刷新本机连接库。');
            const before = libraryOf(account,token);
            const entry = before.items.find(row=>row.id===id);
            ensure(entry,'CONFLICT','配置已移除，请刷新。');
            const next = appendDraft(value,entry,{asDefault,preset,apps:includeApps});
            const applied = next.profiles.at(-1);
            const assignments = next.routes.filter(r=>r.id===applied.id).map(({app})=>{
                const old = value.routes.find(r=>r.app===app);
                return {应用:app,原分配:value.profiles.find(p=>p.id===old?.id)?.name ?? '跟随默认',新分配:applied.name};
            });
            const check = await confirmLocal(caller,{
                title:'复制到本聊天草稿？',accept:'新增到草稿',
                description:'新增独立连接与消息预设。不会复制凭据或授权，也不会立即调用模型。保存本聊天设置后生效。',
                preview:JSON.stringify({连接:{...entry.profile,name:applied.name},
                    新默认:asDefault ? applied.name : '保持原样',预设:next.presets.at(-1).blocks,应用分配:assignments},null,2),
            });
            if (!check) return null;
            accountActive();
            ensure(JSON.stringify(libraryOf(account,token)) === JSON.stringify(before),'CONFLICT','连接库已变更，请刷新。');
            return next;
        },
        async copyHost(value,caller) {
            const p = fromHost(context());
            const next = appendDraft(value,{profile:p});
            const check = await confirmLocal(caller,{
                title:'复制酒馆当前地址与模型？',accept:'新增到草稿',
                description:'按独立直连新建，不读取酒馆密钥、聊天内容或预设，不更换默认连接。请核对下方地址。',
                preview:JSON.stringify({地址:p.base,模型:p.model},null,2),
            });
            if (!check) return null;
            ensure(JSON.stringify(p) === JSON.stringify(fromHost(context())),'MODEL_CHANGED','酒馆模型或地址已变化。');
            return next;
        },
        async publish(caller) {
            accountActive();
            const p = plan(config(),'').p, previous = readTemplate(account);
            const check = await confirmLocal(caller,{title:'保存本机默认连接模板？',
                description:'覆盖此账号的本机模板。明文保存连接和参数，不含专用密钥、消息预设或应用分配。其他聊天需手动复制。',
                preview:JSON.stringify(portable(p,p.name),null,2),accept:'保存模板'});
            if (!check) return false;
            accountActive();
            ensure(JSON.stringify(previous) === JSON.stringify(readTemplate(account)),
                'CONFLICT','本机默认模板已在其他窗口修改，请重新核对。');
            publishTemplate(account,p);
            return true;
        },
        copyTemplate(previous,value) { active(); return copyTemplate(scope.accountKey,previous,value); },
        clearTemplate() { active(); publishTemplate(scope.accountKey,null); },
        probeKinds:{...probeKinds},
        async probe(id, caller, kind='schema') {
            ensure(Object.hasOwn(probeKinds,kind),'AI_CONFIG','请选择兼容性测试项目。');
            const json = ['object','schema'].includes(kind);
            await run(json ? '只返回一个 JSON 对象，唯一字段 answer 的值为字符串 ok。' : '只回复两个小写英文字母 ok。', {
                signal: caller, schema: kind === 'schema' ? { name: 'format_check', schema: { type: 'object', additionalProperties: false,
                    properties: { answer: { type: 'string', enum: ['ok'] } }, required: ['answer'] } } : undefined,
            }, {id,kind,label:probeKinds[kind]});
        },
        tasks() { active(); return (histories.get(key) ?? []).map(({ controller, ...item }) => ({ ...item, running: !!controller })); },
        clearCompleted() { active(); histories.set(key,(histories.get(key)??[]).filter(task=>task.controller)); },
        cancel(id) { active(); histories.get(key)?.find(item => item.id === id)?.controller?.abort(); },
        async models(id, caller, draft) {
            active();
            const p = draft ? {mode:'direct',base:baseURL(draft.base),timeout:30} : saved(id);
            if (draft) ensure(!draft.once || typeof draft.once==='string' && /^[\x21-\x7e]{1,4096}$/u.test(draft.once),
                'AI_CONFIG','单次密钥含无效字符。');
            const secret = draft ? (draft.once ? {value:draft.once} : null) : forRequest(p), install = identity();
            ensure(p.mode === 'direct', 'UNAVAILABLE', '仅支持从已保存的直连接口获取模型列表。');
            const control = new AbortController(), stopped = control.signal;
            const detach = [connect(signal, control), connect(caller, control), track(key, id, control)];
            let timer;
            try {
                const guard = () => {
                    active(); checkLive(stopped);
                    ensure(identity() === install && (draft || JSON.stringify(saved(id)) === JSON.stringify(p) && forRequest(p) === secret),
                        'MODEL_CHANGED', '连接或密钥已变化。');
                };
                guard();
                const ok = await untilAborted(confirm({ title: '读取可用模型', description: secret ?
                    (draft ? '只使用本次填写的密钥，读取后不保存。' : '将携带该接口的本页密钥。') : '不携带密钥。',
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
        ...(manifest.permissions?.includes('analysis') ? {
            analysisPreset() {
                const {preset} = plan(config(),app);
                return {name:preset.name,blocks:preset.blocks.filter(b => b.type !== 'text' || b.text.trim())
                    .map(({type,enabled,role}) => ({type,enabled,role}))};
            },
            background: Object.freeze({
                route: routeSnapshot, inlineRoute,
                fixedChars() { return automaticPreset(plan(config(),app)).fixed; },
                generate(prompt, options, stamp, limit = 24000) {
                    ensure(stamp && stamp === routeSnapshot().stamp, 'MODEL_CHANGED', '自动分析所用连接已经变化，请重新授权。');
                    ensure(limit === null || (Number.isSafeInteger(limit) && limit >= 1000 && limit <= 1000000),
                        'BUDGET','自动分析上限无效，请重新授权。');
                    return run(prompt, options, undefined, stamp, limit);
                },
            }),
        } : {}),
    };
}
