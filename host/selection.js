import { ensure, failure, object, uniqueId, checkLive } from '../core/guard.js';
import { sha256HexSync } from '../services/progress/digest.js';

export const marker = 'aminCandidateV1';
const markerOf = extra => typeof extra?.[marker] === 'string' && /^[a-f0-9-]{32,36}$/iu.test(extra[marker])
    ? extra[marker] : '';
const stale = () => failure('EXPIRED', '消息或候选已改变，请重新打开当前进度。');
const cache = new WeakMap();
const pending = new WeakSet();
const transient = new WeakMap();
function history(scope) {
    if (scope.uncertain) return scope.uncertain;
    if (!transient.has(scope)) transient.set(scope, new Set());
    return transient.get(scope);
}
const epoch = value => value instanceof Date ? value.toJSON() : typeof value === 'string' ||
    Number.isFinite(value) ? value : null;
// Missing fields in a stored sibling belong to that sibling. Borrowing the
// displayed generation time here makes its identity depend on which is open.
const times = (row, info) => [epoch((info ?? row).send_date), epoch((info ?? row).gen_started)];

function inspect(row, index, scope) {
    if (!row || row.is_system) return null;
    if (pending.has(row)) throw failure('UNCONFIRMED', '候选编号正在保存，请稍后重试。');
    if (row.tt_swipe_cold) throw Object.assign(failure('COLD', '酒馆还没有载入全部候选。请先补齐本次需要的消息。'), { index });
    const choices = row.swipes;
    const selected = row.swipe_id ?? 0;
    if (typeof row.mes !== 'string' || !Number.isInteger(selected) || selected < 0 ||
        (choices && !Array.isArray(choices)) || selected >= (choices?.length || 1) ||
        (!choices?.length && row.swipe_id != null && !row.mes) ||
        (choices?.length && (row.swipe_id == null && choices.length !== 1 || typeof choices[selected] !== 'string'))) {
        throw failure('UNSETTLED', '酒馆正在生成或切换回复，请等当前消息完成。');
    }
    // An alternate greeting may keep raw macros while the displayed text has
    // already expanded them. Other mismatches occur during partial updates.
    const original = choices?.[selected];
    const greeting = original != null && original !== row.mes && index === 0 && !row.is_user &&
        /\{\{[^{}]+\}\}|<(?:USER|BOT|CHAR)>/iu.test(original);
    if (original != null && original !== row.mes && !greeting) {
        throw failure('UNSETTLED', '楼层正文与当前候选还未一致，请等酒馆完成切换。');
    }
    const current = row.swipe_info?.[selected];
    const tag = markerOf(row.extra);
    if (current && tag !== markerOf(current.extra)) {
        throw failure('UNSETTLED', '当前候选与楼层标记还未一致，请等待酒馆完成切换后重试。');
    }
    const identity = (info, token) => [...times(row, info), token];
    const stamp = identity(current, tag);
    let duplicate = false;
    if (choices?.length > 1) {
        for (let i = 0; i < choices.length; i++) {
            if (selected === i) continue;
            if (typeof choices[i] !== 'string') throw failure('UNSETTLED', '有候选尚未载入，请稍后重试。');
            if (choices[i] !== choices[selected] && choices[i] !== row.mes) continue;
            const info = row.swipe_info?.[i];
            const sibling = identity(info, markerOf(info?.extra));
            if (stamp.every((v, n) => v === sibling[n])) {
                duplicate = true;
                break;
            }
        }
    }
    // The visible swipe index is intentionally absent. Dates, authorship and
    // exact content distinguish normal versions; identical twins need markers.
    const author = row.original_avatar || row.force_avatar || (row.is_user ? null : row.name ?? null);
    const fields = [!!row.is_user, author, ...stamp, row.mes];
    if (greeting) fields.push(original);
    let cached = cache.get(row);
    if (!cached || cached.fields.length !== fields.length || !cached.fields.every((v, i) => fields[i] === v)) {
        cached = { fields, hash: sha256HexSync(JSON.stringify(fields)) };
        cache.set(row, cached);
    }
    const seen = history(scope);
    if (duplicate) {
        seen.add(cached.hash);
        scope.noteCollision?.(cached.hash);
    }
    if (seen.has(cached.hash)) {
        const reason = duplicate ? '有正文和来源都相同的候选。' : '曾有无法区分的同文候选，删除后仍无法确认保留的是哪一条。';
        throw Object.assign(failure('AMBIGUOUS', '第 ' + (index + 1) + ' 楼' + reason +
            '暂不关联旧资料。'), { index });
    }
    return { row, hash: cached.hash, selected, count: choices?.length || 1 };
}

// Watch only possible duplicates in chats already using progress. Avoid
// hashing ordinary text or loading editors when no progress view is open.
export function noteVisibleCollisions(scope) {
    scope.assertActive();
    const { chat } = scope.context();
    for (let i = 0; i < chat.length; i++) {
        const row = chat[i], choices = row?.swipes;
        if (!Array.isArray(choices) || choices.length < 2 || row.is_system || row.tt_swipe_cold) continue;
        const texts = new Set(), duplicates = new Set();
        for (const value of choices) {
            if (texts.has(value)) duplicates.add(value);
            texts.add(value);
        }
        if (!duplicates.size) continue;
        const groups = new Map();
        for (const [j, text] of choices.entries()) {
            if (!duplicates.has(text) || typeof text !== 'string') continue;
            const info = row.swipe_info?.[j];
            const group = JSON.stringify([text, ...times(row, info), markerOf(info?.extra)]);
            if (!groups.has(group)) { groups.set(group, j); continue; }
            const first = groups.get(group);
            if (first === null) continue;
            groups.set(group, null);
            const candidate = first === row.swipe_id || j === row.swipe_id ? row :
                { ...row, mes: text, swipe_id: j, extra: info?.extra };
            try { inspect(candidate, i, scope); } catch { /* the editor will explain any ambiguity */ }
        }
    }
}

// A revision includes its ancestry. A new parent with the same final line
// cannot validate an older range of citations by coincidence.
export function timeline(scope) {
    const ticket = selection(scope);
    const { chat } = scope.context();
    let previous = '', cursor = 0;
    const result = [];
    for (let i = 0; i <= ticket.end; i++) {
        const row = chat[i];
        if (!row || row.is_system) continue;
        const candidate = ticket.tokens[cursor++];
        const revision = sha256HexSync(previous + '/' + candidate);
        previous = revision;
        result.push({ floor: i + 1, name: String(row.name ?? ''), text: row.mes,
            isUser: !!row.is_user, candidate, revision });
    }
    ticket.assertActive();
    return result;
}

export function selection(scope, floor, { preparing = false, excludeLast = false } = {}) {
    scope.assertActive();
    floor?.assertActive();
    ensure(preparing || !scope.generating, 'GENERATING', '酒馆正在生成。完成或取消后再处理进度，已保存的版本不变。');
    const { chat } = scope.context();
    let last = chat.length - 1;
    while (last >= 0 && (!chat[last] || chat[last].is_system)) last--;
    const tail = chat[last], size = chat.length;
    if (excludeLast) {
        ensure(preparing && tail && !tail.is_user, 'EXPIRED', '当前不是可以重新生成的回复。');
        last--;
        while (last >= 0 && (!chat[last] || chat[last].is_system)) last--;
    }
    const end = floor?.index ?? last;
    ensure(end >= -1 && end <= last && (!floor || (chat[end] && !chat[end].is_system)),
        'EXPIRED', '本楼已发生变化，请重新打开。');
    const rows = [], tokens = [];
    for (let i = 0; i <= end; i++) {
        const data = inspect(chat[i], i, scope);
        if (data) { rows.push({ ...data, index: i }); tokens.push(data.hash); }
    }
    const terminal = rows.at(-1);
    const suffix = terminal?.count > 1 ? ' · 候选 ' + (terminal.selected + 1) + '/' + terminal.count : '';
    const label = !terminal ? '第一条消息之前' : '第 ' + (end + 1) + ' 楼' + suffix;
    const readOnly = end < last;
    const key = sha256HexSync(JSON.stringify(tokens));
    const assertActive = () => {
        scope.assertActive();
        floor?.assertActive();
        if (!preparing && scope.generating) throw stale();
        const live = scope.context().chat;
        if (live !== chat || (excludeLast ? live.length !== size || live.at(-1) !== tail :
            !readOnly && live.slice(end + 1).some(item => item && !item.is_system))) throw stale();
        let j = 0;
        for (let i = 0; i <= end; i++) {
            const check = inspect(live[i], i, scope);
            if (!check) continue;
            const prior = rows[j++];
            if (!prior || prior.row !== check.row || prior.index !== i || prior.hash !== check.hash ||
                prior.selected !== check.selected || prior.count !== check.count) throw stale();
        }
        if (j !== rows.length) throw stale();
    };
    return { assertActive, key, tokens, end, label, readOnly };
}

export async function hydrate(scope, end, signal, load = () => import('/script.js')) {
    scope.assertActive();
    checkLive(signal);
    const chat = scope.context().chat;
    const required = chat.slice(0, end + 1).map((row, index) =>
        row?.tt_swipe_cold ? { row, index } : null).filter(Boolean);
    if (!required.length) return;
    let hydrateChatMessageSwipes;
    try { ({ hydrateChatMessageSwipes } = await load()); }
    catch { throw failure('COLD', '宿主无法提供补齐接口，请在酒馆中打开对应消息。'); }
    ensure(typeof hydrateChatMessageSwipes === 'function', 'COLD', '宿主无法补齐候选，请在酒馆中打开对应消息。');
    for (const { row, index } of required) {
        checkLive(signal);
        scope.assertActive();
        if (scope.context().chat !== chat || chat[index] !== row) throw stale();
        if (!row.tt_swipe_cold) continue;
        const ok = await hydrateChatMessageSwipes(index);
        scope.assertActive();
        checkLive(signal);
        if (scope.context().chat !== chat || chat[index] !== row) throw stale();
        ensure(ok && !row.tt_swipe_cold, 'COLD', '有消息未能补齐，原资料仍在。');
    }
}

// Verification uses the exact current chat file, never a debounced "saved"
// event. This path is used only after a separate, explicit confirmation.
async function readBack(ctx, signal) {
    if (ctx.aminPreview === true) return ctx.readPreviewChat();
    const group = ctx.groupId !== undefined && ctx.groupId !== null && ctx.groupId !== '';
    const chat = typeof ctx.getCurrentChatId === 'function' ? ctx.getCurrentChatId() : ctx.chatId;
    const character = ctx.characters?.[ctx.characterId];
    const response = await fetch(group ? '/api/chats/group/get' : '/api/chats/get', {
        method: 'POST', headers: ctx.getRequestHeaders(), cache: 'no-store', redirect: 'error', mode: 'same-origin',
        body: JSON.stringify(group ? { id: chat } : {
            avatar_url: character.avatar, ch_name: character.name, file_name: chat,
        }), signal,
    });
    if (!response.ok) throw Error();
    return await response.json();
}

function sameChoice(row, index, text, choices) {
    return row?.mes === text && row.swipe_id === index && JSON.stringify(row.swipes) === choices;
}

export async function identify(scope, index, { confirm, signal, verify = readBack }) {
    checkLive(signal);
    scope.assertActive();
    const ctx = scope.context(), row = ctx.chat[index];
    ensure(!scope.generating && row && !pending.has(row) && !row.tt_swipe_cold && Array.isArray(row.swipes) &&
        row.swipes.length >= 1 && Number.isInteger(row.swipe_id) && row.swipe_id >= 0 &&
        row.swipe_id < row.swipes.length && Array.isArray(row.swipe_info) &&
        row.swipe_info.length === row.swipes.length &&
        row.swipe_info.every(item => object(item) && (item.extra == null || object(item.extra))) &&
        (row.extra == null || object(row.extra)) && typeof ctx.saveChat === 'function' &&
        (ctx.aminPreview === true || typeof ctx.getRequestHeaders === 'function'),
        'NO_MARKERS', '宿主未提供完整的候选元数据和保存能力，无法安全编号。请保留现有资料。');
    const { mes, swipe_id: selected } = row, choices = JSON.stringify(row.swipes);
    const fingerprint = () => JSON.stringify([row.swipe_info, row.extra, row.send_date, row.gen_started]);
    const initial = fingerprint();
    let ambiguous = false;
    try { inspect(row, index, scope); } catch (error) {
        if (error.code !== 'AMBIGUOUS') throw error;
        ambiguous = true;
    }
    ensure(ambiguous, 'NO_MARKERS', '只有同文且无法区分的候选才需要编号。');
    const ok = await confirm({
        title: '区分第 ' + (index + 1) + ' 楼的同文候选？',
        description: '在本楼无法区分的候选附加信息中写入随机编号，并请求酒馆保存当前聊天。' +
            '不改正文、原卡或世界书。写入后会重新读取聊天核对。旧资料仍可从存档与历史中手动找回。',
        accept: '写入编号并核对', signal,
    });
    if (ok !== true) return false;
    const check = () => {
        checkLive(signal);
        scope.assertActive();
        if (scope.generating || scope.context().chat[index] !== row || !sameChoice(row, selected, mes, choices)) throw stale();
    };
    check();
    if (pending.has(row) || fingerprint() !== initial) throw stale();
    const edits = [], ids = new Map();
    function mark(holder, value) {
        const before = holder.extra;
        const replacement = { ...before, [marker]: value };
        holder.extra = replacement;
        edits.push({ holder, before, replacement, value });
    }
    const info = row.swipe_info[selected];
    const tag = markerOf(info.extra);
    const stamp = item => JSON.stringify(times(row, item));
    const selectedTime = stamp(info);
    pending.add(row);
    try {
        for (const [i, candidate] of row.swipe_info.entries()) {
            if ((row.swipes[i] !== row.swipes[selected] && row.swipes[i] !== mes) ||
                markerOf(candidate.extra) !== tag || stamp(candidate) !== selectedTime) continue;
            const fresh = uniqueId();
            ids.set(i, fresh);
            mark(candidate, fresh);
            if (i === selected) mark(row, fresh);
        }
        ensure(ids.has(selected), 'NO_MARKERS', '候选已改变。');
        check();
        await ctx.saveChat();
        check();
        const actual = await verify(scope.context(), signal);
        check();
        const saved = actual?.[index + 1];
        ensure(actual?.[0]?.chat_metadata?.integrity === ctx.chatMetadata.integrity &&
            sameChoice(saved, selected, mes, choices) && markerOf(saved.extra) === ids.get(selected) &&
            markerOf(row.extra) === ids.get(selected) &&
            [...ids].every(([i, value]) => markerOf(saved.swipe_info?.[i]?.extra) === value &&
                markerOf(row.swipe_info?.[i]?.extra) === value), 'UNCONFIRMED', '候选编号未能核对。');
        return true;
    } catch (error) {
        for (const { holder, before, replacement, value } of edits) {
            if (holder.extra !== replacement || holder.extra[marker] !== value) continue;
            if (before === undefined && Object.keys(replacement).length === 1) delete holder.extra;
            else if (before && Object.hasOwn(before, marker)) replacement[marker] = before[marker];
            else delete replacement[marker];
        }
        if (error?.code === 'EXPIRED' || signal.aborted) throw stale();
        throw failure('UNCONFIRMED', '酒馆未能确认候选编号。请重新打开聊天核对，暂不写入剧情资料。');
    } finally { pending.delete(row); }
}
