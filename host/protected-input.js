import { ensure } from '../core/guard.js';

const linesOf = text => text.replaceAll('\r\n', '\n').split('\n');

// A registered block is a complete run of lines. A label, id, number or quoted
// fragment alone cannot make otherwise editable prose part of the fixed result.
function catalogue(rows) {
    ensure(Array.isArray(rows), 'INPUT_BLOCKS', '无法确认已登记的固定片段。');
    const heads = new Map(), ids = new Map(), texts = new Set();
    for (const row of rows) {
        if (typeof row?.text !== 'string' || !row.text.trim() || typeof row.id !== 'string' || !row.id.trim()) continue;
        const lines = linesOf(row.text);
        const text = lines.join('\n');
        ensure(!ids.has(row.id) || ids.get(row.id) === text, 'INPUT_BLOCKS', '固定片段编号冲突，请重新检查。');
        ids.set(row.id, text);
        if (texts.has(text)) continue;
        texts.add(text);
        if (!heads.has(lines[0])) heads.set(lines[0], []);
        heads.get(lines[0]).push({ id: row.id, text, lines });
    }
    for (const group of heads.values()) group.sort((a, b) => b.lines.length - a.lines.length);
    return heads;
}

function split(value, heads) {
    const lines = linesOf(value), body = [], seen = new Map();
    let lastEnd = -1;
    for (let i = 0; i < lines.length;) {
        const found = heads.get(lines[i])?.find(block => block.lines.every((line, j) => lines[i + j] === line));
        if (found) {
            // The dice editor separates adjacent blocks by one empty line.
            if (lastEnd >= 0 && i === lastEnd + 1 && lines[lastEnd] === '') body.pop();
            seen.set(found.id, found.text);
            i += found.lines.length;
            lastEnd = i;
        } else {
            body.push(lines[i++]);
        }
    }
    return { body: body.join('\n'), fixed: [...seen] };
}

function assemble(body, fixed) {
    if (!fixed.length) return body;
    const suffix = fixed.map(([, text]) => text).join('\n\n');
    return body + (body && !body.endsWith('\n') ? '\n' : '') + suffix;
}

// Only the writing application uses this wrapper. The owning application
// appends its own results through the underlying host access.
export function protectInput(access, blocks) {
    const tokens = new WeakMap();
    function snapshot(raw, heads, original) {
        const { body, fixed } = split(raw.value, heads);
        const token = {};
        tokens.set(token, {
            raw, fixed, original: original ?? { value: raw.value, body },
        });
        return { value: raw.value, body, token };
    }
    function input() {
        const raw = access.input();
        return snapshot(raw, catalogue(blocks()));
    }
    function setInput(text, token) {
        const prior = tokens.get(token);
        ensure(prior && typeof text === 'string', 'INPUT_CHANGED', '输入框凭据已失效，请重新读取。');
        const current = access.input();
        ensure(current.value === prior.raw.value, 'INPUT_CHANGED', '聊天输入框已经改动，已保留手动输入。');
        const heads = catalogue(blocks());
        const { fixed } = split(current.value, heads);
        ensure(JSON.stringify(fixed) === JSON.stringify(prior.fixed), 'INPUT_CHANGED', '固定片段已变化，请重新读取输入框。');
        const replacement = split(text, heads);
        const allowed = new Set(fixed.map(([id]) => id));
        ensure(replacement.fixed.every(([id]) => allowed.has(id)) &&
            (replacement.body === prior.original.body || !/^[ \t]*【骰子\s*·/mu.test(replacement.body)),
            'INPUT_BLOCKS', '写作不能新增或改动固定骰点，请在骰子应用中追加。');
        // Restoring the original body restores the exact placement of the
        // original blocks, including results embedded in action receipts.
        const value = replacement.body === prior.original.body ? prior.original.value :
            assemble(replacement.body, fixed);
        ensure(JSON.stringify(split(value, heads).fixed) === JSON.stringify(fixed),
            'INPUT_BLOCKS', '固定片段与正文边界冲突，请检查输入。');
        tokens.delete(token);
        return snapshot(access.setInput(value, prior.raw.token), heads, prior.original);
    }
    return Object.freeze({ input, setInput });
}
