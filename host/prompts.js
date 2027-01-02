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

function cardParts(card) {
    return [['description', '描述', 'charDescription'], ['personality', '性格', 'charPersonality'],
        ['scenario', '情境', 'scenario']].map(([key, title, section]) => ({
        title, section, value: card.data?.[key] ?? card[key],
    })).filter(f => present(f.value));
}

// A character index can change during a group turn. Never use the speaker
// name or the last message to guess the intended recipient.
function target(ctx) {
    return JSON.stringify([ctx.groupId, ctx.characterId, ctx.characters?.[ctx.characterId]?.avatar]);
}

function cardFields(ctx, item) {
    const card = ctx.characters?.[ctx.characterId];
    if (!present(card?.avatar)) return { reason: '无法确认本次回复的角色' };
    if (item.sourceId !== JSON.stringify(['character', card.avatar]))
        return { reason: group(ctx) ? '本次回复由其他群成员生成' : '当前角色与副本来源不一致' };
    const fields = cardParts(card);
    if (group(ctx)) {
        const groups = ctx.groups?.filter?.(g => g && String(g.id) === String(ctx.groupId));
        const current = groups?.length === 1 ? groups[0] : null;
        const members = current?.members;
        if (!Array.isArray(members) || members.filter(id => id === card.avatar).length !== 1 ||
            current.disabled_members?.includes?.(card.avatar) || !Array.isArray(ctx.characters) ||
            ctx.characters.filter(c => c?.avatar === card.avatar).length !== 1)
            return { reason: '无法核实当前群成员或成员已停用' };
        if (ctx.characters.some(c => c?.avatar !== card.avatar && members.includes(c?.avatar) &&
            c && same(cardParts(c), fields))) return { reason: '多个群成员使用相同设定，无法唯一定位' };
    }
    const expected = fields.map(f => f.title + '\n' + f.value).join('\n\n');
    if (item.original === expected) return { fields };
    if (fields[0]?.section === 'charDescription' && fields[0].value === item.original) return { fields:[fields[0]] };
    return { reason: '角色来源已变化，请核对并刷新匹配原文' };
}

// Never mutate a host message or a saved character/world source. Work from
// original offsets, never search inside text produced by another substitution.
export function composePrompt({ prompt, ctx, manager, activated, reminders = [], replacements = [] }) {
    const chat = Array.isArray(prompt);
    if (!Array.isArray(reminders) || !Array.isArray(replacements) ||
        !chat && !present(prompt) || chat && (!prompt.length || prompt.some(m => !present(m?.role)))) throw Error();
    const all = [...reminders, ...replacements];
    // Only the complete prompt, after substitutions and deduplication, determines
    // whether the authorized material fits the host's remaining token budget.
    if (all.length > 500 || all.some(m => !present(m?.id) || !present(m.title) || !present(m.text))) throw Error();
    const plain = chat && prompt.every(m => typeof m.content === 'string' && !m.tool_calls);
    const texts = chat ? prompt.map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')) : [prompt];
    const labels = plain ? sections(prompt, manager) : [];
    const history = ctx.chat.flatMap(m => [m?.mes, ...(Array.isArray(m?.swipes) ? m.swipes : [])]).filter(present);
    const protectedText = history.map(compact);
    const additions = [], edits = new Map(), worlds = new Map(), ids = new Set(), sent = new Set();
    const compactTexts = texts.map(compact);
    let skipped = 0, replaced = 0, fallback = 0;
    const details = [];
    function record({ id, title }, status, reason) {
        if (status === 'skipped') skipped++;
        details.push({ id, title, status, reason });
    }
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
        if (!part || !labels.length) return { reason: '宿主未提供可核对的独立系统段' };
        if (protectedText.some(t => t.includes(part))) return { reason: '原文与聊天历史或其他候选重合' };
        const matches = compactTexts.flatMap((t, i) => t.includes(part) ? [i] : []);
        if (!matches.length) return { reason: '本次提示未找到对应原文，可能被裁剪或重新排版' };
        if (matches.length !== 1) return { reason: '多处出现相同原文，无法唯一定位' };
        const index = matches[0], msg = prompt[index];
        if (edits.has(index) || labels[index] !== section || msg.role !== 'system' ||
            Object.keys(msg).some(k => !['role', 'content'].includes(k)) ||
            !once(compact(msg.content), part) || !once(msg.content, value) ||
            (whole && msg.content.trim() !== value.trim())) return { reason: '系统段归属、格式或匹配范围不明确' };
        return { index };
    }
    for (const item of replacements) {
        const skip = reason => record(item, 'skipped', reason);
        if (!present(item.original) || !present(item.sourceId)) { skip('缺少来源或匹配原文'); continue; }
        if (!mayUse(item)) { skip('本次提示已有相同内容或重复项目'); continue; }
        if (replacements.filter(r => r.sourceId === item.sourceId || r.original === item.original).length !== 1) {
            skip('多个副本使用同一来源或相同原文'); continue;
        }
        if (item.kind === 'character') {
            const {fields, reason} = cardFields(ctx, item);
            if (reason) { skip(reason); continue; }
            const matches = fields.map(f => locate(f.section, f.value, true));
            const positions = matches.map(m => m.index);
            if (!positions.length || matches.some(m => m.reason) || new Set(positions).size !== positions.length) {
                skip(matches.find(m => m.reason)?.reason || '角色各字段无法分别定位'); continue;
            }
            positions.forEach((index, i) => edits.set(index, i === 0 ? item.text : null));
        } else if (item.kind === 'world') {
            if (!Array.isArray(activated)) { skip('宿主未提供可靠的世界书触发记录'); continue; }
            if (!validWorldId(item.sourceId)) { skip('世界书来源缺少可核对的文件名或条目编号'); continue; }
            const matches = activated.filter(e => worldId(e) === item.sourceId);
            const sameText = activated.filter(e => present(e.content) && compact(e.content) === compact(item.original));
            if (!matches.length && !sameText.length && item.fallback === true && !presentInPrompt(item.original) &&
                !protectedText.some(t => t.includes(compact(item.original))) &&
                (plain || !chat) && validWorldId(item.sourceId)) {
                append(item);
                fallback++;
                record(item, 'fallback', '世界书未触发，按设置另附一次');
                continue;
            }
            const entry = matches[0];
            if (!matches.length) {
                skip(sameText.length ? '已触发同文的其他世界书条目' : item.fallback ?
                    '世界书未触发，存在同文或无法安全另附' : '世界书本轮未触发，未开启另附');
                continue;
            }
            if (matches.length !== 1 || sameText.length > 1) { skip('触发条目编号或原文重复'); continue; }
            if (entry.content !== item.original) { skip('世界书来源已变化，请核对并刷新匹配原文'); continue; }
            if (![0, 1].includes(entry.position)) { skip('世界书插入位置不可核实'); continue; }
            const { index, reason } = locate(entry.position === 0 ? 'worldInfoBefore' : 'worldInfoAfter', item.original, false);
            if (reason) { skip(reason); continue; }
            const start = texts[index].indexOf(item.original), end = start + item.original.length;
            const changes = worlds.get(index) ?? [];
            if (changes.some(c => c.start < end && c.end > start)) { skip('世界书替换范围重叠'); continue; }
            changes.push({ start, end, text: item.text });
            worlds.set(index, changes);
        } else { skip('无法识别的替换来源'); continue; }
        mark(item);
        replaced++;
        record(item, 'replaced', '已在本次提示替换原文');
    }
    for (const [index, changes] of worlds) {
        let text = texts[index];
        for (const c of changes.sort((a, b) => b.start - a.start)) {
            text = text.slice(0, c.start) + c.text + text.slice(c.end);
        }
        edits.set(index, text);
    }
    for (const item of reminders) {
        if (mayUse(item)) {
            append(item);
            record(item, 'appended', '已附加至本次提示');
        } else record(item, 'skipped', '本次提示已有相同内容或重复项目');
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
    return { prompt: result, appended: additions.length, replaced, fallback, skipped, details };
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
export async function checkBudget(ctx, data, candidate, signal, waitMs) {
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
            // The whole operation still shares the outer 2.5 s deadline.
            const timeout = new Promise(resolve => { timer = setTimeout(resolve, waitMs ?? (text.length >= 80000 ? 1200 : 450)); });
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

// Some hosts keep the old reply until the new one is ready. Others remove
// it before assembling the request. Test both positions against the original
// objects and their contents, including in-place changes of speaker or swipe.
function regenerationBoundary(ctx) {
    const { chat } = ctx, size = chat.length, old = chat.at(-1), parent = chat.at(-2);
    const speaker = target(ctx);
    function stamp(row) {
        if (!present(row?.mes) || row.is_system || row.tt_swipe_cold) return null;
        const selected = row.swipe_id ?? 0;
        if (!Number.isSafeInteger(selected) || selected < 0 ||
            row.swipes != null && !Array.isArray(row.swipes) ||
            selected >= (row.swipes?.length || 1) ||
            (row.swipes?.length && (row.swipes[selected] !== row.mes ||
                row.swipes.length > 1 && row.swipe_id == null))) return null;
        const info = row.swipe_info?.[selected];
        return JSON.stringify([row.is_user, row.name, row.original_avatar, row.force_avatar, row.mes,
            row.send_date, row.gen_started, selected, row.swipes?.length, row.extra?.aminCandidateV1,
            info?.send_date, info?.gen_started, info?.extra?.aminCandidateV1]);
    }
    const prior = stamp(old), before = stamp(parent);
    if (!prior || old.is_user || (size > 1 && (!before || parent === old))) return () => null;
    return live => {
        if (live.chat !== chat || target(live) !== speaker ||
            (size > 1 && (chat[size - 2] !== parent || stamp(parent) !== before))) return null;
        if (chat.length === size && chat.at(-1) === old && stamp(old) === prior) return true;
        if (size > 1 && chat.length === size - 1 && chat.at(-1) === parent) return false;
        return null;
    };
}

function composeGeneration(options, material, inline) {
    const covered = new Set(inline?.covered);
    const result = composePrompt({ ...options, replacements:material.replacements,
        reminders:material.reminders?.filter(item => !covered.has(item.id)) });
    if (!inline) return result;
    const { text } = inline;
    if (Array.isArray(result.prompt)) {
        const next = [...result.prompt];
        const at = next.findIndex(m => m.role !== 'system');
        next.splice(at < 0 ? next.length : at, 0, { role:'system', content:text });
        result.prompt = next;
    } else result.prompt = text + '\n\n' + result.prompt;
    result.appended++;
    result.details.push({ id:'inline', title:'同次更新', status:'appended', reason:'随正文返回，不另发模型请求' });
    return result;
}

const required = ['GENERATION_STARTED', 'GENERATION_AFTER_COMMANDS', 'GENERATE_AFTER_DATA',
    'CHAT_CHANGED', 'GENERATION_STOPPED', 'GENERATION_ENDED'];
export function supportsWorldScan(ctx) {
    const events = ctx?.eventTypes ?? ctx?.event_types, bus = ctx?.eventSource;
    return !!(bus?.on && (bus.removeListener || bus.off) && events?.WORLDINFO_ENTRIES_LOADED &&
        required.every(k => events[k]));
}

// Generate() emits AFTER_DATA once for its request. generateRaw shares the
// earlier prompt-ready hooks and must never consume this generation's data.
export function watchPrompts({ getContext, current, provide, provideWorld, report, getManager = nativeManager, timeoutMs = 2500 }) {
    const ctx = getContext(), bus = ctx?.eventSource, events = ctx?.eventTypes ?? ctx?.event_types;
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
                boundary: type === 'regenerate' ? regenerationBoundary(live) : null,
                member: group(live) && present(live.characters?.[live.characterId]?.avatar) ? target(live) : null,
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
    // The same event also fires on chat preload. Only act once between
    // AFTER_COMMANDS and activation for a non-quiet regular request.
    if (provideWorld) on('WORLDINFO_ENTRIES_LOADED', async data => {
        const task = ticket;
        if (!task?.ready || task.scanned || task.used || task.sawWorld || disposed) return;
        task.scanned = true;
        const timeout = new AbortController();
        const signal = AbortSignal.any([task.control.signal, timeout.signal]);
        const timer = setTimeout(() => timeout.abort(), timeoutMs);
        let scope;
        try {
            scope = current();
            const live = getContext(), speaker = target(live);
            const matches = () => {
                const now = getContext();
                return !signal.aborted && ticket === task && !task.used && !task.sawWorld &&
                    scope?.key === task.key && current() === scope && now.chat === task.chat && now.mainApi === task.api &&
                    speaker === target(now) && (!task.member || task.member === speaker) &&
                    (!task.boundary || task.boundary(now) !== null);
            };
            if (!matches()) return;
            scope.assertActive();
            const grant = await untilAborted(provideWorld({ scope, signal }), signal);
            if (!grant || !matches()) return;
            const { projectWorldScan } = await untilAborted(import('./world-scan.js'), signal);
            await untilAborted(grant.verify(), signal);
            if (!matches()) return;
            scope.assertActive();
            grant.check();
            const { skipped } = projectWorldScan(data, grant.rows);
            if (skipped) report?.({ text: '本次世界书扫描跳过 ' + skipped + ' 项，条目未加载、原件已变化或来源不唯一。' });
        } catch {
            if (ticket === task && scope && current() === scope && !task.control.signal.aborted)
                report?.({ error: true, text: '未能核对世界书生成快照，本次按酒馆原开关扫描。' });
        } finally { clearTimeout(timer); }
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
            const excludeLast = task.boundary ? task.boundary(live) : type === 'swipe';
            if (excludeLast === null) return;
            if (excludeLast && (!task.last || task.last !== live.chat.at(-1) || task.last.is_user || task.last.is_system)) return;
            const stamp = JSON.stringify(original), speaker = target(live);
            if (task.member && task.member !== speaker) {
                report?.({ error:true, text:'生成前群聊回复对象已变化，本次保留酒馆原提示。' });
                return;
            }
            // A blocked storage open or interrupted host import must not stall
            // the underlying generation indefinitely, even before counting.
            timeout = setTimeout(() => {
                if (ticket !== task) return;
                stop();
                if (current() === scope) report?.({ error: true, text: '等待资料或核对超时，本次保留酒馆原提示。' });
            }, timeoutMs);
            const material = await untilAborted(provide({ scope, type, signal, excludeLast }), signal);
            if (!material || !material.inline && !material.reminders?.length && !material.replacements?.length) return;
            const manager = material.replacements?.length && api === 'openai'
                ? await untilAborted(getManager(live), signal) : null;
            scope.assertActive();
            const now = getContext();
            if (task !== ticket || current() !== scope || signal.aborted || now.chat !== task.chat ||
                now.mainApi !== api || data.prompt !== original || stamp !== JSON.stringify(original)) return;
            if (speaker !== target(now) || (task.boundary && task.boundary(now) !== excludeLast)) return;
            let inline = material.inline, skippedInline;
            // Continuing an existing reply has no new candidate to bind.
            // Keep ordinary reminders and replacements in that case.
            if (inline && (type === 'continue' || typeof scope.armInline !== 'function' || scope.canInline === false)) {
                skippedInline = '本次生成不支持绑定新回复，未附加同次更新。';
                inline = null;
            }
            const compose = ctx => composeGeneration({ prompt:original, ctx, manager, activated:task.activated }, material, inline);
            let result = compose(now);
            let budget;
            if (result.prompt !== original) {
                budget = await checkBudget(now, data, result.prompt, signal);
                // A large update request should not crowd out the user's
                // existing story reminders. Recompute them independently.
                if (inline && !budget.allowed) {
                    skippedInline = budget.reason;
                    inline = null;
                    result = compose(now);
                    budget = result.prompt === original ? null : await checkBudget(now, data, result.prompt, signal);
                }
            }
            // Diagnostic titles are protected too. Recheck authorization even
            // when every replacement was skipped and no tokens were counted.
            if (material.assertActive) await untilAborted(material.assertActive(), signal);
            if (inline) await untilAborted(inline.assertActive(), signal);
            scope.assertActive();
            const latest = getContext();
            if (task !== ticket || current() !== scope || signal.aborted || latest.chat !== task.chat ||
                latest.mainApi !== api || data.prompt !== original || stamp !== JSON.stringify(original)) return;
            if (task.boundary && task.boundary(latest) !== excludeLast) return;
            const fail = reason => report?.({ error: true, text: reason,
                details: result.details.map(d => d.status === 'skipped' ? d : { ...d, status:'skipped', reason }) });
            if (speaker !== target(latest) || !same(result, compose(latest)))
                return fail('回复对象、来源或提示位置已变化，本次整组资料未加入。');
            if (budget) {
                if (!budget.allowed || limits(latest, data) !== budget.available)
                    return fail(budget.reason || '上下文设置已变化，本次整组资料未加入。');
                material.check?.();
                if (inline) {
                    inline.check();
                    if (!scope.armInline?.(inline.ticket)) return fail('无法绑定本次回复，已保留酒馆原提示。');
                }
                data.prompt = result.prompt;
            }
            if (skippedInline) result.details.push({ id:'inline', title:'同次更新', status:'skipped', reason:skippedInline });
            const skipped = result.details.filter(row => row.status === 'skipped');
            report?.({ details:result.details, text: '本次提示附加 ' + result.appended + ' 项，替换 ' + result.replaced + ' 项。' +
                (budget?.approximate ? '上下文按字节保守估算。' : '') +
                (skipped.length ? '跳过 ' + skipped.length + ' 项。' + skipped[0].title.slice(0, 36) + ' · ' + skipped[0].reason : '') });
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
