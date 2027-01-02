// TT converts reasoning_effort into a top-level reasoning object for its
// custom Responses transport. Some Responses-compatible relays reject it.
// Scope the omission to one raw application request, never the shared preset.
export const customResponses = settings => settings?.chat_completion_source === 'custom' &&
    settings.custom_api_format === 'openai_responses';

export function canOmitReasoning(ctx) {
    return ctx.mainApi === 'openai' && customResponses(ctx.chatCompletionSettings) &&
        !!ctx.eventTypes?.CHAT_COMPLETION_SETTINGS_READY &&
        typeof ctx.eventSource?.on === 'function' && typeof ctx.eventSource?.removeListener === 'function';
}

// TT applies additional body fields after constructing the upstream request.
// Preserve existing exclusions, including YAML lists and maps, and leave the
// original include data intact. Never discard an unrecognized exclusion list.
function excludeOverrides(data) {
    const extra = data.custom_include_body;
    if (!extra || (typeof extra === 'string' && !extra.includes('reasoning'))) return;
    try {
        let list = data.custom_exclude_body;
        if (typeof list === 'string' && list.trim()) {
            try { list = JSON.parse(list); }
            catch { list = globalThis.SillyTavern.libs.yaml.parse(list); }
        }
        if (list == null || list === '') list = [];
        if (typeof list === 'string') list = [list];
        if (typeof list !== 'object') return;
        const keys = Array.isArray(list) ? list : Object.keys(list);
        if (keys.some(k => k !== null && typeof k !== 'string')) return;
        data.custom_exclude_body = JSON.stringify([...new Set([...keys, 'reasoning', 'reasoning_effort'])]);
    } catch { /* Retain the original field for the host's own parser. */ }
}

export async function generateCurrent(ctx, text, responseLength, signal) {
    if (!canOmitReasoning(ctx)) return ctx.generateRaw({ prompt:text, responseLength });
    const events = ctx.eventSource;
    const name = ctx.eventTypes.CHAT_COMPLETION_SETTINGS_READY;
    // generateRaw accepts a message array. TT filters the array but keeps
    // message references. Text and timing cannot identify concurrent callers.
    const mine = { role:'user', content:text.trim() };
    let listening = true;
    function detach() {
        if (!listening) return;
        listening = false;
        signal.removeEventListener('abort', detach);
        events.removeListener(name, prepare);
    }
    function prepare(data) {
        if (!listening || signal.aborted || data?.type !== 'quiet' || !customResponses(data) ||
            !Array.isArray(data.messages) || !data.messages.includes(mine)) return;
        detach();
        delete data.reasoning_effort;
        delete data.reasoning;
        excludeOverrides(data);
    }
    try {
        events.on(name, prepare);
        signal.addEventListener('abort', detach, { once:true });
        return await ctx.generateRaw({ prompt:[mine], responseLength });
    } finally { detach(); }
}
