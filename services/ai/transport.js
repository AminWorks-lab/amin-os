import { checkLive, ensure, failure, object } from '../../core/guard.js';

function checkResponse(response) {
    if (!response.ok) throw failure('HTTP', '模型接口返回 HTTP ' + response.status + '。请核对连接和访问权限，未自动重试。');
    ensure(!response.headers?.get('content-type')?.includes('text/html'), 'FORMAT', '接口返回网页，请核对 API 地址和访问权限。');
}
async function json(response) {
    try { return await response.json(); }
    catch (error) {
        if (error instanceof SyntaxError) throw failure('FORMAT', '接口返回的内容不是有效 JSON。');
        throw failure('INTERRUPTED', '接收中断，服务可能已计费。未应用结果。');
    }
}
function finished(choice) {
    ensure(choice && ['stop','end_turn',null,undefined].includes(choice.finish_reason),
        'TRUNCATED', '输出被截断、被过滤或未完成，未应用结果。');
}
async function streamText(response, signal) {
    const reader = response.body.getReader(), decode = new TextDecoder();
    const cancel = () => reader.cancel().catch(() => {});
    signal.addEventListener('abort', cancel, { once: true });
    let buffer = '', result = '';
    try {
        while (true) {
            checkLive(signal);
            const { value, done } = await reader.read();
            checkLive(signal);
            buffer += decode.decode(value, { stream: !done });
            ensure(buffer.length <= 4000000, 'LIMIT', '流式单段响应过长。');
            const lines = buffer.split(/\r?\n/u);
            buffer = done ? '' : lines.pop();
            for (const line of lines) {
                if (!line.startsWith('data:')) continue;
                const raw = line.slice(5).trim();
                if (raw === '[DONE]') return result;
                if (!raw) continue;
                const chunk = JSON.parse(raw);
                ensure(!chunk?.error && !String(chunk?.id).startsWith('tauritavern-error'), 'STREAM', '接口在生成中报告失败。');
                const choice = chunk.choices?.[0];
                if (!choice && chunk.usage) continue;
                finished(choice);
                result += choice.delta?.content ?? '';
                ensure(result.length <= 1000000, 'LIMIT', '生成结果过长。');
            }
            if (done) throw failure('INTERRUPTED', '未收到流式结束标记，未应用部分结果。');
        }
    } finally {
        signal.removeEventListener('abort', cancel);
        cancel();
    }
}

const headers = key => key ? { Authorization: 'Bearer ' + key } : {};
const direct = { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };
export async function listModels(send, base, key, signal) {
    const response = await send(base + '/models', { ...direct, headers: headers(key), signal });
    checkResponse(response);
    const payload = await json(response);
    ensure(Array.isArray(payload?.data), 'FORMAT', '接口未返回模型列表。');
    return [...new Set(payload.data.map(item => item?.id)
        .filter(id => typeof id === 'string' && id.trim() && id.length <= 200 && !/[\r\n\0]/u.test(id)))].slice(0, 2000);
}

export function requestBody(p, messages, schema) {
    const body = { model: p.model, messages, max_tokens: p.maxTokens, stream: p.stream, ...p.params };
    if (p.structured) {
        if (schema) {
            ensure(/^[a-zA-Z0-9_-]{1,64}$/u.test(schema.name) && object(schema.schema), 'FORMAT', '提供的结构化输出要求无效。');
            body.response_format = { type: 'json_schema', json_schema: { name: schema.name, schema: structuredClone(schema.schema), strict: false } };
        } else body.response_format = { type: 'json_object' };
    }
    return body;
}

export async function independentRequest(send, profile, body, key, signal, requireStream = false) {
    checkLive(signal);
    const relay = profile.mode === 'relay';
    const auth = headers(key);
    const { model, messages, stream, ...rest } = body;
    // TT's route expects a custom source, explicit headers and additional body options.
    const data = relay ? {
        chat_completion_source: 'custom', custom_api_format: 'openai_compat', custom_url: profile.base,
        type: 'quiet', model, messages, stream, max_tokens: profile.maxTokens,
        custom_include_headers: auth, custom_include_body: rest,
    } : body;
    const response = await send(relay ? '/api/backends/chat-completions/generate' : profile.base + '/chat/completions', {
        ...direct, method: 'POST', headers: { 'Content-Type': 'application/json', ...(relay ? {} : auth) },
        body: JSON.stringify(data), signal,
    });
    checkLive(signal);
    if (relay && !response.ok) throw failure('HTTP','TT 后台返回 HTTP '+response.status+
        '。请核对宿主地址许可、独立密钥及模型权限。未改道直连或重试。');
    checkResponse(response);
    const sse = response.headers?.get('content-type')?.includes('text/event-stream');
    if (sse) {
        ensure(stream, 'FORMAT', '接口意外返回事件流，未应用结果。');
        return streamText(response, signal);
    }
    ensure(!requireStream,'FORMAT','未收到事件流，不能确认流式支持。');
    const payload = await json(response);
    checkLive(signal);
    ensure(!payload?.error && !String(payload?.id).startsWith('tauritavern-error'), 'FORMAT',
        relay ? 'TT 后台报告失败，请核对地址许可和模型设置。没有回退直连。' : '接口返回错误，未应用结果。');
    const choice = payload?.choices?.[0];
    finished(choice);
    const content = choice.message?.content;
    return Array.isArray(content) ? content.filter(x => x.type === 'text').map(x => x.text).join('') : content;
}
