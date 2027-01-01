// Preserve the approved text, preferring sentence boundaries over hard cuts.
export function segments(text, limit = 180) {
    if (typeof text !== 'string' || !text.trim()) throw Error('请输入要朗读的文字。');
    if (!Number.isInteger(limit) || limit < 2) throw RangeError('分段长度过短。');
    const parts = [];
    for (const line of text.split(/\r?\n/)) {
        for (let start = 0; start < line.length;) {
            let end = Math.min(start + limit, line.length);
            if (end < line.length) {
                const head = line.slice(start, end);
                const cut = chars => Math.max(...Array.from(chars, c => head.lastIndexOf(c)));
                const sentence = cut('。！？；!?;.');
                const boundary = sentence >= limit / 3 ? sentence : cut('，、, ');
                if (boundary >= limit / 3) end = start + boundary + 1;
                if (/[\uD800-\uDBFF]/.test(line[end - 1])) end--;
            }
            const part = line.slice(start, end).trim();
            if (part) parts.push(part);
            start = end;
        }
    }
    return parts;
}

export const DEFAULT_QUOTES = '“”\n「」\n『』\n""';
export function quotePairs(rules = DEFAULT_QUOTES) {
    const pairs = new Map();
    if (typeof rules !== 'string' || rules.length > 256) throw Error('引号规则不能超过 256 个字符。');
    for (const row of rules.split(/\r?\n/)) {
        if (!row.trim()) continue;
        const symbols = [...row.trim()];
        if (symbols.length !== 2 || /\s/u.test(symbols.join(''))) throw Error('每行填写一对引号，例如 “”。');
        if (pairs.has(symbols[0])) throw Error('同一个左引号只能使用一次。');
        pairs.set(symbols[0], symbols[1]);
    }
    return pairs;
}

// Match nested quotation marks in one pass. An unclosed quote stays narration.
export function sections(text, rules) {
    if (typeof text !== 'string' || !text.trim()) return [];
    const pairs = quotePairs(rules);
    const stack = [], spans = [];
    let i = 0;
    for (const c of text) {
        if (stack.at(-1)?.end === c) {
            const { start, count } = stack.pop();
            spans.length = count;
            spans.push([start, i + c.length]);
        } else if (pairs.has(c)) stack.push({ start: i, end: pairs.get(c), count: spans.length });
        i += c.length;
    }
    const parts = [];
    function append(type, content) {
        if (content.trim()) for (const part of segments(content)) parts.push({ type, text: part });
    }
    let cursor = 0;
    for (const [start, end] of spans) {
        append('narration', text.slice(cursor, start));
        append('dialogue', text.slice(start, end));
        cursor = end;
    }
    append('narration', text.slice(cursor));
    return parts;
}

export function plan(parts, settings) {
    return parts.map(({ type, text }) => type === 'dialogue' ? {
        type, text, speed: settings.dialogueRate ?? settings.rate ?? 1,
        volume: settings.dialogueVolume ?? settings.volume ?? 1, pauseMs: settings.dialoguePauseMs ?? 0,
    } : {
        type, text, speed: settings.rate ?? 1, volume: settings.volume ?? 1, pauseMs: settings.pauseMs ?? 0,
    });
}

export function createPlayer({ speechSynthesis: synth, SpeechSynthesisUtterance: Utterance }, update) {
    let job;
    function voices() {
        if (!synth || !Utterance) return [];
        try { return synth.getVoices().filter(v => v.localService === true); }
        catch { return []; }
    }
    function choose(uri) {
        if (!synth || !Utterance) throw Error('此浏览器不支持语音合成。');
        const local = voices();
        if (!local.length) throw Error('未检测到可确认的本机声音。请安装系统语音包后刷新。');
        if (!uri) return local.find(v => /^zh\b/i.test(v.lang)) || local.find(v => v.default) || local[0];
        const selected = local.find(v => v.voiceURI === uri);
        if (!selected) throw Error('所选本机声音不可用，请重新选择。');
        return selected;
    }

    function report(message) {
        update({ active: !!job, linked: !!job?.linked, paused: !!job?.paused, message });
    }
    function progress() {
        report(`${job.linked ? '联动' : '本页'} · ${job.paused ? '已暂停' : '朗读中'} · 第 ${job.index + 1} / ${job.parts.length} 段`);
    }
    function stop(message = '已停止', cancel = true, error) {
        if (!job) return;
        const previous = job;
        job = undefined;
        clearTimeout(previous.timer);
        previous.signal?.removeEventListener('abort', previous.abort);
        if (previous.item) {
            previous.item.onend = previous.item.onerror = null;
        }
        if (cancel && previous.item) synth.cancel();
        if (previous.paused && synth.paused) synth.resume();
        previous.finished?.(error);
        report(message);
    }
    function next(current) {
        if (job !== current || current.paused) return;
        try { current.validate?.(); }
        catch {
            const error = Error(current.linked ? '本次联动已失效，朗读已停止。' : '原楼层已变化，请重新打开。');
            stop(error.message, true, error);
            if (!current.index) throw error;
            return;
        }
        try {
            const voice = choose(current.uri);
            const part = current.parts[current.index];
            const item = new Utterance(part.text);
            item.voice = voice;
            item.lang = voice.lang;
            item.rate = part.speed;
            // Service playback can amplify quiet recordings. Web Speech
            // accepts 0–1 only, including automatic linked playback.
            item.volume = Math.min(1, part.volume);
            current.item = item;
            item.onend = () => {
                if (job !== current || current.item !== item) return;
                item.onend = item.onerror = null;
                current.item = null;
                if (++current.index === current.parts.length) stop('朗读完成', false);
                else if (part.pauseMs) current.timer = setTimeout(() => next(current), part.pauseMs);
                else if (!current.paused) next(current);
            };
            item.onerror = () => {
                if (job !== current || current.item !== item) return;
                const error = Error('本机朗读失败，请检查系统语音包和浏览器播放权限。');
                stop(error.message, false, error);
            };
            synth.speak(item);
            if (job === current) progress();
        } catch {
            const error = Error('无法使用所选本机声音，请刷新声音列表后重试。');
            stop(error.message, true, error);
            if (!current.index) throw error;
        }
    }
    function play(text, settings, signal, finished, validate) {
        if (signal?.aborted) throw Error('本次朗读已取消。');
        const parts = plan(Array.isArray(text) ? text : sections(text), settings);
        if (!parts.length) throw Error('请先输入文字或选择要朗读的段落。');
        const uri = choose(settings.voice).voiceURI;
        // Web Speech pause/cancel affect the entire page. Don't claim an occupied queue.
        if (!job && (synth.speaking || synth.pending || synth.paused)) throw Error('浏览器语音队列正忙，请稍后重试。');
        stop();
        const current = job = { parts, uri, validate, index: 0, signal, finished, linked: !!finished, paused: false };
        current.abort = () => { if (job === current) stop(); };
        signal?.addEventListener('abort', current.abort, { once: true });
        next(current);
    }
    function toggle() {
        if (!job) return;
        job.paused = !job.paused;
        if (job.paused) {
            clearTimeout(job.timer);
            if (job.item) synth.pause();
        }
        else {
            if (synth.paused || job.item) synth.resume();
            if (job && !job.item) next(job);
        }
        if (job) progress();
    }
    return { play, stop, toggle, voices, choose };
}
