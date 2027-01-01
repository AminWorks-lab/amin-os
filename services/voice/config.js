import { route } from './engine.js';

function text(value, fallback = '', max = 2000) {
    if (value == null) return fallback;
    if (typeof value !== 'string' || value.length > max) throw Error('语音字段过长或无效');
    return value.trim();
}

// Whitelist every public field. Never clone the host settings into UI state.
export function settingsView(config, source) {
    const provider = config?.provider ?? 'azuma';
    const profiles = {};
    for (const type of ['dialogue', 'narration']) {
        const profile = config?.profiles?.[type];
        profiles[type] = {
            emotion: text(profile?.emotion, '日常', 256) || '日常',
            volcEmotion: text(profile?.volcEmotion, '', 128),
        };
    }
    let url = provider === 'mimo' ? 'http://127.0.0.1:9884' : 'http://127.0.0.1:9883';
    if (config?.url) {
        try {
            const candidate = new URL(config.url);
            if (['https:', 'http:'].includes(candidate.protocol)) url = candidate.origin;
        } catch { /* keep safe default */ }
    }
    let configured = false;
    try { configured = Boolean(route(config)); } catch { /* incomplete host settings */ }
    return {
        provider, url, remote: config?.remote === true, profiles, configured, source,
        ratio: Number(config?.ratio ?? .5), seed: Number(config?.seed ?? 42),
        voicePrompt: text(config?.voicePrompt),
        cloud: {
            speaker: text(config?.cloud?.speaker, 'zh_female_vv_uranus_bigtts', 256),
            resource: text(config?.cloud?.resource, 'seed-tts-2.0', 256),
        },
    };
}

export function normalize(input) {
    if (!input?.provider) throw Error('请选择语音服务');
    const { configured, source, ...config } = settingsView(input, 'session');
    if (config.provider === 'mimo' || config.provider === 'azuma') {
        if (input.url != null) {
            let url;
            try { url = new URL(input.url); } catch { throw Error('服务地址无效'); }
            if (url.origin !== config.url || url.href !== config.url + '/')
                throw Error('请填写不带路径、查询参数或凭据的服务地址');
        }
        if (config.provider === 'azuma' &&
            (!Number.isSafeInteger(config.seed) || config.seed < 0 || config.seed > 4294967295))
            throw Error('种子须为 0 到 4294967295 的整数');
        if (config.provider === 'mimo') {
            if (![.5, .75].includes(config.ratio)) throw Error('请选择 0.5 或 0.75 的索引比例');
            if (config.remote) config.remoteKey = text(input.remoteKey);
        }
    }
    if (config.provider === 'mimo-direct') config.cloud.mimoKey = text(input.cloud?.mimoKey);
    if (config.provider === 'volcengine') {
        config.cloud.volcAppId = text(input.cloud?.volcAppId);
        config.cloud.volcToken = text(input.cloud?.volcToken);
    }
    route(config);
    return config;
}

export function safeSource(value) {
    const source = {};
    for (const key of ['floorIndex', 'messageId', 'candidateId', 'version']) {
        const v = value?.[key];
        if (Number.isSafeInteger(v) || (typeof v === 'string' && v.length <= 256)) source[key] = v;
    }
    return source;
}
