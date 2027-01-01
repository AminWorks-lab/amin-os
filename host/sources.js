import { checkLive, connect, ensure, failure, untilAborted } from '../core/guard.js';

// The ordinary world chooser stays bound-only. The separate global chooser
// reads only enabled books, never the full catalogue.
const limits = { books: 24, rows: 500, entries: 5000, text: 100000, total: 2000000 };
const present = value => typeof value === 'string' && !!value.trim();
const identifier = value => present(value) || (Number.isSafeInteger(value) && value >= 0);
// Reject active markup at the source. Returned strings still belong in
// textContent/textarea fields and may never be evaluated as templates or HTML.
const markup = /<%|<\s*\/?\s*(?:script|style|iframe|object|embed|img|svg|audio|video|link|meta|form|input|button|template)\b|<[^<>]*\bon\w+\s*=|!\[[^\]\n]*\]\(/i;
const commands = /\b(?:javascript|vbscript|data)\s*:|\{\{\s*(?:run|exec|setvar|setglobalvar|addvar|addglobalvar|incvar|decvar)\b|^\s*\/(?:run|exec|send|setvar|setglobalvar)\b/im;
const tooLarge = () => failure('SOURCE_LIMIT', '当前来源过大，请减少来源或缩短原文后重试。没有截断内容。');

function plain(value, limit = limits.text) {
    if (typeof value !== 'string') return false;
    if (value.length > limit) throw tooLarge();
    return present(value) && !value.includes('\0') && !markup.test(value) && !commands.test(value);
}
const name = value => plain(value, 512) ? value.trim().replace(/\s+/g, ' ') : '';

function identity(value) {
    if (!identifier(value)) return '';
    const id = String(value);
    ensure(id.length <= 512 && plain(id) && !/[\r\n]/.test(id), 'SOURCE_ID', '来源标识无效，请检查当前角色卡或世界书。');
    return id;
}

function activeCards(ctx) {
    if (!identifier(ctx.groupId)) {
        if (!identifier(ctx.characterId)) return [];
        const card = ctx.characters?.[ctx.characterId];
        return present(card?.avatar) && identity(card.avatar) ? [card] : [];
    }
    const group = ctx.groups?.find(g => g && String(g.id) === String(ctx.groupId));
    if (!Array.isArray(group?.members)) return [];
    const members = new Set(group.members.filter(present));
    const cards = new Map();
    for (const card of ctx.characters ?? []) {
        if (!members.has(card?.avatar)) continue;
        const id = identity(card.avatar);
        ensure(!cards.has(id), 'SOURCE_ID', '群成员的角色文件名重复，无法确认来源。');
        cards.set(id, card);
    }
    return [...members].map(avatar => cards.get(avatar)).filter(Boolean);
}

function collector(kind) {
    const rows = [], seen = new Set();
    let total = 0;
    function add(parts, title, text, source) {
        if (!present(text)) return;
        const id = JSON.stringify(parts);
        ensure(!seen.has(id), 'SOURCE_ID', '同一来源包含重复编号，请检查原件后再导入。');
        if (rows.length >= limits.rows || text.length > limits.text ||
            (total += text.length + title.length + source.length + id.length) > limits.total) throw tooLarge();
        seen.add(id);
        rows.push({ id, kind, title, text, source });
    }
    return { rows, add };
}

function characters(cards, add, wanted) {
    for (const card of cards) {
        if (wanted && !wanted.has(JSON.stringify(['character', card.avatar]))) continue;
        const title = name(card.data?.name) || name(card.name) || name(card.avatar);
        const lines = [];
        for (const [field, label] of [['description', '描述'], ['personality', '性格'], ['scenario', '情境']]) {
            const text = card.data?.[field] ?? card[field];
            if (plain(text)) lines.push(label + '\n' + text);
        }
        add(['character', card.avatar], title, lines.join('\n\n'), '角色卡 · ' + card.avatar);
    }
}

// Re-resolve bindings during asynchronous reads. A change in group membership
// or the chat's bound book does not necessarily trigger CHAT_CHANGED.
function bindings(ctx) {
    const files = new Set(), embedded = [];
    const cards = activeCards(ctx);
    const bind = value => { if (present(value)) files.add(identity(value)); };
    bind(ctx.chatMetadata?.world_info);
    for (const card of cards) {
        const primary = card.data?.extensions?.world;
        bind(primary);
        const settings = ctx.worldInfoSettings?.world_info ?? ctx.worldInfoSettings;
        const file = card.avatar.replace(/\.[^.]+$/, '');
        const extras = settings?.charLore?.find?.(item => item?.name === file)?.extraBooks;
        if (Array.isArray(extras)) extras.forEach(bind);
        // A linked book supersedes the often stale export embedded in the card.
        if (!present(primary) && card.data?.character_book?.entries) embedded.push(card);
    }
    if (files.size + embedded.length > limits.books) throw tooLarge();
    return {
        files, embedded,
        stamp: JSON.stringify([ctx.chatMetadata?.integrity, ctx.groupId, cards.map(c => c.avatar), [...files],
            embedded.map(c => [c.avatar, name(c.data.character_book.name)])]),
    };
}

const personaBindings = new WeakMap();
let bindingSequence = 0;

// Only the currently active persona may supply this book. Do not expand the
// ordinary chat/character binding or the globally enabled book list.
function personaBook(ctx) {
    const file = ctx.powerUserSettings?.persona_description_lorebook;
    const files = new Set();
    if (present(file)) {
        ensure(!/[\x00-\x1f]/.test(file), 'SOURCE_ID', '人设绑定书名称无效。');
        files.add(identity(file));
    }
    const avatar = ctx.userAvatar ?? ctx.user_avatar ?? ctx.chatMetadata?.persona;
    return { files, embedded: [], stamp: JSON.stringify([ctx.chatMetadata?.integrity, ctx.groupId, ctx.characterId,
        ctx.name1, avatar, ...files]) };
}

// A bound host has a single context accessor for its lifetime. Only return
// an opaque revision, never the user's file name or host chat identifiers.
function personaRevision(context, stamp) {
    const previous = personaBindings.get(context);
    if (previous?.stamp === stamp) return previous.revision;
    const revision = String(++bindingSequence);
    personaBindings.set(context, { stamp, revision });
    return revision;
}

function enabledBooks(ctx, wi) {
    const settings = wi?.world_info ?? ctx.worldInfoSettings?.world_info ?? ctx.worldInfoSettings;
    const enabled = wi?.selected_world_info ?? ctx.worldInfoSettings?.selected_world_info ?? settings?.globalSelect;
    ensure(Array.isArray(enabled), 'SOURCE_GLOBAL', '宿主未提供已启用世界书列表，请使用绑定书或手写。');
    const files = new Set();
    for (const file of enabled) {
        ensure(present(file) && !/[\x00-\x1f]/.test(file), 'SOURCE_ID', '全局启用书名称无效。');
        files.add(identity(file));
        if (files.size > limits.books) throw tooLarge();
    }
    return { files, embedded: [], stamp: JSON.stringify([ctx.chatMetadata?.integrity, ctx.groupId, ctx.characterId, [...files]]) };
}

function entries(book, origin, label, add, wanted) {
    const table = book?.entries;
    ensure(table && typeof table === 'object', 'SOURCE_READ', '无法读取世界书，请核对文件是否可用。');
    const array = Array.isArray(table);
    let count = 0;
    for (const key in table) {
        if (!Object.hasOwn(table, key)) continue;
        if (++count > limits.entries) throw tooLarge();
        const row = table[key];
        if (!row || row.disable || row.disabled || row.enabled === false) continue;
        if (!wanted && !plain(row.content)) continue;
        const uid = identity(row.uid ?? row.id ?? (array ? undefined : key));
        if (wanted && uid && !wanted.has(JSON.stringify([...origin, 'id', uid]))) continue;
        const title = name(row.comment) || name(row.name);
        if (wanted && !uid && !wanted.has(JSON.stringify([...origin, 'title', title]))) continue;
        if (wanted && !plain(row.content)) continue;
        // Embedded character-book arrays can lack an ID. Never use a moving
        // array index in that case. A duplicate fallback title fails closed.
        ensure(uid || title, 'SOURCE_ID', '世界书有条目缺少编号和名称，请为该条目命名后重试。');
        const originId = uid ? ['id', uid] : ['title', title];
        add([...origin, ...originId], title || '条目 ' + uid, row.content, label + (uid ? ' · ' + uid : ''));
    }
}

// SillyTavern's high-level loader can migrate and save the original book as
// part of a read. Request only the raw, bound file via the read endpoint.
async function readBoundBook(ctx, file, signal) {
    if (ctx.aminPreview === true) return ctx.readPreviewWorld(file);
    const response = await fetch('/api/worldinfo/get', {
        method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ name: file }),
        cache: 'no-store', redirect: 'error', mode: 'same-origin', signal,
    });
    if (!response.ok) throw Error();
    return await response.json();
}

export async function listSources(kind, { context, assertActive, signal = new AbortController().signal, ids }) {
    const check = () => { checkLive(signal); assertActive(); };
    check();
    const globalOnly = kind === 'world-global';
    const personaOnly = kind === 'world-persona';
    ensure(['persona', 'character', 'world'].includes(kind) || globalOnly || personaOnly, 'SOURCE_KIND', '请选择人设、角色卡或世界资料。');
    // IDs can narrow a fresh lookup, never add a file to the current bindings.
    ensure(ids === undefined || (Array.isArray(ids) && ids.length <= limits.rows &&
        ids.every(id => typeof id === 'string' && id.length <= 8192)), 'SOURCE_ID', '请重新选择参考项目。');
    const wanted = ids && new Set(ids);
    if (wanted?.size === 0) return [];
    const { rows, add } = collector(globalOnly || personaOnly ? 'world' : kind);
    if (kind === 'persona') {
        const ctx = context();
        const text = ctx.powerUserSettings?.persona_description;
        if (plain(text)) {
            const title = name(ctx.name1) || '当前用户';
            add(['persona', title], title, text, '当前用户人设');
        }
    } else if (kind === 'character') {
        characters(activeCards(context()), add, wanted);
    } else {
        const origins = new Set();
        if (wanted) for (const id of wanted) {
            let parts;
            try { parts = JSON.parse(id); }
            catch { throw failure('SOURCE_ID', '参考项目编号无效，请重新选择。'); }
            ensure(Array.isArray(parts) && ['world', 'embedded'].includes(parts[0]) && present(parts[1]),
                'SOURCE_ID', '世界资料编号无效，请重新选择。');
            origins.add(JSON.stringify(parts.slice(0, 2)));
        }
        let wi;
        if (globalOnly && context().aminPreview !== true) {
            try { wi = await untilAborted(import('/scripts/world-info.js'), signal); }
            catch { /* Some hosts expose the enabled selection through context only. */ }
            check();
        }
        const resolve = globalOnly ? ctx => enabledBooks(ctx, wi) : personaOnly ? personaBook : bindings;
        const selected = resolve(context());
        const binding = personaOnly && personaRevision(context, selected.stamp);
        function current() {
            check();
            const ctx = context(), live = resolve(ctx);
            if (personaOnly) ensure(binding === personaRevision(context, live.stamp), 'SOURCE_CHANGED', '人设绑定已变化，请重新选择。');
            ensure(live.stamp === selected.stamp, 'SOURCE_CHANGED', '本聊天的资料绑定已变化，请重新选择。');
            return { ctx, live };
        }
        for (const file of selected.files) {
            if (wanted && !origins.has(JSON.stringify(['world', file]))) continue;
            const request = new AbortController(), detach = connect(signal, request);
            const timer = setTimeout(() => request.abort(), 20000);
            let book;
            try {
                const pending = Promise.resolve().then(() => readBoundBook(current().ctx, file, request.signal));
                book = await untilAborted(pending, request.signal);
            } catch {
                current();
                ensure(!request.signal.aborted, 'SOURCE_TIMEOUT', '读取世界书超时，请稍后重试。');
                throw failure('SOURCE_READ', '无法读取世界书，请检查连接与世界书文件。');
            } finally {
                clearTimeout(timer);
                detach();
            }
            current();
            entries(book, ['world', file], (globalOnly ? '全局已启用 · ' : personaOnly ? '人设绑定 · ' : '世界书 · ') + file, add, wanted);
        }
        for (const card of current().live.embedded) {
            if (wanted && !origins.has(JSON.stringify(['embedded', card.avatar]))) continue;
            const book = card.data.character_book;
            const label = name(book.name) || '内嵌世界书';
            entries(book, ['embedded', card.avatar, label], label + ' · ' + card.avatar, add, wanted);
        }
        // Keep file/entry identity shared for deduplication. The binding must
        // still be checked separately when two personas use the same file.
        if (personaOnly) for (const row of rows) row.binding = binding;
    }
    check();
    return wanted ? rows.filter(row => wanted.has(row.id)) : rows;
}
