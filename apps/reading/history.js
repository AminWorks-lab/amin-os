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
    return [floor, item.position && '第 ' + item.position + ' 段 / 共 ' + item.total + ' 段',
        messageId != null && '消息 ' + messageId, candidateId != null && '候选 ' + candidateId,
        version && '稿件 ' + version, item.temporary && '仅本次会话'].filter(Boolean).join(' · ');
}

export function mountHistory({ page, floor, voice, add, button, signal, run, active, stop, paged }) {
    if (!voice?.history) return;
    const doc = page.ownerDocument;
    // host/floors.js uses numeric swipe positions when no stable marker exists.
    const marked = typeof floor?.candidateId === 'string' && !!floor.candidateId.trim() &&
        typeof floor.messageId === 'string' && !!floor.messageId.trim();
    let candidateOnly = marked, batch;
    const details = add(page, paged ? 'div' : 'details', paged ? 'stack' : '', '', 'history');
    add(details, paged ? 'strong' : 'summary', '', marked ? '本条候选录音与本聊天音频库' : '本聊天的本机音频库');
    const layout = add(details, 'div', 'stack');
    if (marked) {
        const filters = add(layout, 'div', 'row');
        const candidate = button(filters, '本条候选', 'history-candidate', () => choose(true));
        const chat = button(filters, '本聊天', 'history-chat', () => choose(false));
        function indicate() {
            candidate.setAttribute('aria-pressed', String(candidateOnly));
            chat.setAttribute('aria-pressed', String(!candidateOnly));
            candidate.className = candidateOnly ? 'primary' : 'quiet';
            chat.className = candidateOnly ? 'quiet' : 'primary';
        }
        function choose(value) {
            candidateOnly = value;
            batch = undefined;
            indicate();
            limit = 15;
            show();
        }
        indicate();
    } else if (floor) {
        add(layout, 'small', 'muted', '本楼缺少稳定候选标识，显示本聊天的录音。');
    }
    add(layout, 'span', 'muted', '重听和下载只读取本机音频。重新生成会用当前语音服务和原段落参数，确认后另存一份。');
    const actions = add(layout, 'div', 'row');
    const search = add(actions, 'input', 'stretch', '', 'history-search');
    search.type = 'search';
    search.placeholder = '查文字、原楼层、候选、稿件或声线';
    search.setAttribute('aria-label', search.placeholder);
    const type = add(actions, 'select', '', '', 'history-type');
    type.setAttribute('aria-label', '录音分类');
    for (const [key, label] of [['all','全部分类'],['dialogue','只看对话'],['narration','只看旁白']]) {
        add(type, 'option', '', label).value = key;
    }
    type.value = 'all';
    type.onchange = () => { limit = 15; show(); };
    button(actions, '刷新', 'history-refresh', refresh);
    const reset = button(actions, '全部批次', 'history-reset', () => {
        batch = undefined;
        limit = 15;
        show();
    });
    reset.hidden = true;
    const receipt = add(layout, 'span', 'muted', '', 'history-status');
    receipt.setAttribute('role', 'status');
    const list = add(layout, 'div', 'stack');
    const more = button(layout, '显示更多', 'history-more', () => { limit += 15; show(); });
    let items = [], generation = 0, limit = 15, visible = false;
    function ensure() {
        signal.throwIfAborted();
        active();
    }
    async function refresh() {
        if (signal.aborted || !visible) return;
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
    function enter() {
        visible = true;
        refresh();
    }
    function leave() {
        visible = false;
        generation++;
        items = [];
        list.replaceChildren();
        if (paged) closeOther?.();
    }
    if (!paged) details.ontoggle = () => details.open ? enter() : leave();
    search.oninput = () => { limit = 15; show(); };
    function current() {
        if (signal.aborted) return false;
        if (!floor) return true;
        try { floor.assertActive(); return true; }
        catch {
            list.replaceChildren();
            more.hidden = true;
            receipt.textContent = '楼层已变化，请重新打开朗读。';
            return false;
        }
    }
    function show() {
        if (!current()) return;
        list.replaceChildren();
        const term = search.value?.trim().toLowerCase();
        reset.hidden = !batch;
        const found = items.filter(item => {
            if ((batch && item.batch !== batch) || (type.value !== 'all' && item.type !== type.value)) return false;
            if (candidateOnly && (item.source?.messageId !== floor.messageId ||
                item.source?.candidateId !== floor.candidateId)) return false;
            return !term || [describe(item), item.text, item.voiceName, PROVIDERS[item.provider], item.emotion]
                .join(' ').toLowerCase().includes(term);
        });
        if (batch) found.sort((a, b) => a.position - b.position);
        receipt.textContent = found.length ? (batch ? '本批按原稿顺序 · ' + found.length + ' 条录音' : '共 ' + found.length + ' 段') :
            term || batch || type.value !== 'all' ? '没有匹配的音频。' :
                candidateOnly ? '未找到本条候选的录音，可切换到「本聊天」查找。' :
                '还没有本机音频。浏览器本机朗读不生成文件。';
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
            button(row, '重听', 'replay-' + i, () => current() && run('replay', item.id));
            button(row, '下载', 'download-' + i, () => current() && download(item));
            if (!batch && item.batch && item.total > 1) button(row, '同批原序', 'batch-' + i, () => {
                batch = item.batch;
                search.value = '';
                type.value = 'all';
                limit = 15;
                show();
            });
            button(row, '重新生成', 'regenerate-' + i, () => current() && run('regenerate', item.id));
            button(row, '删除', 'remove-' + i, () => current() && remove(item));
        }
    }
    async function download(item) {
        try {
            const blob = await voice.download(item.id);
            ensure();
            const url = URL.createObjectURL(blob);
            try {
                const link = doc.createElement('a');
                link.href = url;
                const part = Number.isSafeInteger(item.position) ? '第' + String(item.position).padStart(3, '0') + '段-' : '';
                link.download = '朗读-' + part + Date.now() + (blob.type.includes('mpeg') ? '.mp3' : '.wav');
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
    const closeOther = mountOtherHistory({ page, voice, add, button, signal, run, active, stop });
    return { refresh, enter, leave };
}

function mountOtherHistory({ page, voice, add, button, signal, run, active, stop }) {
    if (!voice?.otherChats) return;
    const details = add(page, 'details', '', '', 'other-history');
    add(details, 'summary', '', '管理其他聊天的本机录音');
    const panel = add(details, 'div', 'stack panel');
    add(panel, 'span', 'muted', '仅限本账号在此浏览器保存的录音。单独授权后可选聊天重听或删除，关闭本栏即撤回访问。');
    const actions = add(panel, 'div', 'row');
    const grant = button(actions, '申请本次访问', 'other-grant', authorize);
    const close = button(actions, '结束访问', 'other-close', reset);
    close.hidden = true;
    const status = add(panel, 'div', 'muted', '', 'other-status');
    status.setAttribute('role', 'status');
    const content = add(panel, 'div', 'stack');
    let controller, current, serial = 0;
    function reset() {
        serial++;
        if (current) stop(current);
        current = undefined;
        controller?.abort();
        controller = undefined;
        voice.closeOther?.();
        content.replaceChildren();
        status.textContent = '';
        grant.hidden = false;
        close.hidden = true;
    }
    details.ontoggle = () => { if (!details.open && controller) reset(); };
    signal.addEventListener('abort', reset, { once: true });
    return () => {
        details.open = false;
        if (controller) reset();
    };
    function valid(stamp) {
        if (stamp !== serial || signal.aborted || !details.open) return false;
        active();
        return true;
    }
    async function authorize() {
        if (controller || !details.open) return;
        const stamp = ++serial;
        controller = new AbortController();
        grant.hidden = true;
        close.hidden = false;
        status.textContent = '等待单独授权…';
        try {
            const choices = await voice.otherChats({ signal: controller.signal });
            if (!valid(stamp)) return;
            if (!choices?.length) {
                reset();
                status.textContent = choices ? '其他聊天暂无可用录音。' : '未授权。';
                return;
            }
            status.textContent = '选择要查看的聊天。';
            const select = add(add(content, 'label', 'field', '其他聊天'), 'select', '', '', 'other-chat');
            add(select, 'option', '', '请选择').value = '';
            for (const choice of choices) add(select, 'option', '', choice.label).value = choice.id;
            const list = add(content, 'div', 'stack');
            select.onchange = async () => {
                const request = ++serial;
                list.replaceChildren();
                if (current) stop(current);
                current = undefined;
                if (!select.value) { status.textContent = '选择要查看的聊天。'; return; }
                status.textContent = '正在读取录音…';
                try {
                    const rows = await voice.otherHistory(select.value);
                    if (!valid(request)) return;
                    status.textContent = '共 ' + rows.length + ' 段录音。';
                    const search = add(list, 'input', '', '', 'other-search');
                    search.type = 'search';
                    search.placeholder = '筛选录音文字';
                    const cards = add(list, 'div', 'stack');
                    let limit = 15;
                    const more = button(list, '显示更多', 'other-more', () => { limit += 15; render(); });
                    function render() {
                        const matches = rows.filter(row => row.text.includes(search.value.trim()));
                        more.hidden = limit >= matches.length;
                        cards.replaceChildren();
                        for (const [i, item] of matches.slice(0, limit).entries()) {
                            const card = add(cards, 'div', 'panel stack');
                            add(card, 'div', 'muted', new Date(item.updatedAt).toLocaleString() + ' · ' + Math.ceil(item.size / 1024) + ' KB');
                            add(card, 'div', '', item.text);
                            const buttons = add(card, 'div', 'row');
                            button(buttons, '重听', 'other-replay-' + i, async () => {
                                if (!valid(request)) return;
                                current = item.id;
                                await run('replayOther', item.id);
                                if (current === item.id) current = undefined;
                            });
                            const remove = button(buttons, '删除', 'other-remove-' + i, async () => {
                                if (!valid(request) || remove.disabled) return;
                                remove.disabled = true;
                                try {
                                    if (current === item.id) stop(item.id);
                                    const deleted = await voice.removeOther(item.id);
                                    if (valid(request) && deleted) await select.onchange();
                                } catch {
                                    if (valid(request)) status.textContent = '删除未确认，请重新选择聊天。';
                                } finally { remove.disabled = false; }
                            }, 'danger-text');
                        }
                    }
                    search.oninput = () => { limit = 15; render(); };
                    render();
                } catch {
                    if (valid(request)) status.textContent = '无法读取此聊天的录音，请重新选择。';
                }
            };
        } catch {
            if (stamp !== serial || signal.aborted) return;
            reset();
            status.textContent = '未能打开其他聊天的录音库。';
        }
    }
}
