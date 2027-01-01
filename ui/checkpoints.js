import { checkpoints, inspectBackup, limits, modes, settings } from '../services/progress/checkpoints.js';

export function checkpointPanel(list, { add, button, state, view, date, save, recover, download }) {
    const panel = add(list, 'details', '', '', 'checkpoints');
    const heading = add(panel, 'summary');
    add(panel, 'p', 'muted', '从已保存版本自动列出。范围只影响本聊天的显示，不删除历史或命名存档。');
    const fields = add(panel, 'div', 'row');
    const config = settings(view.checkpoints?.());
    function select(label, name, items) {
        const control = add(fields, 'label', 'field', label);
        const choice = add(control, 'select', '', '', 'checkpoint-' + name);
        for (const [key, text] of items) add(choice, 'option', '', text).value = key;
        choice.value = String(config[name]);
        choice.onchange = render;
        return choice;
    }
    const mode = select('自动列出', 'mode', Object.entries(modes));
    const limit = select('展示范围', 'limit', limits.map(n => [String(n), '最近 ' + n + ' 条']));
    const selected = () => ({ mode: mode.value, limit: Number(limit.value) });
    if (view.setCheckpoints) button(fields, 'checkpoint-save', '记住本聊范围', () => save(selected()));
    const rows = add(panel, 'div', 'stack');
    const byVersion = new Map(state.versions.map(row => [row.version, row]));
    function render() {
        rows.replaceChildren();
        const items = checkpoints(state.versions, state.history, selected());
        heading.textContent = '自动检查点 · ' + items.length;
        if (!items.length) add(rows, 'p', 'muted', '该范围还没有可用的检查点。');
        for (const { version, origin, reason } of items) {
            const entry = byVersion.get(version);
            if (!entry) continue;
            const block = add(rows, 'div', 'row');
            const detail = add(block, 'div', 'field stretch');
            add(detail, 'span', '', reason + ' · 版本 ' + (version + 1) + ' · ' + entry.title);
            add(detail, 'span', 'muted', origin + ' · ' + date(entry.when));
            if (version === state.head) add(block, 'span', 'badge', '当前');
            else button(block, 'checkpoint-recover-' + version, '预览恢复', () => recover(version));
            if (view.exportVersion) button(block, 'checkpoint-export-' + version, '导出单档',
                () => download({ title: '检查点-' + (version + 1), version }), 'quiet');
        }
    }
    render();
}

export function backupPanel(list, { add, button, amount, restore, alive }) {
    const panel = add(list, 'details', '', '', 'backup-list');
    add(panel, 'summary', '', '核对本机备份');
    add(panel, 'p', 'muted', '只在本机读取你选择的文件，按修改时间从新到旧排列。每次最多 20 份，每份不超过 32 MiB。关闭列表即忘记文件。摘要相符后仍需逐份核对归属、内容和恢复范围。');
    const picker = add(panel, 'input', '', '', 'backup-picker');
    picker.type = 'file';
    picker.multiple = true;
    picker.accept = '.json,application/json';
    picker.setAttribute('aria-label', '选择本机进度备份');
    const results = add(panel, 'div', 'stack', '', 'backup-results');
    let sequence = 0;
    function clear() {
        sequence++;
        picker.value = '';
        results.replaceChildren();
    }
    panel.ontoggle = () => { if (!panel.open) clear(); };
    picker.onchange = async () => {
        const files = Array.from(picker.files ?? []);
        clear();
        if (files.length > 20) {
            add(results, 'p', 'notice error', '一次最多选择 20 份，本次未读取。');
            return;
        }
        const request = sequence;
        const active = () => alive() && request === sequence && panel.open;
        for (const [i, file] of files.sort((a, b) => b.lastModified - a.lastModified).entries()) {
            if (!active()) return;
            const block = add(results, 'section', 'panel stack');
            add(block, 'strong', '', file.name);
            add(block, 'span', 'muted', new Date(file.lastModified).toLocaleString('zh-CN') + ' · ' + amount(file.size));
            const detail = add(block, 'span', 'muted', '正在核对大小和摘要…');
            try {
                const info = await inspectBackup(file);
                if (!active()) return;
                detail.textContent = info.kind + ' · ' + info.apps + ' 个应用 · ' + info.pins + ' 份存档 · ' +
                    info.versions + ' 个版本 · 摘要 ' + info.digest;
                button(block, 'backup-open-' + i, '核对内容与恢复范围', () => active() && restore(file));
            } catch (error) {
                if (active()) detail.textContent = error.message;
            }
        }
    };
    return clear;
}
