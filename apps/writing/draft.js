export function settingsOf(value = {}) {
    const pick = (key, choices) => choices.includes(value?.[key]) ? value[key] : choices[0];
    const text = key => typeof value?.[key] === 'string' ? value[key] : '';
    return {
        mode: pick('mode', ['reply', 'author']),
        count: pick('count', [3, 1, 2, 4, 5, 6]),
        length: pick('length', ['auto', 'short', 'medium', 'long']),
        perspective: pick('perspective', ['auto', 'first', 'second', 'third']),
        // Earlier drafts had one shared direction list. Seed the author copy only once.
        directionVersion: 1,
        directions: typeof value?.directions === 'string' ? value.directions : '自然回应\n追问细节\n提出建议\n换个角度',
        authorDirections: typeof value?.authorDirections === 'string' ? value.authorDirections :
            text('directions').trim() ? text('directions') : '推进主线\n揭示线索\n引入转折\n缓和节奏',
        replyRole: text('replyRole'),
        authorRole: text('authorRole'),
        replyRequest: text('replyRequest'),
        authorRequest: text('authorRequest'),
        form: pick('form', ['mixed', 'dialogue', 'action']),
        language: pick('language', ['follow', 'zh']),
        writingId: text('writingId'),
        contentId: text('contentId'),
        recentStyles: Array.isArray(value?.recentStyles) ? value.recentStyles.filter(id => typeof id === 'string').slice(0, 5) : [],
        subject: text('subject'),
        fill: pick('fill', ['replace', 'append']),
        depth: Number.isInteger(value?.depth) && value.depth > 0 && value.depth <= 40 ? value.depth : 8,
        recent: value?.recent !== false,
    };
}

export function readDraft(value) {
    if (value == null) value = { text: '' };
    if (typeof value.text !== 'string' ||
        (value.style !== undefined && typeof value.style !== 'string')) {
        throw new Error('无法读取这份草稿，原记录已保留。');
    }
    const settings = settingsOf(value.settings);
    if (value.settings?.directionVersion !== 1 && !settings.directions.trim()) {
        settings.directions = settingsOf().directions;
    }
    return { text: value.text, style: value.style ?? '', settings };
}

export function sameDraft(a, b) {
    return a.text === b.text && a.style === b.style && JSON.stringify(a.settings) === JSON.stringify(b.settings);
}

// Textarea selection offsets use UTF-16. A blank selection must never expose the full draft.
export function speechText({ value, selectionStart, selectionEnd }) {
    const selected = selectionEnd > selectionStart;
    const text = selected ? value.slice(selectionStart, selectionEnd) : value;
    if (!text.trim()) throw new Error(selected ? '选区中只有空白。' : '请先输入要朗读的内容。');
    return text;
}

// Keep the original input across successive choices. After manual edits start a new undo chain.
export function fillInput(host, text, mode, undo, confirm, expected) {
    if (!text.trim()) throw new Error('请先输入草稿。');
    const current = host.input();
    const switching = undo && current.value === undo.value;
    if (expected && current.value !== expected.value) throw new Error('聊天输入框已修改，请重新生成或用作草稿。');
    const original = switching ? undo.original : current.body ?? current.value;
    const next = mode === 'append' && original ? original + '\n' + text : text;
    if ((current.body ?? current.value) === next) return undo;
    if (!switching && (undo || (original && mode === 'replace')) &&
        !confirm(undo ? '聊天输入框已被修改。仍要按当前填入方式继续？' : '替换聊天输入框原有内容？不会自动发送。')) return undo;
    const result = host.setInput(next, switching ? undo.token : expected?.token ?? current.token);
    return { original, value: result.value, token: result.token };
}
