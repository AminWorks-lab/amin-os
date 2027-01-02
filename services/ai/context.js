import { checkLive, ensure, untilAborted } from '../../core/guard.js';

// Only the current raw connection uses the tokenizer and the window exposed
// by the active chat. A named profile may point to an entirely different model.
export function requestWindow(ctx, p) {
    if (p.mode !== 'current') return null;
    const value = ctx.mainApi === 'openai' ? ctx.chatCompletionSettings?.openai_max_context : ctx.maxContext;
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// Each generation has a fresh window. The host counter can use a backend,
// so only count the approved, fully assembled request after verification.
// An unavailable counter is not evidence of overflow. Never trim the input.
export async function checkWindow(ctx, text, total, output, signal, waitMs = 3000) {
    checkLive(signal);
    if (!total) return false;
    const available = total - output;
    ensure(available > 0, 'PROMPT_SIZE', '当前连接的上下文共 ' + total +
        ' token，已被输出上限占满。请调低此连接的输出上限，或核对酒馆上下文设置。');
    if (typeof ctx.getTokenCountAsync !== 'function') return false;
    let count, timer;
    try {
        const timeout = new Promise(resolve => { timer = setTimeout(resolve, waitMs); });
        count = await untilAborted(Promise.race([timeout, ctx.getTokenCountAsync(text)]), signal);
    } catch { checkLive(signal); }
    finally { clearTimeout(timer); }
    checkLive(signal);
    if (Number.isSafeInteger(count) && count > 0) {
        ensure(count <= available, 'PROMPT_SIZE', '酒馆估算本次输入 ' + count +
            ' token，另预留输出 ' + output + '，超过当前连接的 ' + total +
            ' token 上下文。未生成或删减资料。请调整本次选材、输出上限或酒馆上下文设置。');
    }
    return true;
}
