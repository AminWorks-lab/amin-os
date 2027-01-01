import {emotionText} from './emotions.js';
export const BASE_VOICE='一位二十多岁的年轻成年女性，声音清亮柔和，音高中等偏高，发声轻松自然。普通话清晰，咬字轻巧，像与熟悉的人面对面聊天。语速适中，句间停顿自然，尾音收束干净。整体亲切，带少许俏皮感，避免刻意挤压的尖细嗓音和夸张播音腔。';
/** Create a UUID without requiring the secure-context-only randomUUID API. */
export function uuid(cryptoSource = globalThis.crypto) {
    if (typeof cryptoSource?.randomUUID === 'function') return cryptoSource.randomUUID();
    if (typeof cryptoSource?.getRandomValues !== 'function') throw Error('当前环境缺少安全随机数接口，无法生成标识。');
    const bytes = new Uint8Array(16);
    cryptoSource.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export const cloudURLs = {
    'mimo-direct': 'https://api.xiaomimimo.com/v1/chat/completions',
    volcengine: 'https://openspeech.bytedance.com/api/v3/tts/unidirectional/sse',
};
export const isCloud = config => Object.hasOwn(cloudURLs, config.provider);

export function validateCloud(config) {
    const c = config.cloud ?? {};
    if (config.provider === 'mimo-direct' && !c.mimoKey?.trim()) throw Error('缺少 MiMo API Key');
    if (config.provider === 'volcengine' &&
        ![c.volcAppId, c.volcToken, c.speaker, c.resource].every(v => v?.trim()))
        throw Error('缺少火山凭据、音色或资源 ID');
}

// Build once so the preview and request share exactly the same content.
export function cloudRequest(part, config) {
    const c = config.cloud;
    const url = cloudURLs[config.provider];
    if (config.provider === 'mimo-direct') {
        const direction = (config.voicePrompt.trim() || BASE_VOICE) + '\n本次情绪与演绎：' + emotionText(part.emotion);
        return {
            url,
            headers: { Authorization: 'Bearer ' + c.mimoKey.trim() },
            body: {
                model: 'mimo-v2.5-tts-voicedesign',
                messages: [{ role: 'user', content: direction }, { role: 'assistant', content: part.text }],
                audio: { format: 'wav', optimize_text_preview: false }, stream: false,
            },
        };
    }
    const emotion = part.volcEmotion?.trim();
    return {
        url,
        headers: {
            'X-Api-App-Key': c.volcAppId.trim(),
            'X-Api-Access-Key': c.volcToken.trim(),
            'X-Api-Resource-Id': c.resource.trim(),
            'X-Api-Request-Id': uuid(),
        },
        body: {
            user: { uid: 'amin-os' },
            req_params: {
                text: part.text, speaker: c.speaker.trim(),
                audio_params: {
                    format: 'mp3', sample_rate: 24000, speech_rate: Math.round((part.speed - 1) * 100),
                    ...(emotion ? { emotion } : {}),
                },
                additions: JSON.stringify({ disable_markdown_filter: true }),
            },
        },
    };
}

export function decode(value) {
    if (typeof value !== 'string' || !value) throw Error('接口未返回音频');
    return Uint8Array.from(atob(value), c => c.charCodeAt(0));
}

export function parseVolc(text) {
    const audio = [];
    for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trim();
        if (!raw || raw === '[DONE]') continue;
        const event = JSON.parse(raw);
        if (![0, 20000000].includes(event.code ?? 0)) throw Error('火山合成失败');
        if (event.data) audio.push(decode(event.data));
    }
    if (!audio.length) throw Error('火山未返回音频');
    return new Blob(audio, { type: 'audio/mpeg' });
}
