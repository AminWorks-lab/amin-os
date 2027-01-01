// Every operation that uses candidate text goes through the originating batch's
// permission and freshness checks. Local style edits stay in this card only.
export function candidateCard(card, choice, index, {add, button, field, report},
    {authorize, fill, choose, speak, title, styleOnly}) {
    const doc = card.ownerDocument;
    const candidates = card.parentElement;
    let text = choice.text;
    function use(action) {
        if (!text.trim()) throw Error('请先填写文风结果或还原原始候选。');
        return authorize(action);
    }
    const target = button(card, '', 'fill-' + index, () => {
        const selection = target.getRootNode().getSelection?.() ?? doc.getSelection?.();
        if (dragged || (selection && !selection.isCollapsed && selection.rangeCount &&
            selection.getRangeAt(0).intersectsNode(target))) return;
        return use(() => fill(text));
    });
    let dragged = false, start;
    target.onkeydown = () => { dragged = false; };
    target.onpointerdown = event => { dragged = false; start = [event.clientX, event.clientY]; };
    target.onpointermove = event => {
        if (start && event.buttons === 1 &&
            Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 4) dragged = true;
    };
    Object.assign(target.style, { flexDirection: 'column', alignItems: 'stretch', textAlign: 'start',
        userSelect: 'text', webkitUserSelect: 'text', width: '100%' });
    add(target, 'strong', '', title || (styleOnly ? '文风 ' : '候选 ') + (index + 1));
    const copy = add(target, 'span', '', text);
    copy.style.whiteSpace = 'pre-wrap';
    copy.style.overflowWrap = 'anywhere';
    add(target, 'span', 'muted', '点击填入输入框');
    const row = add(card, 'div', 'row');
    button(row, '复制', 'copy-' + index, () => use(async () => {
        try {
            await doc.defaultView.navigator.clipboard.writeText(text);
            if (candidates.contains(card)) report('已复制本条候选。');
        } catch {
            if (!candidates.contains(card)) return;
            manual.parentElement.hidden = false;
            manual.focus();
            manual.select();
            report('剪贴板不可用，已选中本条正文，请手动复制。');
        }
    }), 'quiet');
    button(row, '用作草稿', 'choose-' + index, () => use(() => choose(text)));
    button(row, '朗读本条', 'speak-' + index, () => use(() => speak(text)), 'quiet');
    const manual = field(card, '手动复制', 'manual-copy-' + index, 2, text, '');
    manual.readOnly = true;
    manual.parentElement.hidden = true;
    if (styleOnly) {
        const box = add(card, 'div', 'stack');
        box.hidden = true;
        const edit = field(box, '微调本条 · 本批临时有效，点“用作草稿”可保留', 'edit-result-' + index, 3, text, '');
        edit.maxLength = 4000;
        edit.oninput = () => {
            text = edit.value;
            copy.textContent = text || '等待填写';
            manual.value = text;
            manual.parentElement.hidden = true;
        };
        const toggle = button(row, '微调', 'edit-' + index, () => {
            box.hidden = !box.hidden;
            toggle.textContent = box.hidden ? '微调' : '收起微调';
            if (!box.hidden) edit.focus();
        }, 'quiet');
        button(box, '还原原始候选', 'reset-result-' + index, () => {
            edit.value = choice.text;
            edit.oninput();
        }, 'quiet');
    }
}
