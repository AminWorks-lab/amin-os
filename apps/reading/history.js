import { PROVIDERS } from './service.js';

// A label for comparing versions of the selected script, never a lookup key.
// Playback and deletion always use the exact archive id selected by the user.
export function sourceFor(floor, selected) {
    const script = JSON.stringify(selected.map(({ text, type }) => [type, text]));
    let tag = 2166136261;
    for (let i = 0; i < script.length; i++) tag = Math.imul(tag ^ script.charCodeAt(i), 16777619);
    const source = { version: script.length + '-' + (tag >>> 0).toString(36) };
    if (floor) {
        source.floorIndex = floor.index;
        if (floor.messageId != null) source.messageId = floor.messageId;
        if (floor.candidateId != null) source.candidateId = floor.candidateId;
    }
    return source;
}

function describe(item) {
    const { floorIndex, messageId, candidateId, version } = item.source ?? {};
    const floor = Number.isInteger(floorIndex) ? '原第 ' + (floorIndex + 1) + ' 楼' : '独立朗读';
    return [floor, messageId != null && '消息 ' + messageId, candidateId != null && '候选 ' + candidateId,
        version && '稿件 ' + version, item.temporary && '仅本次会话'].filter(Boolean).join(' · ');
}

export function mountHistory({ page, voice, add, button, signal, run, active, stop }) {
    if (!voice?.history) return;
    const doc = page.ownerDocument;
    const details = add(page, 'details', '', '', 'history');
    add(details, 'summary', '', '本聊天的本机音频库');
    const layout = add(details, 'div', 'stack');
    add(layout, 'span', 'muted', '重听和下载只读取本机音频。重新生成会用当前语音服务和原段落参数，确认后另存一份。');
    const actions = add(layout, 'div', 'row');
    const search = add(actions, 'input', 'stretch', '', 'history-search');
    search.type = 'search';
    search.placeholder = '查文字、原楼层、候选或稿件';
    search.setAttribute('aria-label', search.placeholder);
    button(actions, '刷新', 'history-refresh', refresh);
    const receipt = add(layout, 'span', 'muted', '', 'history-status');
    receipt.setAttribute('role', 'status');
    const list = add(layout, 'div', 'stack');
    const more = button(layout, '显示更多', 'history-more', () => { limit += 15; show(); });
    let items = [], generation = 0, limit = 15;
    function ensure() {
        signal.throwIfAborted();
        active();
    }
    async function refresh() {
        if (signal.aborted || !details.open) return;
        const token = ++generation;
        receipt.textContent = '正在读取音频库…';
        try {
            const rows = await voice.history();
            if (token !== generation) return;
            ensure();
            items = rows;
            show();
        } catch {
            if (token === generation && !signal.aborted) receipt.textContent = '本机音频库读取失败，请重试。';
        }
    }
    details.ontoggle = () => {
        if (details.open) refresh();
        else { generation++; items = []; list.replaceChildren(); }
    };
    search.oninput = () => { limit = 15; show(); };
    function show() {
        list.replaceChildren();
        const term = search.value?.trim().toLowerCase();
        const found = term ? items.filter(item => (describe(item) + ' ' + item.text).toLowerCase().includes(term)) : items;
        receipt.textContent = found.length ? '共 ' + found.length + ' 段' :
            term ? '没有匹配的音频。' : '还没有本机音频。浏览器本机朗读不生成文件。';
        more.hidden = found.length <= limit;
        for (const [i, item] of found.slice(0, limit).entries()) {
            const card = add(list, 'div', 'stack panel');
            add(card, 'strong', '', describe(item));
            add(card, 'div', '', item.text);
            add(card, 'span', 'muted', [
                new Date(item.updatedAt).toLocaleString(), Math.ceil(item.size / 1024) + ' KB',
                item.voiceName || PROVIDERS[item.provider], item.type === 'dialogue' ? '对话' : '旁白',
                item.emotion, item.speed + '×', '音量 ' + Math.round(item.volume * 100) + '%',
                '停顿 ' + (item.pauseMs || 0) + ' 毫秒',
            ].filter(Boolean).join(' · '));
            const row = add(card, 'div', 'row');
            button(row, '重听', 'replay-' + i, () => run('replay', item.id));
            button(row, '下载', 'download-' + i, () => download(item.id));
            button(row, '重新生成', 'regenerate-' + i, () => run('regenerate', item.id));
            button(row, '删除', 'remove-' + i, () => remove(item));
        }
    }
    async function download(id) {
        try {
            const blob = await voice.download(id);
            ensure();
            const url = URL.createObjectURL(blob);
            try {
                const link = doc.createElement('a');
                link.href = url;
                link.download = '朗读-' + Date.now() + (blob.type.includes('mpeg') ? '.mp3' : '.wav');
                link.click();
                receipt.textContent = '已请求下载，请查看浏览器下载记录。';
            } finally { setTimeout(() => URL.revokeObjectURL(url), 10000).unref?.(); }
        } catch { if (!signal.aborted) receipt.textContent = '无法下载此音频，请刷新后重试。'; }
    }
    async function remove(item) {
        if (!doc.defaultView.confirm('从本机删除这段音频？无法撤销。\n' + item.text.slice(0, 80))) return;
        try {
            ensure();
            stop(item.id);
            await voice.remove(item.id);
            ensure();
            await refresh();
        } catch { if (!signal.aborted) receipt.textContent = '删除未确认，请刷新音频库核对。'; }
    }
    return refresh;
}
