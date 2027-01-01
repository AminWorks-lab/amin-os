const stamp = time => new Date(time).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

// Present one immutable snapshot. Interactive operations are still bound to
// the exact floor and go through the normal progress confirmation and write.
export function displayTurn(root, { floor, snapshot, signal, openApp, report, refresh }) {
    const add = (parent, tag, text, css = '', id) => {
        const node = root.ownerDocument.createElement(tag);
        if (text !== undefined) node.textContent = text;
        if (css) node.className = css;
        if (id) node.dataset.testid = 'turn-' + id;
        parent.append(node);
        return node;
    };
    const page = add(root, 'div', undefined, 'stack', 'view');
    const live = () => !signal.aborted && root.contains(page);
    let busy = false;
    const problem = add(page, 'p', '', 'notice error', 'error');
    problem.hidden = true;
    function failed(error) {
        if (!live()) return;
        problem.hidden = false;
        problem.textContent = error.message || '未完成操作，请重新核对。';
        if (['CONFLICT', 'EXPIRED', 'READ_ONLY'].includes(error.code)) {
            problem.textContent += ' 旧记录不会覆盖现有资料。请重新核对或前往存档与历史选择恢复点。';
        }
        problem.scrollIntoView?.({ block: 'nearest' });
    }
    function button(parent, id, title, fn, style = '') {
        const node = add(parent, 'button', title, style, id);
        node.type = 'button';
        node.onclick = async () => {
            if (!live() || busy || !page.contains(node)) return;
            busy = page.inert = true;
            try { await fn(); }
            catch (error) { failed(error); }
            finally { busy = page.inert = false; }
        };
    }
    add(page, 'h2', '第 ' + (floor.index + 1) + ' 楼' +
        (floor.candidateId && typeof floor.candidateId === 'number' ? ' · 候选 ' + floor.candidateId : ''));
    const { review, latest, names, versions, historyOwner } = snapshot;
    if (review) {
        const pane = add(page, 'section', undefined, 'stack panel', 'pending');
        add(pane, 'h3', '待核对 · ' + review.events.length + ' 件');
        add(pane, 'span', '以下提议尚未保存。切换候选、修改资料或撤权后需要重新核对。', 'muted');
        for (const event of review.events) {
            const group = add(pane, 'details');
            add(group, 'summary', event.reason);
            add(group, 'p', event.quote, 'muted');
            for (const line of event.descriptions) add(group, 'div', line, 'sub');
        }
        button(pane, 'review', '逐项核对或忽略', () => {
            floor.assertActive();
            return openApp(review.id, { action: 'review' });
        }, 'primary');
    }
    if (!versions?.length) return;
    const intro = add(page, 'section', undefined, 'stack panel');
    add(intro, 'strong', names.join('、'), '', 'owners');
    if (snapshot.hidden) add(intro, 'p', '本楼还有未在此显示的应用。这里只列出可见部分，整楼恢复请到「存档与历史」核对全部范围。', 'muted');
    add(intro, 'p', latest ? '这条候选的修改随候选保存。重生成沿用楼前进度，旧版资料可从存档与历史找回。' :
        '历史楼层只供核对。要在当前候选使用某个版本，请到存档与历史预览恢复范围。', 'muted');
    const bar = add(intro, 'div', undefined, 'row');
    async function apply(type) {
        if (await snapshot.apply(type, signal)) {
            report({ text: type === 'rewind' ? '已恢复楼前进度，聊天原文未变。' : '已撤销最后一次保存，聊天原文未变。' });
            if (live()) await refresh();
        }
    }
    if (snapshot.canUndo) button(bar, 'undo', '预览撤销最近一次', () => apply('undo'));
    if (snapshot.rewind && (!snapshot.canUndo || versions[0].before !== snapshot.base)) {
        button(bar, 'rewind', '预览撤销本楼全部变化', () => apply('rewind'), 'danger-text');
    }
    button(bar, 'refresh', '重新核对', refresh, 'quiet');
    add(page, 'h3', '保存记录 · ' + versions.length);
    const records = add(page, 'div', undefined, 'stack');
    let shown = 0;
    function more() {
        const end = Math.min(versions.length, shown + 10);
        for (; shown < end; shown++) {
            const item = versions[shown];
            const card = add(records, 'section', undefined, 'panel stack', 'record-' + item.version);
            add(card, 'strong', item.title);
            add(card, 'span', stamp(item.when) + ' · 版本 ' + (item.version + 1) + ' · ' + item.owners.join('、'), 'muted');
            for (const quote of item.quotes) add(card, 'div', '原文依据　' + quote, 'sub');
            const fold = add(card, 'details', undefined, '', 'compare-' + item.version);
            add(fold, 'summary', '查看这次变化');
            fold.ontoggle = () => {
                if (!live() || !fold.open || fold.childElementCount > 1) return;
                try {
                    const diff = item.compare();
                    const summary = add(fold, 'p', diff.preview, 'sub');
                    summary.style.whiteSpace = 'pre-wrap';
                    const detail = add(fold, 'details');
                    add(detail, 'summary', '完整前后内容');
                    const body = add(detail, 'div', diff.detail, 'sub');
                    body.style.whiteSpace = 'pre-wrap';
                } catch (error) { failed(error); }
            };
            const go = add(card, 'div', undefined, 'row');
            button(go, 'history-' + item.version, '在存档与历史中定位', () =>
                openApp(historyOwner, { historyVersion: item.version }), 'quiet');
            if (item.before >= 0) button(go, 'prior-' + item.version, '查看修改前版本', () =>
                openApp(historyOwner, { historyVersion: item.before }), 'quiet');
        }
        if (shown < versions.length) {
            const footer = add(records, 'div', undefined, 'row');
            button(footer, 'more', '显示更早记录', () => { footer.remove(); more(); });
        }
    }
    more();
}
