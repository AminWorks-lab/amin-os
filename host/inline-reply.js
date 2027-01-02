// One ticket per real Generate call. Only the active reply is eligible; a
// matching string alone is never evidence that a message belongs to the call.
const marker = '<!--AMINOS:';
const keys = ['nonce', 'rule', 'stamp', 'base', 'fingerprint'];
const vacant = text => text == null || text === '';

export function armReply(attempt, value) {
    if (!attempt || attempt.inline || attempt.received || attempt.stream || attempt.options?.signal?.aborted ||
        !value || typeof value !== 'object') return false;
    const ticket = { ...value };
    if (!keys.every(key => typeof ticket[key] === 'string') || !/^[0-9a-f]{32}$/.test(ticket.nonce) ||
        Object.keys(ticket).some(key => !keys.includes(key) && (key !== 'parent' || typeof ticket.parent !== 'string'))) return false;
    const { chat, last, type, known } = attempt;
    const swipe = type === 'swipe';
    if (swipe && (last !== chat.at(-1) || !last || last.is_user || last.is_system ||
        last.tt_swipe_cold || !known.length)) return false;
    // Regeneration may have removed the old reply before AFTER_DATA, or may
    // replace it later. A normal request can have added its user turn by now.
    const replace = type === 'regenerate' && last && !last.is_user && last === chat.at(-1);
    const index = chat.length - (swipe || replace ? 1 : 0);
    const parent = chat[index - 1];
    attempt.inline = { ticket: Object.freeze(ticket), index, parent, parentText: parent?.mes,
        parentSwipe: parent?.swipe_id, output: null };
    return true;
}

function extract(raw, nonce) {
    if (typeof raw !== 'string') return;
    // Providers may finish the last line with a newline. Discard only
    // whitespace after a verified marker, never whitespace in the body.
    raw = raw.trimEnd();
    if (!raw.endsWith('-->')) return;
    const at = raw.indexOf(marker);
    if (at < 1 || raw[at - 1] !== '\n' || at !== raw.lastIndexOf(marker) ||
        !raw.startsWith(nonce, at + marker.length)) return;
    const body = raw.slice(0, at - (raw[at - 2] === '\r' ? 2 : 1));
    const payload = raw.slice(at + marker.length + nonce.length, -3);
    if (!body.trim() || !/^[ \t\r\n]/.test(payload) || !/[ \t\r\n]$/.test(payload) ||
        payload.includes('<!--') || payload.includes('-->')) return;
    const output = payload.trim();
    // Parse just the array, so even duplicate "events" keys cannot be
    // silently resolved to the last one by JSON.parse.
    const envelope = /^\{[ \t\r\n]*"events"[ \t\r\n]*:[ \t\r\n]*(\[[\s\S]*\])[ \t\r\n]*\}$/.exec(output);
    if (!envelope || !Array.isArray(JSON.parse(envelope[1]))) return;
    return { body, output };
}

function freshSwipe(known, slot, choices) {
    if (!Array.isArray(choices) || slot < 1 || slot > choices.length) return false;
    // Some hosts reserve the new slot before generation, others during save.
    const count = known.length - Number(vacant(known.at(-1)));
    return slot === count && known.slice(0, count).every((text, i) => text === choices[i]);
}

function writable(object, key) {
    return Object.getOwnPropertyDescriptor(object, key)?.writable === true;
}

export function sameReply(attempt, row) {
    const { inline, chat } = attempt;
    const parent = chat[inline.index - 1];
    const current = row.swipes?.[row.swipe_id ?? 0];
    return chat.length === inline.index + 1 && !row.is_user && !row.is_system &&
        parent === inline.parent && parent?.mes === inline.parentText && parent?.swipe_id === inline.parentSwipe &&
        (vacant(current) || current === row.mes);
}

// Called synchronously inside MESSAGE_RECEIVED, before the host persists the
// row. Leave missing slots for the host to fill from mes. Never call save.
export function separateReply(attempt, row, index, receivedType) {
    const { inline, type, chat, last, previous, known } = attempt;
    if (!inline || index !== inline.index || row.tt_swipe_cold || !sameReply(attempt, row) ||
        (receivedType !== undefined && receivedType !== type && !(type === 'regenerate' && receivedType === 'normal'))) return;
    const raw = row.mes, slot = row.swipe_id ?? 0, choices = row.swipes;
    if (!Number.isSafeInteger(slot) || slot < 0 || (choices != null && !Array.isArray(choices)) ||
        (choices?.length > 1 && row.swipe_id == null)) return;
    if (type === 'swipe' ? row !== last || !freshSwipe(known, slot, choices) : row === last || slot !== 0) return;
    const existing = choices?.[slot];
    if (attempt.stream && choices && vacant(existing)) return;
    const parsed = extract(raw, inline.ticket.nonce);
    if (!parsed || raw === previous || known.includes(raw) ||
        (type !== 'normal' && (parsed.body === previous || known.includes(parsed.body))) ||
        chat.indexOf(row) !== index || !writable(row, 'mes')) return;
    if (existing === raw && (!writable(choices, slot) ||
        chat.some(other => other !== row && other?.swipes === choices))) return;
    row.mes = parsed.body;
    if (existing === raw) choices[slot] = parsed.body;
    inline.output = parsed.output;
}
