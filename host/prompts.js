import { untilAborted } from '../core/guard.js';

const present = x => typeof x === 'string' && !!x.trim();
const approvedTypes = new Set(['normal', 'swipe', 'regenerate', 'continue']);
const textApis = new Set(['textgenerationwebui', 'kobold', 'koboldhorde']);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const once = (text, part) => text.includes(part) && text.indexOf(part) === text.lastIndexOf(part);
const group = ctx => ctx.groupId != null && ctx.groupId !== '';
const worldId = e => JSON.stringify(['world', e.world, 'id', String(e.uid)]);
const compact = text => text.replace(/\s+/gu, '');

// The chat completion request strips section identifiers. Accept attribution
// only when the host's ordered collections reconstruct this *entire* prompt.
function sections(prompt, manager) {
    const collections = manager?.messages?.collection;
    if (!Array.isArray(collections) || !Array.isArray(prompt)) return [];
    const labels = [], source = [];
    for (const section of collections) {
        if (!section) continue;
        for (const row of section.collection ?? [section]) {
            if (!row.content && !row.tool_calls) continue;
            source.push(row);
            labels.push(row.identifier === section.identifier && !row.name && !row.tool_calls &&
                !row.signature && !row.reasoning ? row.identifier : null);
        }
    }
    if (source.length !== prompt.length || source.some((row, i) => row.role !== prompt[i].role ||
        !same(row.content, prompt[i].content) || (row.name || '') !== (prompt[i].name || '') ||
        !same(row.tool_calls, prompt[i].tool_calls))) return [];
    return labels;
}

function cardFields(ctx, item) {
    if (group(ctx)) return [];
    const card = ctx.characters?.[ctx.characterId];
    if (!present(card?.avatar) || item.sourceId !== JSON.stringify(['character', card.avatar])) return [];
    const fields = [['description', '描述', 'charDescription'], ['personality', '性格', 'charPersonality'],
        ['scenario', '情境', 'scenario']].map(([key, title, section]) => ({
        title, section, value: card.data?.[key] ?? card[key],
    })).filter(f => present(f.value));
    const expected = fields.map(f => f.title + '\n' + f.value).join('\n\n');
    if (item.original === expected) return fields;
    if (fields[0]?.section === 'charDescription' && fields[0].value === item.original) return [fields[0]];
    return [];
}

// Never mutate a host message or a saved character/world source. Work from
// original offsets, never search inside text produced by another substitution.
export function composePrompt({ prompt, ctx, manager, activated, reminders = [], replacements = [] }) {
    const chat = Array.isArray(prompt);
    if (!Array.isArray(reminders) || !Array.isArray(replacements) ||
        !chat && !present(prompt) || chat && (!prompt.length || prompt.some(m => !present(m?.role)))) throw Error();
    const all = [...reminders, ...replacements];
    if (all.length > 500 || all.some(m => !present(m?.id) || !present(m.title) || !present(m.text)) ||
        all.reduce((n, r) => n + r.text.length + r.title.length, 0) > 100000) throw Error();
    const plain = chat && prompt.every(m => typeof m.content === 'string' && !m.tool_calls);
    const texts = chat ? prompt.map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')) : [prompt];
    const labels = plain ? sections(prompt, manager) : [];
    const history = ctx.chat.flatMap(m => [m?.mes, ...(Array.isArray(m?.swipes) ? m.swipes : [])]).filter(present);
    const protectedText = history.map(compact);
    const additions = [], edits = new Map(), worlds = new Map(), ids = new Set(), sent = new Set();
    const compactTexts = texts.map(compact);
    let skipped = 0, replaced = 0, fallback = 0;
    const presentInPrompt = value => {
        const part = compact(value);
        return compactTexts.some(t => t.includes(part));
    };
    const mayUse = item => !ids.has(item.id) && !sent.has(compact(item.text)) && !presentInPrompt(item.text);
    const mark = item => { ids.add(item.id); sent.add(compact(item.text)); };
    function append(item) {
        additions.push('【' + item.title + '】\n' + item.text);
        mark(item);
    }
    function locate(section, value, whole) {
        const part = compact(value);
        if (!part || !labels.length || protectedText.some(t => t.includes(part))) return -1;
        const matches = compactTexts.flatMap((t, i) => t.includes(part) ? [i] : []);
        if (matches.length !== 1) return -1;
        const index = matches[0], msg = prompt[index];
        if (edits.has(index) || labels[index] !== section || msg.role !== 'system' ||
            Object.keys(msg).some(k => !['role', 'content'].includes(k)) ||
            !once(compact(msg.content), part) || !once(msg.content, value) ||
            (whole && msg.content.trim() !== value.trim())) return -1;
        return index;
    }
    for (const item of replacements) {
        if (!present(item.original) || !present(item.sourceId) || !mayUse(item) ||
            replacements.filter(r => r.sourceId === item.sourceId || r.original === item.original).length !== 1) {
            skipped++; continue;
        }
        if (item.kind === 'character') {
            const fields = cardFields(ctx, item);
            const positions = fields.map(f => locate(f.section, f.value, true));
            if (!positions.length || positions.includes(-1) || new Set(positions).size !== positions.length) {
                skipped++; continue;
            }
            positions.forEach((index, i) => edits.set(index, i === 0 ? item.text : null));
        } else if (item.kind === 'world') {
            if (!Array.isArray(activated)) { skipped++; continue; }
            const matches = activated.filter(e => worldId(e) === item.sourceId);
            const sameText = activated.filter(e => present(e.content) && compact(e.content) === compact(item.original));
            if (!matches.length && !sameText.length && item.fallback === true && !presentInPrompt(item.original) &&
                !protectedText.some(t => t.includes(compact(item.original))) &&
                (plain || !chat) && validWorldId(item.sourceId)) {
                append(item);
                fallback++;
                continue;
            }
            const entry = matches[0];
            if (matches.length !== 1 || sameText.length !== 1 || entry.content !== item.original ||
                ![0, 1].includes(entry.position) || !validWorldId(item.sourceId)) { skipped++; continue; }
            const index = locate(entry.position === 0 ? 'worldInfoBefore' : 'worldInfoAfter', item.original, false);
            if (index < 0) { skipped++; continue; }
            const start = texts[index].indexOf(item.original), end = start + item.original.length;
            const changes = worlds.get(index) ?? [];
            if (changes.some(c => c.start < end && c.end > start)) { skipped++; continue; }
            changes.push({ start, end, text: item.text });
            worlds.set(index, changes);
        } else { skipped++; continue; }
        mark(item);
        replaced++;
    }
    for (const [index, changes] of worlds) {
        let text = texts[index];
        for (const c of changes.sort((a, b) => b.start - a.start)) {
            text = text.slice(0, c.start) + c.text + text.slice(c.end);
        }
        edits.set(index, text);
    }
    for (const item of reminders) {
        if (mayUse(item)) append(item);
        else skipped++;
    }
    const prefix = additions.join('\n\n');
    let result = prompt;
    if (chat && (edits.size || prefix)) {
        result = prompt.flatMap((m, i) => !edits.has(i) ? [m] :
            edits.get(i) === null ? [] : [{ ...m, content: edits.get(i) }]);
        if (prefix) {
            const first = result.findIndex(m => m.role !== 'system');
            result.splice(first === -1 ? result.length : first, 0, { role: 'system', content: prefix });
        }
    } else if (prefix) result = prefix + '\n\n' + prompt;
    return { prompt: result, appended: additions.length, replaced, fallback, skipped };
}

function validWorldId(value) {
    try {
        const id = JSON.parse(value);
        return Array.isArray(id) && id.length === 4 && id[0] === 'world' && id[2] === 'id' && present(id[1]) && present(id[3]);
    } catch { return false; }
}

async function nativeManager(ctx) {
    if (ctx.aminPreview || typeof window === 'undefined') return null;
    try { return (await import('/scripts/openai.js')).promptManager; } catch { return null; }
}

function limits(ctx, data) {
    const positive = n => Number.isSafeInteger(Number(n)) && Number(n) > 0;
    const settings = ctx.mainApi === 'openai' ? ctx.chatCompletionSettings : null;
    const maximum = settings ? [settings.openai_max_context] : [ctx.maxContext, data.max_context_length];
    const response = settings ? [settings.openai_max_tokens] :
        [data.max_new_tokens, data.max_length, data.max_tokens, ctx.amountGen];
    const context = Math.min(...maximum.filter(positive).map(Number));
    const reply = Math.max(...response.filter(positive).map(Number));
    return Number.isFinite(context) && Number.isFinite(reply) ? context - reply : null;
}

// At AFTER_DATA the host already trimmed its history. Check the whole final
// candidate, never trim the user's prompt or split an authorized group.
export async function checkBudget(ctx, data, candidate, signal, waitMs = 450) {
    const available = limits(ctx, data);
    const skip = reason => ({ allowed: false, available, reason: reason + '，本次整组资料未加入，保留酒馆原提示。' });
    if (available == null) return skip('无法核实上下文上限或回复预留量');
    const chat = Array.isArray(candidate);
    if (chat && candidate.some(m => typeof m.content !== 'string' || m.tool_calls || m.reasoning)) {
        return skip('消息含多媒体、工具或推理内容，无法可靠估算剩余空间');
    }
    const text = chat ? candidate.map(m => [m.role, m.name, m.content].filter(Boolean).join('\n')).join('\n\n') : candidate;
    const overhead = chat ? candidate.length * 12 + 32 : 16;
    let count;
    if (typeof ctx.getTokenCountAsync === 'function' && text.length <= 500000) {
        let timer;
        try {
            const timeout = new Promise(resolve => { timer = setTimeout(resolve, waitMs); });
            count = await untilAborted(Promise.race([timeout, Promise.resolve().then(() => ctx.getTokenCountAsync(text))]), signal);
        } catch { signal.throwIfAborted(); }
        finally { clearTimeout(timer); }
    }
    const approximate = !Number.isSafeInteger(count) || count <= 0;
    if (approximate) count = new TextEncoder().encode(text).byteLength;
    if (count + overhead > available) return skip((approximate ? '按字节保守估算，' : '按宿主计数及消息开销估算，') +
        '加入后可能超出上下文，请减少资料或提高上限');
    return { allowed: true, available, approximate };
}

// Generate() emits AFTER_DATA once for its request. generateRaw shares the
// earlier prompt-ready hooks and must never consume this generation's data.
export function watchPrompts({ getContext, current, provide, report, getManager = nativeManager, timeoutMs = 2500 }) {
    const ctx = getContext(), bus = ctx?.eventSource, events = ctx?.eventTypes ?? ctx?.event_types;
    const required = ['GENERATION_STARTED', 'GENERATION_AFTER_COMMANDS', 'GENERATE_AFTER_DATA',
        'CHAT_CHANGED', 'GENERATION_STOPPED', 'GENERATION_ENDED'];
    const supported = !!(bus?.on && (bus.removeListener || bus.off) && required.every(k => events?.[k]));
    const subscriptions = [];
    let ticket, disposed = false, awaitingData = false, ambiguous = false;
    function stop() {
        const old = ticket;
        ticket = undefined;
        old?.control.abort();
        old?.detach?.();
    }
    function on(event, fn) {
        if (!supported || !events[event]) return;
        bus.on(events[event], fn);
        subscriptions.push(() => (bus.removeListener ?? bus.off).call(bus, events[event], fn));
    }
    function start(type, opts, dryRun) {
        if (dryRun === false) {
            if (awaitingData) ambiguous = true;
            awaitingData = true;
        }
        stop();
        if (disposed || ambiguous || dryRun !== false || !approvedTypes.has(type) || opts?.quiet_prompt ||
            opts?.quietToLoud || opts?.quietImage || opts?.signal?.aborted) return;
        try {
            const scope = current(), live = getContext();
            if (!scope?.key || !Array.isArray(live.chat)) return;
            scope.assertActive();
            const task = ticket = { key: scope.key, type, chat: live.chat, last: live.chat.at(-1), api: live.mainApi,
                control: new AbortController(), activated: events.WORLD_INFO_ACTIVATED ? [] : null };
            if (opts?.signal) {
                const abort = () => { if (ticket === task) stop(); };
                opts.signal.addEventListener('abort', abort, { once: true });
                task.detach = () => opts.signal.removeEventListener('abort', abort);
            }
        } catch { stop(); }
    }
    on('GENERATION_STARTED', start);
    on('GENERATION_AFTER_COMMANDS', (type, opts, dryRun) => {
        if (!ticket) return;
        if (ticket.ready || type !== ticket.type || dryRun !== false || opts?.signal?.aborted ||
            opts?.quiet_prompt || opts?.quietToLoud || opts?.quietImage) return stop();
        ticket.ready = true;
    });
    on('WORLD_INFO_ACTIVATED', rows => {
        if (!ticket?.ready || ticket.used) return;
        if (!Array.isArray(rows) || ticket.sawWorld || !rows.every(r => present(r?.world) && r.uid != null)) {
            ticket.activated = null;
        } else ticket.activated = rows.map(({ world, uid, content, position }) => ({ world, uid, content, position }));
        ticket.sawWorld = true;
    });
    on('GENERATE_AFTER_DATA', async (data, dryRun) => {
        const task = ticket;
        if (dryRun === false) awaitingData = false;
        if (!task?.ready || task.used || disposed || dryRun !== false) return;
        task.used = true;
        const { type, api, control: { signal } } = task;
        let scope, timeout;
        try {
            scope = current();
            const live = getContext(), original = data?.prompt;
            if (scope?.key !== task.key || live.chat !== task.chat || live.mainApi !== api ||
                (data.type != null && data.type !== type) ||
                !(api === 'openai' ? Array.isArray(original) : textApis.has(api) && present(original))) return;
            scope.assertActive();
            const excludeLast = type === 'swipe';
            if (excludeLast && (!task.last || task.last !== live.chat.at(-1) || task.last.is_user || task.last.is_system)) return;
            const stamp = JSON.stringify(original);
            // A blocked storage open or interrupted host import must not stall
            // the underlying generation indefinitely, even before counting.
            timeout = setTimeout(() => {
                if (ticket !== task) return;
                stop();
                if (current() === scope) report?.({ error: true, text: '等待资料或核对超时，本次保留酒馆原提示。' });
            }, timeoutMs);
            const material = await untilAborted(provide({ scope, type, signal, excludeLast }), signal);
            if (!material || !material.reminders?.length && !material.replacements?.length) return;
            const manager = material.replacements?.length && api === 'openai'
                ? await untilAborted(getManager(live), signal) : null;
            scope.assertActive();
            const now = getContext();
            if (task !== ticket || current() !== scope || signal.aborted || now.chat !== task.chat ||
                now.mainApi !== api || data.prompt !== original || stamp !== JSON.stringify(original)) return;
            const result = composePrompt({ prompt: original, ctx: now, manager, activated: task.activated,
                reminders: material.reminders, replacements: material.replacements });
            let budget;
            if (result.prompt !== original) {
                budget = await checkBudget(now, data, result.prompt, signal);
                if (material.assertActive) await untilAborted(material.assertActive(), signal);
                scope.assertActive();
                const latest = getContext();
                if (task !== ticket || current() !== scope || signal.aborted || latest.chat !== task.chat ||
                    latest.mainApi !== api || data.prompt !== original || stamp !== JSON.stringify(original)) return;
                if (!budget.allowed || limits(latest, data) !== budget.available) {
                    report?.({ error: true, text: budget.reason || '上下文设置已变化，本次整组资料未加入。' });
                    return;
                }
                data.prompt = result.prompt;
            }
            report?.({ text: '本次提示附加 ' + result.appended + ' 项，替换 ' + result.replaced + ' 项。' +
                (budget?.approximate ? '上下文按字节保守估算。' : '') +
                (result.skipped ? '另有 ' + result.skipped + ' 项重复或来源无法核实，已跳过。' : '') });
        } catch {
            if (!signal.aborted && scope && current() === scope) report?.({ error: true, text: '本次资料未能核对，未继续处理提示。' });
        } finally { clearTimeout(timeout); if (ticket === task) stop(); }
    });
    // A late unlabelled event from A cannot safely be assigned to a new
    // generation in B. Keep the overlap guard across chat transitions.
    on('CHAT_CHANGED', stop);
    for (const event of ['GENERATION_STOPPED', 'GENERATION_ENDED']) on(event, () => {
        awaitingData = ambiguous = false;
        stop();
    });
    return { supported, dispose() {
        disposed = true;
        stop();
        for (const release of subscriptions.splice(0)) release();
    } };
}
