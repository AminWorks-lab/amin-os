import { asText, validate } from './model.js';

// Keep this read-only projection separate from the editor and its saved baseline.
export function mountFloorRecords({ root, add, floorRecords, floor, active, assertActive }) {
    const panel = add(root, 'details', 'panel', 'floor-records');
    add(panel, 'summary', '', '', '逐楼查看已存状态');
    const content = add(panel, 'div', 'stack');
    add(content, 'p', 'muted', '', '只读记录。翻楼不会恢复进度、改变当前草稿或影响生成选材。');
    const nav = add(content, 'div', 'row');
    const label = add(content, 'strong', '', 'record-label');
    const body = add(content, 'div', 'stack', 'record-body');
    let rows = [], at = -1, token = 0;
    const live = () => active() && !root.inert && panel.open;
    function action(title, key, run) {
        const el = add(nav, 'button', 'quiet', 'record-' + key, title);
        el.type = 'button';
        el.onclick = () => { if (live() && !el.disabled) return run(); };
        return el;
    }
    const previous = action('上一楼', 'previous', () => read(at - 1));
    const next = action('下一楼', 'next', () => read(at + 1));
    const latest = action('最新记录', 'latest', () => read(rows.length - 1));
    action('重新核对', 'reload', reload);
    function buttons() {
        previous.disabled = at <= 0;
        next.disabled = latest.disabled = at < 0 || at >= rows.length - 1;
    }
    function clear() {
        token++;
        floorRecords.clear?.();
        rows = [];
        at = -1;
        buttons();
        label.textContent = '';
        body.replaceChildren();
    }
    function fail(error) {
        clear();
        label.textContent = (error.message || '未能读取记录。') + ' 请重新核对。';
    }
    function reload() {
        clear();
        try {
            assertActive?.();
            rows = floorRecords.list();
            if (!rows.length) { label.textContent = '暂无可查看的楼层。'; return; }
            const index = rows.findIndex(row => row.index === floor?.index);
            return read(index < 0 ? rows.length - 1 : index);
        } catch (error) { fail(error); }
    }
    async function read(index) {
        const row = rows[index];
        if (!row) return;
        const ticket = ++token;
        at = index;
        buttons();
        body.replaceChildren();
        label.textContent = row.label + ' · 正在读取…';
        try {
            assertActive?.();
            const record = await floorRecords.read(row.key);
            if (!live() || token !== ticket) return;
            assertActive?.();
            record.verify();
            label.textContent = row.label;
            if (record.value === null) return add(body, 'p', 'muted', '', '此楼还没有已存状态。');
            validate(record.value);
            if (!record.value.groups.length) add(body, 'p', 'muted', '', '此楼保存了空面板。');
            for (const group of record.value.groups) {
                const card = add(body, 'section', 'panel stack');
                add(card, 'strong', '', '', group.title);
                for (const field of group.fields) add(card, 'div', 'status-copy', '', field.name + ' · ' + (asText(field) || '（空白）'));
            }
        } catch (error) { if (live() && token === ticket) fail(error); }
    }
    panel.ontoggle = () => live() ? reload() : clear();
    return () => {
        panel.ontoggle = null;
        clear();
    };
}
