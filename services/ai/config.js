import { ensure, object, packageId, uniqueId } from '../../core/guard.js';

const check = (ok, message) => ensure(ok, 'AI_CONFIG', message);
const text = (s, n = 200) => typeof s === 'string' && s.length <= n && !/[\r\n\0]/u.test(s);
const name = s => text(s, 60) && s.trim();
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const known = (o, keys) => object(o) && Object.keys(o).every(k => keys.includes(k));
export const modes = {
    current: '酒馆当前连接', quiet: '酒馆静默预设', profile: '指定酒馆连接',
    direct: '独立接口直连', relay: '独立接口经 TT 后台',
};
export const kinds = { text: '自定义文字', card: '角色卡', books: '世界书', map: '地图', chat: '最近聊天', request: '本次要求' };
export const independent = p => p.mode === 'direct' || p.mode === 'relay';
export const profile = (id = uniqueId()) => ({
    id, name: '酒馆默认', mode: 'current', base: '', model: '', connection: '',
    preset: 'basic', maxTokens: 1400, timeout: 120, parallel: false, stream: false, structured: false, params: {},
});
export const blank = () => ({
    version: 1, defaultId: 'host', profiles: [profile('host')], routes: [],
    presets: [{ id: 'basic', name: '原始要求', blocks: [{ type: 'request', role: 'user', enabled: true, text: '' }] }],
});

export function baseURL(value) {
    let url;
    try { url = new URL(value); } catch { /* report without echoing entered URLs */ }
    check(text(value, 1024) && !/[?#\\\s]/u.test(value) && url && !url.username && !url.password &&
        (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))),
        '请填写 HTTPS 接口根地址或本机回环地址，不能带凭据、查询参数或片段。');
    return url.href.replace(/\/+$/u, '').replace(/\/chat\/completions$/u, '');
}

// Only model options, never a second URL, header, credential, prompt or tool call.
export function parameters(value) {
    if (typeof value === 'string') {
        try { value = JSON.parse(value.trim() || '{}'); }
        catch { check(false, '请求参数需要有效的 JSON 对象。'); }
    }
    const allowed = {
        temperature: v => Number.isFinite(v) && v >= 0 && v <= 2,
        top_p: v => Number.isFinite(v) && v >= 0 && v <= 1,
        seed: v => Number.isSafeInteger(v),
        frequency_penalty: v => Number.isFinite(v) && Math.abs(v) <= 2,
        presence_penalty: v => Number.isFinite(v) && Math.abs(v) <= 2,
        reasoning_effort: v => ['minimal','low','medium','high'].includes(v),
        stop: v => text(v) || (Array.isArray(v) && v.length <= 4 && v.every(s => text(s))),
    };
    check(known(value, Object.keys(allowed)), '仅允许 temperature、top_p、seed、frequency_penalty、presence_penalty、reasoning_effort、stop。');
    const out = {};
    for (const [key, v] of Object.entries(value)) {
        if (v === null) continue;
        check(allowed[key](v), '参数 ' + key + ' 的值无效。');
        out[key] = structuredClone(v);
    }
    return out;
}
function named(items, label) {
    check(Array.isArray(items) && items.length && items.length <= 40, label + '需保留 1 至 40 项。');
    const ids = new Set();
    for (const item of items) {
        check(object(item) && name(item.name) && text(item.id, 100) && item.id.trim() && !ids.has(item.id),
            label + '名称或标识无效。');
        ids.add(item.id);
    }
    return ids;
}

export function readConfig(input) {
    if (input === null) return blank();
    check(known(input, Object.keys(blank())) && input.version === 1, 'AI 设置格式无法识别，请保留原记录。');
    const config = structuredClone(input);
    const presets = named(config.presets, '预设');
    for (const p of config.presets) {
        check(known(p, ['id','name','blocks']) && Array.isArray(p.blocks) && p.blocks.length <= 30, '每份预设最多 30 个消息块。');
        for (const b of p.blocks) {
            check(known(b, ['type','role','enabled','text']) && typeof b.type === 'string' && Object.hasOwn(kinds, b.type) &&
                ['user','system','assistant'].includes(b.role) && typeof b.enabled === 'boolean' &&
                typeof b.text === 'string' && b.text.length <= 12000, '消息块无效或文字超过 12000 字。');
        }
        const required = p.blocks.filter(b => b.type === 'request');
        check(required.length === 1 && required[0].enabled, '必须保留并启用唯一的“本次要求”。');
    }
    const profiles = named(config.profiles, '连接');
    for (const p of config.profiles) {
        check(known(p, Object.keys(profile('x'))) && typeof p.mode === 'string' && Object.hasOwn(modes, p.mode) &&
            text(p.base, 1024) && text(p.model) && text(p.connection, 500) && presets.has(p.preset), '连接参数或所选预设无效。');
        check(integer(p.maxTokens, 1, 131072) && integer(p.timeout, 1, 1800), '输出上限应为 1 至 131072，超时应为 1 至 1800 秒。');
        check([p.parallel,p.stream,p.structured].every(v => typeof v === 'boolean'), '任务选项无效。');
        if (independent(p)) {
            p.base = baseURL(p.base);
            p.model = p.model.trim();
            if (p.mode === 'relay') check(p.model, '请填写 TT 后台模型名称。');
        } else check(!p.base && !p.model, '酒馆连接不可携带独立地址和模型。');
        if (p.mode === 'profile') check(p.connection.trim(), '请选择酒馆连接配置。');
        p.params = parameters(p.params);
    }
    check(profiles.has(config.defaultId), '请选择本聊天的默认连接。');
    check(Array.isArray(config.routes) && config.routes.length <= 128, '应用分配列表无效。');
    const ids = new Set();
    for (const route of config.routes) {
        check(known(route, ['app','id']) && packageId(route.app) && profiles.has(route.id) && !ids.has(route.app),
            '请检查应用包名、重复分配和连接是否存在。');
        ids.add(route.app);
    }
    return config;
}

// Applications only supply the already approved material. No implicit host reads.
export function assemble(preset, prompt, materials = {}) {
    const messages = [], missing = [];
    for (const b of preset.blocks) {
        if (!b.enabled) continue;
        const content = b.type === 'request' ? prompt : b.type === 'text' ? b.text : materials?.[b.type];
        if (content == null || content === '') {
            if (b.type !== 'text') missing.push(kinds[b.type]);
            continue;
        }
        check(typeof content === 'string', '参考材料需为已经批准的文字。');
        messages.push({ role: b.role, content });
    }
    return { messages, missing };
}
