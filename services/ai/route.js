import { sha256HexSync } from '../progress/digest.js';
import { customResponses } from './current.js';

// The host may expose only a provider label. Such a label is useful for
// manual confirmation but insufficient for an unattended request.
const named = value => typeof value === 'string' && !!value.trim() && !/[\r\n\0]/u.test(value);
const chatSources = new Set(('openai claude openrouter ai21 makersuite vertexai mistralai custom cohere ' +
    'perplexity groq electronhub chutes nanogpt deepseek aimlapi xai pollinations moonshot fireworks ' +
    'cometapi azure_openai zai siliconflow workers_ai minimax').split(' '));
const textSources = new Set(('ooba mancer vllm aphrodite tabby koboldcpp togetherai llamacpp ollama ' +
    'infermaticai dreamgen openrouter featherless huggingface generic').split(' '));
const fingerprint = value => sha256HexSync(JSON.stringify(value));

function endpoint(address) {
    if (!named(address) || /[?#\\\s{}]/u.test(address)) return '';
    try {
        const url = new URL(address);
        if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) return '';
        return url.origin;
    } catch { return ''; }
}

function result(identity, known, ...label) {
    return { binding: fingerprint(identity), known: !!known, hint: label.filter(Boolean).join(' · ') };
}

export function hostBinding(ctx, model) {
    const api = ctx.mainApi;
    if (ctx.aminPreview === true) return result(['preview', api, model], named(api));
    if (api === 'textgenerationwebui') {
        const settings = ctx.textCompletionSettings ?? {}, type = settings.type;
        const explicit = settings[type === 'ooba' ? 'custom_model' : type + '_model'];
        const selected = explicit || ctx.onlineStatus;
        let address;
        try { address = ctx.getTextGenServer?.(type) ?? settings.server_urls?.[type]; }
        catch { return result([api, type], false); }
        const origin = endpoint(address);
        return result([api, type, address, selected, explicit, settings.server_urls?.[type]],
            textSources.has(type) && origin && named(selected) &&
            (explicit || !/^(?:no_connection|connected|status check bypassed|已连接|已跳过状态检查)$/iu.test(selected.trim())),
            type, origin, selected);
    }
    if (api !== 'openai') return result([api], false);
    const s = ctx.chatCompletionSettings ?? {}, source = s.chat_completion_source;
    const field = source === 'makersuite' ? 'google_model' : source + '_model';
    const selected = model ?? s[field];
    const custom = source === 'custom', azure = source === 'azure_openai';
    const address = custom ? s.custom_url : azure ? s.azure_base_url : '';
    const origin = endpoint(address), proxy = endpoint(s.reverse_proxy);
    let provider;
    try { provider = custom ? ctx.customProviders?.active?.() : null; }
    catch { return result([api, source], false); }
    // Only the digest leaves this function. Do not copy full URLs, headers,
    // credentials or proxy configuration into application state or previews.
    const overrides = custom ? [s.custom_include_body, s.custom_exclude_body, s.custom_include_headers] : [];
    // TT keeps a distinct set of overrides for the custom Responses format.
    // Bind them to the request without exposing any of their contents.
    if (customResponses(s)) {
        const extra = s.additional_parameters_by_source?.custom_openai_responses;
        overrides.push(extra?.include_body ?? '', extra?.exclude_body ?? '', extra?.include_headers ?? '');
    }
    const identity = [api, source, selected, s[field], address, provider, s.reverse_proxy, s[source + '_endpoint'],
        s.vertexai_region, s.azure_deployment_name, s.azure_api_version, s.openrouter_providers,
        s.openrouter_allow_fallbacks, s.additional_parameters?.[source], overrides];
    if (customResponses(s)) identity.push(s.custom_api_format, !!s.custom_openai_responses_websocket);
    return result(identity, chatSources.has(source) && named(selected) &&
        (!(custom || azure) || origin) && (!s.reverse_proxy || proxy) &&
        (!azure || named(s.azure_deployment_name)) && !overrides.some(v => v != null && String(v).trim()) &&
        !Object.keys(s.additional_parameters?.[source] ?? {}).length,
        !model && selected, origin, proxy && '代理 ' + proxy);
}

export function profileBinding(ctx, raw) {
    const mapping = ctx.CONNECT_API_MAP?.[raw.api];
    const address = raw['api-url'], origin = endpoint(address);
    // A named proxy or a custom connection may resolve via hidden fallback
    // settings. Keep them available to manual actions only.
    const known = named(raw.model) && !raw.proxy && !Object.hasOwn(raw, 'custom-connection') &&
        !raw['additional-parameters'] && (
            mapping?.selected === 'textgenerationwebui' && textSources.has(mapping.type) && origin ||
            mapping?.selected === 'openai' && chatSources.has(mapping.source) &&
                !['custom', 'azure_openai'].includes(mapping.source) && !address);
    return result([mapping?.selected, mapping?.type, mapping?.source, address, raw.proxy, raw['secret-id'],
        raw['custom-connection'], raw['additional-parameters'], raw['openrouter-providers'], raw.instruct], known, origin);
}
