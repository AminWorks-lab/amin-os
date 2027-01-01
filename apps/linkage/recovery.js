import { evaluate, selectedActions } from './analysis.js';

// A partial response is only useful at the boundary between complete events.
// Never complete an object, extract arbitrary inner JSON, or split its actions.
function readList(text) {
    if (typeof text !== 'string' || text.length > 120000) throw Error('原始结果为空或超过 120000 字符。');
    const header = /^[\t\n\r ]*\{[\t\n\r ]*"events"[\t\n\r ]*:[\t\n\r ]*\[/u.exec(text);
    if (!header) throw Error('只接受以 {"events":[ 开头的分析结果。');
    const events = [];
    let cursor = header[0].length;
    const space = () => { while (cursor < text.length && /[\t\n\r ]/u.test(text[cursor])) cursor++; };
    const incomplete = () => ({ events, incomplete: true });
    while (true) {
        space();
        if (cursor === text.length) return incomplete();
        if (text[cursor] === ']') {
            cursor++;
            space();
            if (cursor === text.length) return incomplete();
            if (text[cursor++] !== '}') throw Error('结果含有 events 以外的内容，请先手动核对。');
            space();
            if (cursor !== text.length) throw Error('完整结果后还有内容，不能自动选择其中一段。');
            return { events, incomplete: false };
        }
        if (events.length >= 40) throw Error('本批超过 40 个事件，请先拆分后核对。');
        if (events.length) {
            if (text[cursor++] !== ',') throw Error('无法区分相邻事件，请先核对分隔符。');
            space();
            if (cursor === text.length) return incomplete();
        }
        const start = cursor;
        if (text[start] !== '{') throw Error('第 ' + (events.length+1) + ' 个事件的起点不明确，请先手动修正。');
        const stack = [];
        let quoted = false;
        do {
            if (cursor >= text.length) return incomplete();
            const c = text[cursor++];
            if (quoted) {
                if (c === '\\') cursor++;
                else if (c === '"') quoted = false;
            } else if (c === '"') quoted = true;
            else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
            else if ((c === '}' || c === ']') && stack.pop() !== c) throw Error('嵌套符号不匹配，请先核对原始结果。');
            if (stack.length > 30) throw Error('事件嵌套过深，请先核对原始结果。');
        } while (stack.length);
        try { events.push(JSON.parse(text.slice(start,cursor))); }
        catch { throw Error('第 ' + (events.length + 1) + ' 个事件不是有效的 JSON，请先手动修正。'); }
    }
}

export function recoverEvents(text, source, fields, tx) {
    tx.assertActive();
    const { events: list, incomplete } = readList(text);
    const notes = [], events = [], originals = new Map();
    for (const [i, row] of list.entries()) {
        try {
            const [event] = evaluate(JSON.stringify({ events: [row] }), source, fields, tx);
            event.selected = false;
            event.originalIndex = i + 1;
            events.push(event);
            originals.set(event,row);
        } catch (error) {
            if (['EXPIRED','CONFLICT','UNAVAILABLE'].includes(error.code)) throw error;
            tx.assertActive();
            notes.push('第 ' + (i + 1) + ' 个事件整项跳过 · ' + error.message.replace(/^第 1 个事件 · /u,''));
        }
    }
    if (incomplete) notes.push('结果末尾不完整，只取回完整结束的事件。');
    if (!events.length) throw Error('没有可独立核对的完整事件。' + (notes[0] ?? ''));
    events.sort((a,b) => a.at - b.at);
    return {
        events, notes,
        // Reparse the exact selected set through the ordinary batch validator.
        // In particular, independently valid edits may charge one transaction
        // twice, overdraw a shared account or update the same field twice.
        selected() {
            const rows = events.filter(event => event.selected).map(event => originals.get(event));
            return selectedActions(evaluate(JSON.stringify({ events: rows }),source,fields,tx));
        },
    };
}
