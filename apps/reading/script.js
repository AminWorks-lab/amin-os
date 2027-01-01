import { DEFAULT_QUOTES, quotePairs, sections, segments } from './speech.js';

// Only the two parsing preferences survive a view. Corrections and exclusions
// belong to this copy, never to the source message or another candidate.
export function mountScript({ page, floor, draft, add, button, edit, invalidate, preferences, signal }) {
    const source = add(page, 'label', 'field', floor ? '第 ' + (floor.index + 1) + ' 楼 · 只读' : '本聊天的朗读文本', 'source');
    const text = add(source, 'textarea', '', '', 'text');
    text.rows = 7;
    text.placeholder = floor ? '本楼没有可朗读的文字。' : '输入朗读文本。其他应用传入的文字不会改动本页。';
    text.value = floor ? floor.text : draft.text;
    text.readOnly = !!floor;
    if (floor) {
        const row = add(page, 'div', 'row');
        const correct = button(row, '临时校正朗读稿', 'correct', () => {
            correct.hidden = true;
            reset.hidden = text.readOnly = false;
            text.focus?.();
        });
        const reset = button(row, '恢复楼层原文', 'restore', () => {
            text.value = floor.text;
            text.readOnly = reset.hidden = true;
            correct.hidden = false;
            resetPreview();
        });
        reset.hidden = true;
        add(row, 'span', 'muted', '改动只在本窗口有效，聊天原文不变。');
    }
    const stored = preferences?.read();
    let version = stored?.version ?? 0, rules = stored?.value?.quotes ?? DEFAULT_QUOTES;
    try { quotePairs(rules); } catch { rules = DEFAULT_QUOTES; }
    const range = add(add(page, 'label', 'field', '朗读范围'), 'select', '', '', 'range');
    const ranges = { all: '全部', dialogue: '只读对话', narration: '只读旁白' };
    for (const [key, label] of Object.entries(ranges)) add(range, 'option', '', label).value = key;
    range.value = Object.hasOwn(ranges, stored?.value?.range) ? stored.value.range : 'all';
    const receipt = add(page, 'span', 'muted', '', 'preference-status');
    receipt.setAttribute('role', 'status');
    let saving = false, pending;
    async function remember() {
        if (!preferences || signal.aborted) return;
        pending = { range: range.value, quotes: rules };
        if (saving) return;
        saving = true;
        try {
            while (pending && !signal.aborted) {
                const value = pending;
                pending = undefined;
                const saved = await preferences.write(value, version);
                version = saved.version;
            }
            if (!signal.aborted) receipt.textContent = '已记住本聊天的范围与引号。';
        } catch {
            if (!signal.aborted) receipt.textContent = '范围与引号仅本次生效。请重新打开窗口核对保存版本。';
        } finally { saving = false; }
    }

    const details = add(page, 'details', '', '', 'segments');
    const summary = add(details, 'summary', '', '逐段选择与校正');
    const layout = add(details, 'div', 'stack panel');
    const custom = add(layout, 'details', '');
    add(custom, 'summary', '', '自定义对话引号');
    const quotes = add(add(custom, 'label', 'field', '每行一对，留空将全部识别为旁白'), 'textarea', '', '', 'quotes');
    quotes.rows = 4;
    quotes.maxLength = 256;
    quotes.value = rules;
    const controls = add(custom, 'div', 'row');
    button(controls, '应用并重新分段', 'apply-quotes', () => apply(quotes.value));
    button(controls, '恢复默认引号', 'reset-quotes', () => apply(DEFAULT_QUOTES));
    const error = add(custom, 'span', 'error', '', 'quote-error');
    function apply(value) {
        try { quotePairs(value); }
        catch (e) { error.textContent = e.message; return; }
        error.textContent = '';
        rules = quotes.value = value;
        resetPreview();
        remember();
    }
    const buttons = add(layout, 'div', 'row');
    button(buttons, '全选当前范围', 'select-all', () => setAll(true));
    button(buttons, '全部取消', 'select-none', () => setAll(false));
    button(buttons, '重置分段', 'reset-parts', resetPreview);
    add(layout, 'span', 'muted', '逐段改字和分类只影响本次朗读。修改上方全文或重新分段会清除这些改动。');
    const list = add(layout, 'div', 'stack');
    let preview;
    function parts() {
        return preview ??= sections(text.value, rules).map(part => ({ ...part, enabled: true }));
    }
    function included(part) { return range.value === 'all' || range.value === part.type; }
    function checked(part) { return included(part) && part.enabled && !!part.text.trim(); }
    function count() {
        const selected = parts().filter(checked);
        summary.textContent = '逐段选择与校正 · 已选 ' + selected.length + ' / ' + parts().length + ' 段';
    }
    function resetPreview() {
        invalidate();
        preview = undefined;
        if (details.open) showParts();
        else summary.textContent = '逐段选择与校正';
    }
    function setAll(value) {
        invalidate();
        for (const part of parts()) if (included(part)) part.enabled = value;
        showParts();
    }
    function showParts() {
        list.replaceChildren();
        parts().forEach((part, i) => {
            if (!included(part)) return;
            const card = add(list, 'div', 'stack');
            const row = add(card, 'div', 'row');
            const check = add(add(row, 'label', 'check', '第 ' + (i + 1) + ' 段'), 'input', '', '', 'part-' + i);
            check.type = 'checkbox';
            check.checked = part.enabled;
            check.onchange = () => { invalidate(); part.enabled = check.checked; count(); };
            const type = add(row, 'select', 'stretch', '', 'type-' + i);
            type.setAttribute('aria-label', '第 ' + (i + 1) + ' 段分类');
            add(type, 'option', '', '旁白').value = 'narration';
            add(type, 'option', '', '对话').value = 'dialogue';
            type.value = part.type;
            type.onchange = () => {
                invalidate();
                part.type = type.value;
                if (!included(part)) showParts();
                else count();
            };
            const copy = add(card, 'textarea', '', '', 'copy-' + i);
            copy.rows = 2;
            copy.setAttribute('aria-label', '第 ' + (i + 1) + ' 段内容');
            copy.value = part.text;
            copy.oninput = () => { invalidate(); part.text = copy.value; count(); };
        });
        if (!parts().some(included)) add(list, 'span', 'muted', '当前范围没有可朗读的段落。');
        count();
    }
    range.onchange = () => {
        invalidate();
        if (details.open) showParts();
        else count();
        remember();
    };
    details.ontoggle = () => { if (details.open) showParts(); };
    text.oninput = () => {
        if (signal.aborted || text.readOnly) return;
        if (!floor) edit('text', text.value);
        resetPreview();
    };
    return {
        selected: () => parts().filter(checked).flatMap(part =>
            segments(part.text).map(text => ({ type: part.type, text }))),
        restore() { text.value = draft.text; resetPreview(); },
    };
}
