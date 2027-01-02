import { checkLive, connect, ensure, failure, untilAborted } from '../core/guard.js';
import { characterLore, enabledWorlds } from './book-index.js';

// The ordinary world chooser stays bound-only. The separate global chooser
// reads only enabled books, never the full catalogue.
const limits = { books: 24, rows: 500, entries: 5000, text: 100000, total: 2000000 };
const present = value => typeof value === 'string' && !!value.trim();
const identifier = value => present(value) || (Number.isSafeInteger(value) && value >= 0);
// Reject active markup at the source. Returned strings still belong in
// textContent/textarea fields and may never be evaluated as templates or HTML.
const markup = /<%|<\s*\/?\s*(?:script|style|iframe|object|embed|img|svg|audio|video|link|meta|form|input|button|template)\b|<[^<>]*\bon\w+\s*=|!\[[^\]\n]*\]\(/i;
const commands = /\b(?:javascript|vbscript)\s*:|\{\{\s*(?:run|exec|setvar|setglobalvar|addvar|addglobalvar|incvar|decvar)\b|^\s*\/(?:run|exec|send|setvar|setglobalvar)\b/im;
// Keep ordinary field labels like "data: 恢复体力", but not data URLs.
const dataURL = /\bdata\s*:\s*(?:[,;]|base64\s*,|[a-z][\w!#$&^+.-]*\s*\/\s*[\w!#$&^+.-]+\s*(?:[,;]|$))/im;
const tooLarge = () => failure('SOURCE_LIMIT', '当前来源过大，请减少来源或缩短原文后重试。没有截断内容。');

function plain(value, limit = limits.text) {
    if (typeof value !== 'string') return false;
    if (value.length > limit) throw tooLarge();
    return present(value) && !value.includes('\0') && !markup.test(value) && !commands.test(value) && !dataURL.test(value);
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
        const size = text.length + title.length + source.length + id.length;
        if (rows.length >= limits.rows || text.length > limits.text || total + size > limits.total) throw tooLarge();
        total += size;
        seen.add(id);
        rows.push({ id, kind, title, text, source });
    }
    return { rows, add };
}

const cardFields = [['description', '描述'], ['personality', '性格'], ['scenario', '情境']];
const statusFields = [...cardFields, ['first_mes', '开场白'], ['mes_example', '对话示例']];
// Preserve ordinary dialogue placeholders, never expand them or copy a
// command block from a greeting into the default status material.
const statusText = text => plain(text) && !/^\s*\/[a-z]|\{\{(?!\s*(?:user|char)\s*\}\})/im.test(text);

function characters(cards, add, wanted, status = false) {
    for (const card of cards) {
        if (wanted && !wanted.has(JSON.stringify(['character', card.avatar]))) continue;
        const title = name(card.data?.name) || name(card.name) || (status ? '未命名角色' : name(card.avatar));
        const lines = [];
        for (const [field, label] of status ? statusFields : cardFields) {
            const text = card.data?.[field] ?? card[field];
            if (status ? statusText(text) : plain(text)) lines.push(label + '\n' + text);
        }
        add(['character', card.avatar], title, lines.join('\n\n'), '角色卡 · ' + card.avatar);
    }
}

// Re-resolve bindings during asynchronous reads. A change in group membership
// or the chat's bound book does not necessarily trigger CHAT_CHANGED.
function bindings(ctx, wi, cards = activeCards(ctx), link) {
    const files = new Set(), embedded = [];
    const lore = cards.length ? characterLore(ctx, wi) : undefined;
    const bind = (value, label, owner) => {
        if (!present(value)) return;
        const file = identity(value);
        files.add(file);
        link?.(file, label, owner);
    };
    bind(ctx.chatMetadata?.world_info, '本聊天');
    for (const card of cards) {
        const primary = card.data?.extensions?.world;
        bind(primary, '主书', card.avatar);
        const file = card.avatar.replace(/\.[^.]+$/, '');
        const extras = lore?.find?.(item => item?.name === file)?.extraBooks;
        if (Array.isArray(extras)) for (const extra of extras) bind(extra, '附加', card.avatar);
        // A linked book supersedes the often stale export embedded in the card.
        const book = !present(primary) && card.data?.character_book;
        if (book && Object.hasOwn(book, 'entries')) embedded.push(card);
    }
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
    const enabled = enabledWorlds(ctx, wi);
    ensure(Array.isArray(enabled), 'SOURCE_GLOBAL', '宿主未提供已启用世界书列表，请使用绑定书或手写。');
    const files = new Set();
    for (const file of enabled) {
        ensure(present(file) && !/[\x00-\x1f]/.test(file), 'SOURCE_ID', '全局启用书名称无效。');
        files.add(identity(file));
    }
    return { files, embedded: [], stamp: JSON.stringify([ctx.chatMetadata?.integrity, ctx.groupId, ctx.characterId, [...files]]) };
}

function keyword(value) {
    for (const word of Array.isArray(value) ? value : [value]) {
        if (!present(word) || word.length > 512) continue;
        const label = name(word);
        if (label) return label;
    }
    return '';
}

function entries(book, origin, label, add, wanted) {
    const table = book?.entries;
    ensure(table && typeof table === 'object', 'SOURCE_READ', '无法读取世界书，请核对文件是否可用。');
    const array = Array.isArray(table);
    const seen = new Map();
    let count = 0;
    for (const key in table) {
        if (!Object.hasOwn(table, key)) continue;
        if (++count > limits.entries) throw tooLarge();
        const row = table[key];
        if (!row) continue;
        const skip = !!(row.disable || row.disabled || row.enabled === false);
        const uid = identity(row.uid ?? row.id ?? (array ? undefined : key));
        if (wanted && uid && !wanted.has(JSON.stringify([...origin, 'id', uid]))) continue;
        const title = skip && uid ? '' : name(row.comment) || name(row.name) || keyword(row.key) || keyword(row.keys);
        if (wanted && !uid && !wanted.has(JSON.stringify([...origin, 'title', title]))) continue;
        // Switching enablement must not silently reassign a selected ID to
        // another row. Inspect identifiers, never disabled rows' content.
        if (uid || title) {
            const key = uid ? 'id/' + uid : 'title/' + title;
            ensure(!seen.has(key) || (skip && seen.get(key)), 'SOURCE_ID',
                '同一本世界书有重复编号或无法区分的同名条目，请核对含停用项在内的来源。');
            seen.set(key, skip);
        }
        if (skip || !plain(row.content)) continue;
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

export { plain as plainSource, readBoundBook };

function bookResolver(kind) {
    if (kind === 'world') return bindings;
    if (kind === 'world-global') return enabledBooks;
    if (kind === 'world-persona') return personaBook;
    throw failure('SOURCE_KIND', '请选择世界书来源。');
}

function worldModule(kind, ctx, signal) {
    if (kind === 'world-persona' || ctx.aminPreview === true || typeof window === 'undefined') return;
    // The context alone may omit character-specific extra books in TT.
    return untilAborted(import('/scripts/world-info.js'), signal).catch(() => undefined);
}

// Fetch no entries here. A book key is just a filter on the next live
// resolution, never an instruction to look up a file supplied by an app.
export async function listSourceBooks(kind, { context, assertActive, signal = new AbortController().signal }) {
    const check = () => { checkLive(signal); assertActive(); };
    check();
    const resolve = bookResolver(kind);
    const request = worldModule(kind, context(), signal);
    const wi = request && await request;
    check();
    const selected = resolve(context(), wi);
    if (kind === 'world-persona') personaRevision(context, selected.stamp);
    const books = bookNames(selected);
    check();
    return books;
}

function bookNames(selected) {
    const books = [...selected.files].map(file => ({ key: JSON.stringify(['world', file]), name: file }));
    const labels = selected.embedded.map(card => name(card.data.character_book.name) || '内嵌世界书');
    const counts = new Map();
    for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
    for (const [i, card] of selected.embedded.entries()) {
        const label = labels[i];
        const duplicate = selected.files.has(label) || counts.get(label) > 1;
        books.push({ key: JSON.stringify(['embedded', card.avatar]),
            name: duplicate ? label + ' · 卡内 · ' + card.avatar : label });
    }
    return books;
}

// Status defaults are metadata, not a grant to read unbound books. Versions
// are scoped to one host instance. Never put a persona avatar, chat ID,
// member list, or the text of another card into a returned binding.
const statusVersions = new WeakMap();
function statusIdentity(ctx, cards) {
    const group = identifier(ctx.groupId);
    const members = group && ctx.groups?.find(g => g && String(g.id) === String(ctx.groupId))?.members;
    const identities = cards.map(card => [card.avatar, identifier(card.create_date) ? card.create_date : null]);
    return JSON.stringify([ctx.chatMetadata?.integrity, group ? ctx.groupId : ctx.characterId, members, identities]);
}

function statusStart(ctx) {
    const cards = activeCards(ctx);
    return JSON.stringify([statusIdentity(ctx, cards), personaBook(ctx).stamp, bindings(ctx, undefined, cards).stamp]);
}

export async function statusContext({ context, assertActive, signal = new AbortController().signal }) {
    const check = () => { checkLive(signal); assertActive(); };
    check();
    const start = context();
    const request = worldModule('world', start, signal);
    const before = request && statusStart(start);
    const wi = request && await request;
    check();
    const ctx = request ? context() : start;
    ensure(!request || statusStart(ctx) === before, 'SOURCE_CHANGED', '聊天、角色或绑定已变化，请重新打开状态助手。');
    const { result, next } = readStatus(ctx, wi, statusVersions.get(context));
    check();
    statusVersions.set(context, next);

    // Keep an immutable comparison target independent of the public rows.
    // The final send guard must stay synchronous and may not load a module,
    // fetch a book or re-read the text of an unchecked card or persona.
    const expected = Object.fromEntries(['characters','personas','books'].map(kind =>
        [kind, new Map(result[kind].map(row => [row.id ?? row.key, row.binding]))]));
    const changed = () => failure('SOURCE_CHANGED', '角色、用户资料或世界书绑定已变化，请点「重读」后核对。');
    function assertCurrent(selection) {
        check();
        const picked = {};
        if (!selection || typeof selection !== 'object' || Array.isArray(selection) ||
            Object.keys(selection).some(kind => !Object.hasOwn(expected, kind))) throw changed();
        for (const [kind, versions] of Object.entries(expected)) {
            const ids = selection[kind] === undefined ? [] : selection[kind];
            if (!Array.isArray(ids)) throw changed();
            picked[kind] = new Set(ids);
            for (const id of picked[kind]) if (!versions.has(id)) throw changed();
        }
        const ids = [...picked.characters, ...picked.personas, ...picked.books];
        if (!ids.length) return;
        const previous = statusVersions.get(context);
        const live = context();
        let current;
        try {
            current = readStatus(live, wi, previous, picked).next;
        } catch {
            check();
            // A temporarily unreadable binding must not silently become
            // valid again when a subsequent check sees its original name.
            const invalid = new Map(previous);
            for (const id of ids) invalid.delete(id);
            statusVersions.set(context, invalid);
            throw changed();
        }
        check();
        statusVersions.set(context, current);
        for (const [kind, selected] of Object.entries(picked)) {
            for (const id of selected) if (current.get(id)?.token !== expected[kind].get(id)) throw changed();
        }
    }
    Object.defineProperty(result, 'assertCurrent', { value:assertCurrent });
    return result;
}

function readStatus(ctx, wi, previous, picked) {
    const next = new Map(picked ? previous : undefined);
    if (picked) for (const ids of Object.values(picked)) for (const id of ids) next.delete(id);
    function revision(key, stamp, { title, text } = {}) {
        const prior = previous?.get(key);
        const same = prior && prior.stamp === stamp && prior.title === title && prior.text === text;
        const token = same ? prior.token : String(++bindingSequence);
        next.set(key, { stamp, token, title, text });
        return token;
    }
    const books = !picked || picked.books.size > 0;
    const needProfiles = !picked || picked.characters.size > 0;
    const needUser = !picked || picked.personas.size > 0;
    const needCards = books || needProfiles;
    const cards = needCards ? activeCards(ctx) : [];
    const partyVersion = needCards && revision('party', statusIdentity(ctx, cards));
    const persona = (books || needUser) && personaBook(ctx);
    const personaVersion = persona && revision('status-persona', persona.stamp);
    const profiles = collector('character'), user = collector('persona');
    const notices = new Set();
    function collect(label, read) {
        try { read(); }
        catch (error) {
            if (error.code !== 'SOURCE_LIMIT') throw error;
            notices.add(label + '超出读取上限，已略过超限项。其他资料仍可选用。');
        }
    }
    if (needProfiles) {
        for (const card of cards) collect('角色资料', () => characters([card], profiles.add, picked?.characters, true));
    }
    if (needUser) collect('用户人设', () => {
        const text = ctx.powerUserSettings?.persona_description;
        if (!statusText(text)) return;
        const title = name(ctx.name1) || '当前用户';
        user.add(['persona', title], title, text, '当前用户人设');
    });
    const rows = (list, stamp) => list.filter(row => !picked || picked.characters.has(row.id) || picked.personas.has(row.id))
        .map(({ id, title, source, text }) => ({ id, title, source, text, binding:revision(id, stamp, {title, text}) }));
    const result = {
        characters:rows(profiles.rows, partyVersion), personas:rows(user.rows, personaVersion),
        books:[], group:identifier(ctx.groupId),
        ...(notices.size ? {notices:[...notices]} : {}),
    };
    if (!books) return { result, next };

    const routes = new Map();
    function link(file, label, avatar) {
        if (!routes.has(file)) routes.set(file, []);
        routes.get(file).push([label, avatar]);
    }
    const bound = bindings(ctx, wi, cards, link);
    const files = new Set(bound.files);
    for (const file of persona.files) {
        files.add(file);
        link(file, '当前人设');
    }
    for (const { key, name } of bookNames({ files, embedded:bound.embedded })) {
        if (picked && !picked.books.has(key)) continue;
        const [type, owner] = JSON.parse(key);
        const embedded = type === 'embedded';
        const paths = embedded ? [['卡内', owner]] : routes.get(owner);
        const labels = [...new Set(paths.map(([label]) => label))];
        const kind = embedded || bound.files.has(owner) ? 'world' : 'world-persona';
        const stamp = JSON.stringify([name, paths, kind === 'world' && partyVersion,
            labels.includes('当前人设') && personaVersion]);
        result.books.push({key, name, kind, labels, binding:revision(key, stamp)});
    }
    return { result, next };
}

export async function listSources(kind, { context, assertActive, signal = new AbortController().signal, ids, bookKey }) {
    const check = () => { checkLive(signal); assertActive(); };
    check();
    const globalOnly = kind === 'world-global';
    const personaOnly = kind === 'world-persona';
    ensure(['persona', 'character', 'world'].includes(kind) || globalOnly || personaOnly, 'SOURCE_KIND', '请选择人设、角色卡或世界资料。');
    if (bookKey !== undefined) {
        bookResolver(kind);
        ensure(present(bookKey) && bookKey.length <= 8192, 'SOURCE_ID', '请重新选择世界书。');
    }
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
        const requested = key => (bookKey === undefined || key === bookKey) && (!wanted || origins.has(key));
        const resolve = bookResolver(kind);
        const module = worldModule(kind, context(), signal);
        const wi = module && await module;
        check();
        const selected = resolve(context(), wi);
        const files = [...selected.files].filter(file => requested(JSON.stringify(['world', file])));
        const includeCard = card => requested(JSON.stringify(['embedded', card.avatar]));
        if (files.length + selected.embedded.filter(includeCard).length > limits.books) throw tooLarge();
        const binding = personaOnly && personaRevision(context, selected.stamp);
        function current() {
            check();
            const ctx = context(), live = resolve(ctx, wi);
            if (personaOnly) ensure(binding === personaRevision(context, live.stamp), 'SOURCE_CHANGED', '人设绑定已变化，请重新选择。');
            ensure(live.stamp === selected.stamp, 'SOURCE_CHANGED', '本聊天的资料绑定已变化，请重新选择。');
            return { ctx, live };
        }
        for (const file of files) {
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
            if (!includeCard(card)) continue;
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
