import { check } from './model.js';

// Only the active map editor owns this picker. The card and book selections
// never become part of the map value, view preferences or a template.
function createPicker({ options, page, el, field, button, row, note, draw, guard }) {
    const { host, sourcePicker } = options;
    let cards = [], loaded = false, revision = 0, opened = false, recent;
    const selected = new Map(), messages = new Set();
    function fresh() {
        const active = guard();
        return () => { active(); options.assertActive?.(); };
    }
    const redraw = () => { opened = true; draw(); };
    const books = sourcePicker?.({
        page, row, note, draw: redraw, fresh,
        el: (parent, tag, text, cls, id) => el(parent, tag, cls, text, id),
        input: (parent, id, label, value, change) => field(parent, label, id, value, change),
        button: (parent, id, label, fn) => button(parent, label, id, fn),
    });

    const readRecent = () => host.recent(30, options.floor?.index);
    function render(box, quantity) {
        const parent = el(box, 'details', 'mp-col', '', 'originals');
        parent.open = opened;
        parent.ontoggle = () => { if (page.contains(parent)) opened = parent.open; };
        el(parent, 'summary', '', '按需取材 · 角色卡、世界书、近期聊天');
        note(parent, '只读取你打开的来源。勾选的原文仅用于本次制图，不会自动写进地图或沿用到下次。');
        if (host.listSources) button(parent, loaded ? '重新读取并清空角色卡勾选' : '选角色卡原件', 'load-character', async () => {
            const active = fresh();
            active();
            const rows = await host.listSources('character');
            active();
            check(new Set(rows.map(r => r.id)).size === rows.length, '角色卡编号重复，无法核对。');
            cards = structuredClone(rows);
            loaded = true;
            selected.clear();
            revision++;
            redraw();
        });
        if (loaded && !cards.length) note(parent, '当前聊天没有可用的角色卡原文。');
        cards.forEach((item, index) => {
            const label = el(parent, 'label', 'mp-toggle');
            const tick = el(label, 'input', '', '', 'card-pick-' + index);
            tick.type = 'checkbox';
            tick.checked = selected.has(item.id);
            el(label, 'span', '', item.title + ' · ' + item.source);
            const detail = el(parent, 'details');
            el(detail, 'summary', '', '查看卡片原文 · ' + item.text.length + ' 字符');
            note(detail, item.text);
            tick.onchange = () => {
                if (!page.contains(tick)) return;
                try { fresh()(); } catch { return; }
                if (tick.checked) selected.set(item.id, item);
                else selected.delete(item.id);
                revision++;
            };
        });
        books?.render(parent);
        if (!host.recent) return;
        quantity.disabled = messages.size > 0;
        button(parent, recent ? '收起并取消逐条选择' : '逐条选近期聊天 · 最多 30 条', 'recent-pick', () => {
            fresh()();
            recent = recent ? undefined : structuredClone(readRecent());
            messages.clear();
            revision++;
            redraw();
        });
        if (!recent) return;
        note(parent, recent.length ? '勾选后只附上所选消息，取消上方的连续条数。' : '没有可选消息。');
        recent.forEach((message, index) => {
            const label = el(parent, 'label', 'mp-toggle');
            const tick = el(label, 'input', '', '', 'recent-' + index);
            tick.type = 'checkbox';
            tick.checked = messages.has(index);
            el(label, 'span', '', message.name + ' · ' + message.text.slice(0, 100) + (message.text.length > 100 ? '…' : ''));
            tick.onchange = () => {
                if (!page.contains(tick)) return;
                try { fresh()(); } catch { return; }
                if (tick.checked) {
                    messages.add(index);
                    quantity.value = '0';
                    quantity.onchange();
                } else messages.delete(index);
                quantity.disabled = messages.size > 0;
                revision++;
            };
        });
    }

    function capture() {
        const stamp = revision;
        const saved = [...selected.values()];
        const chat = recent?.filter((_, i) => messages.has(i)) ?? [];
        const book = books?.capture();
        const items = [...saved, ...(book?.bookEntries ?? [])].map(item => ({
            title: item.source + ' · ' + item.title, text: item.text,
        }));
        function assertActive() {
            check(stamp === revision, '制图取材已变化，请重新核对。');
            if (chat.length) {
                const live = readRecent();
                check(live.length === recent.length && [...messages].every(i => live[i].name === recent[i].name &&
                    live[i].text === recent[i].text && live[i].isUser === recent[i].isUser),
                    '勾选的聊天消息已变化，请重新选择。');
            }
            book?.assertActive();
        }
        async function verify(active) {
            if (saved.length) {
                const rows = await host.listSources('character', saved.map(item => item.id));
                active();
                for (const item of saved) {
                    const matches = rows.filter(row => row.id === item.id);
                    check(matches.length === 1 && ['title', 'source', 'text'].every(k => matches[0][k] === item[k]),
                        '角色卡原件或绑定已变化，请重新选择。');
                }
            }
            await book?.verify(active);
        }
        return { items, chat, assertActive, verify };
    }
    return { render, capture };
}

export function originalPanel(ui, quantity) {
    if (!ui.options.host?.listSources && !ui.options.host?.recent) return;
    const { ai } = ui;
    const box = ui.el(ui.side, 'div', 'mp-col');
    function render() {
        box.replaceChildren();
        (ai.originals ??= createPicker(ui)).render(box, quantity);
    }
    render();
    return {
        capture: () => ai.originals.capture(),
        begin() { box.inert = true; },
        // Keep the captured verifier alive through adoption, while separating
        // it from the next request (including after stop or tab changes).
        consume() { delete ai.originals; },
        finish() {
            box.inert = false;
            if (!ai.originals) render();
        },
    };
}
