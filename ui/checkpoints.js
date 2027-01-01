import { checkpoints, inspectBackup, limits, modes, settings } from '../services/progress/checkpoints.js';
import { retentionChoices } from '../services/progress/model.js';

// Selection labels contain only the floor and candidate numbers. Never use
// message text, a speaker name or another chat's naming state for a quick save.
export function quickSaveTitle({ label, pins }, now = new Date()) {
    const two = n => String(n).padStart(2, '0');
    const stamp = (now.getMonth() + 1) + '月' + now.getDate() + '日 ' +
        [now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join(':');
    const base = label + ' · ' + stamp;
    const taken = new Set(pins.map(pin => pin.title));
    let title = base;
    for (let i = 2; taken.has(title); i++) title = base + ' (' + i + ')';
    return title;
}

export function checkpointPanel(list, { add, button, state, view, date, save, recover, download, protect, branch }) {
    const panel = add(list, 'details', '', '', 'checkpoints');
    const heading = add(panel, 'summary');
    const byVersion = new Map(state.versions.map(row => [row.version, row]));
    function showPoint(target, version, reason, origin, prefix) {
        const entry = byVersion.get(version);
        if (!entry) return;
        const block = add(target, 'div', 'row');
        const detail = add(block, 'div', 'field stretch');
        add(detail, 'span', '', reason + ' · 版本 ' + (version + 1) + ' · ' + entry.title);
        add(detail, 'span', 'muted', origin + ' · ' + date(entry.when));
        if (version === state.head) add(block, 'span', 'badge', '当前');
        else button(block, prefix + '-recover-' + version, '预览恢复', () => recover(version));
        if (view.exportVersion) button(block, prefix + '-export-' + version, '导出单档',
            () => download({ title: '检查点-' + (version + 1), version }), 'quiet');
        if (branch && state.history.versions[version]?.floor) button(block, prefix + '-branch-' + version,
            '从此处新开聊天分支', () => branch({ version }), 'quiet');
    }
    if (protect && state.autoPoints) {
        const form = add(panel, 'div', 'row');
        const wrap = add(form, 'label', 'field', '每次保存后自动记录');
        const keep = add(wrap, 'select', '', '', 'retention');
        for (const n of retentionChoices) add(keep, 'option', '', n ? '保留最近 ' + n + ' 次' : '关闭').value = String(n);
        keep.value = String(state.retention);
        button(form, 'retention-save', '应用保留数量', () =>
            protect('retention', { limit: Number(keep.value) })).disabled = !state.bytes;
        add(panel, 'p', 'muted', '首次保存后可调整。仅保留已提交的编辑和联合保存入口，不自动提交草稿。关闭或减少数量不删除历史、命名档或撤销记录。');
        const points = add(panel, 'details', 'stack', '', 'auto-points');
        add(points, 'summary', '', '自动保存记录 · ' + state.autoPoints.length);
        for (const v of state.autoPoints) showPoint(points, v, '保存', state.history.versions[v].origin, 'auto');
    }
    add(panel, 'p', 'muted', '下方按历史查找候选和恢复前版本。展示范围与自动保存记录的保留数量相互独立。');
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
    function render() {
        rows.replaceChildren();
        const items = checkpoints(state.versions, state.history, selected());
        heading.textContent = '自动检查点 · ' + (state.autoPoints?.length ?? items.length);
        if (!items.length) add(rows, 'p', 'muted', '该范围还没有可用的检查点。');
        for (const { version, origin, reason } of items) {
            showPoint(rows, version, reason, origin, 'checkpoint');
        }
    }
    render();
}

export function backupPanel(list, { add, button, amount, restore, alive, view, protect }) {
    if (view?.backups && protect) {
        const local = add(list, 'details', 'stack', '', 'recent');
        const backups = view.backups();
        add(local, 'summary', '', '近期本机备份 · ' + backups.length + ' / 3 · ' +
            amount(backups.reduce((n, row) => n + row.bytes, 0)));
        add(local, 'p', 'muted', '独立于当前剧情。清除站点数据会一并丢失，聊天同步不含本机备份。满 3 份后需手动删除，建议另存文件。');
        const tools = add(local, 'div', 'row');
        button(tools, 'recent-create', '新建完整备份', () => protect('create'));
        button(tools, 'recent-reset', '备份核验后清空本聊剧情', () => protect('reset'), 'quiet');
        for (const [i, row] of backups.entries()) {
            const box = add(local, 'div', 'panel stack');
            add(box, 'strong', '', new Date(row.when).toLocaleString('zh-CN') + ' · ' + amount(row.bytes));
            add(box, 'span', 'muted', row.owners.length + ' 个应用 · ' + row.pins + ' 份命名档 · ' + row.digest.slice(0, 12));
            const actions = add(box, 'div', 'row');
            const intent = action => protect(action, { id: row.id });
            button(actions, 'recent-restore-' + i, '核对剧情恢复范围', () => intent('restore'));
            if (row.owners.includes('amin.status')) button(actions, 'recent-status-' + i,
                '只导回状态栏', () => intent('status'));
            const note = add(box, 'span', 'muted');
            button(actions, 'recent-export-' + i, '导出备份', async () => {
                try {
                    const data = await view.protect('export', { id: row.id });
                    if (!alive()) return;
                    const file = new Blob([JSON.stringify(data)], { type: 'application/json' });
                    if (file.size > 32 * 1024 * 1024) throw Error('备份大于文件恢复上限，请分开导出命名档。');
                    const link = list.ownerDocument.createElement('a');
                    link.download = 'AminOS-剧情备份-' + row.when + '.json';
                    const url = link.href = URL.createObjectURL(file);
                    setTimeout(() => URL.revokeObjectURL(url), 10000);
                    link.click();
                    note.textContent = '已请求下载，请确认文件已保存。';
                } catch (error) { if (alive()) note.textContent = error.message; }
            }, 'quiet');
            button(actions, 'recent-delete-' + i, '删除这份备份', () => intent('delete'), 'quiet');
        }
    }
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
                if (info.status && protect) button(block, 'backup-status-' + i, '只导回状态栏',
                    () => active() && protect('status', { file }));
            } catch (error) {
                if (active()) detail.textContent = error.message;
            }
        }
    };
    return clear;
}
