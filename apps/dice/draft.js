// A matching number, label or fragment is insufficient. Never interpret a
// quotation authored by the other party as the user's submitted roll.
export function exact(text, block) {
    if (typeof text !== 'string' || typeof block !== 'string' || !block) return false;
    return ('\n' + text.replaceAll('\r\n', '\n') + '\n').includes('\n' + block + '\n');
}

export function append(host, blocks, embedded = []) {
    if (!blocks.length || blocks.some(text => !text.trim() || /\{\{|\}\}|<%|\0/u.test(text))) {
        throw Error('追加内容为空或含可执行模板，请核对后手动填写。');
    }
    const before = host.input();
    if (new Set(blocks).size !== blocks.length || [...blocks, ...embedded].some(text => exact(before.value, text))) {
        throw Error('输入框中已有所选记录，请检查后再追加。');
    }
    const addition = blocks.join('\n\n');
    const after = before.value + (before.value && !before.value.endsWith('\n') ? '\n' : '') + addition;
    const result = host.setInput(after, before.token);
    return { before: before.value, after, token: result.token };
}

export function undoAppend(host, edit) {
    if (!edit || host.input().value !== edit.after) throw Error('输入框已改动，保留手动编辑。');
    host.setInput(edit.before, edit.token);
}

export function checkMessage(roll, text, rows, link) {
    const matches = rows.filter(row => row.isUser && exact(row.text, text));
    if (link) {
        const current = matches.find(row => row.floor === link.floor && row.candidate === link.candidate &&
            row.revision === link.revision);
        return current ? { label: '第 ' + link.floor + ' 楼 · 已核对', state: 'linked' } :
            { label: '原第 ' + link.floor + ' 楼有变化 · 保留固定记录', state: 'mismatch' };
    }
    if (!matches.length) return { label: '没有匹配的已发消息', state: 'none' };
    if (matches.length > 1) return { label: '多条消息含相同结果，未自动关联', state: 'ambiguous' };
    const { floor, candidate, revision } = matches[0];
    if (!Number.isSafeInteger(floor) || floor < 1 || typeof candidate !== 'string' || !revision) {
        return { label: '找到相同的已发文字，无法核对楼层', state: 'partial' };
    }
    return { state: 'available', label: '关联到第 ' + floor + ' 楼', link: { id: roll.id, floor, candidate, revision } };
}
