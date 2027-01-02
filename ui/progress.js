import { branchFile, filterHistory } from '../services/progress/history.js';
import { backupPanel, checkpointPanel, quickSaveTitle } from './checkpoints.js';
import { branchAction } from './branch.js';
import { pages } from './pages.js';
import { sha256HexSync } from '../services/progress/digest.js';

function elements(root) {
    const doc = root.ownerDocument;
    function add(parent, tag, css, text, id) {
        const node = doc.createElement(tag);
        if (css) node.className = css;
        if (text) node.textContent = text;
        if (id) node.dataset.testid = 'progress-' + id;
        parent.append(node);
        return node;
    }
    function button(parent, id, title, click, css) {
        const node = add(parent, 'button', css, title, id);
        node.type = 'button';
        node.onclick = () => {
            if (!node.disabled && root.contains(node)) void click();
        };
        return node;
    }
    return { add, button };
}

export function mountUnavailable(root, { error, remedy, retry, signal }) {
    const { add, button } = elements(root);
    const page = add(root, 'div', 'panel stack');
    const transient = ['UNSETTLED', 'GENERATING', 'COLD'].includes(error.code);
    add(page, 'h3', '', transient ? '等待消息就绪' : '进度暂不可编辑');
    const note = add(page, 'div', 'notice' + (transient ? '' : ' error'), error.message, 'blocked');
    note.setAttribute('role', 'status');
    let busy = false;
    async function attempt(fix) {
        if (busy || signal.aborted) return;
        busy = page.inert = true;
        try {
            if (fix && !await remedy()) return;
            if (!signal.aborted) await retry();
        } catch (issue) {
            if (!signal.aborted) note.textContent = issue.message;
        } finally { busy = page.inert = false; }
    }
    if (remedy) button(page, 'remedy', error.code === 'COLD' ? '补齐候选' : '区分同文候选',
        () => attempt(true), 'primary');
    button(page, 'retry', '重新核对', () => attempt(false));
    add(page, 'p', 'muted', '录入和读档已暂停。写作、朗读和普通聊天仍可使用。');
    return () => page.remove();
}

const date = value => new Date(value).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

const amount = n => n < 1024 ? n + ' B' : n < 1024 * 1024
    ? (n / 1024).toFixed(1) + ' KiB' : (n / (1024 * 1024)).toFixed(2) + ' MiB';

// The data page has no application mount, which also makes recovery possible
// after uninstalling the last application that could open a save.
export function mountRecovery(root, { view, report, alive, current }) {
    const { add, button } = elements(root);
    let busy = false;
    async function run(task) {
        if (busy || !alive()) return;
        busy = true;
        root.inert = true;
        try {
            const text = await task();
            if (text && current()) report({ text });
        } catch (error) {
            if (current()) report({ error: true, text: error.message });
        } finally {
            busy = false;
            root.inert = false;
        }
    }
    return backupPanel(root, { add, button, amount, view, alive,
        restore: file => run(() => view.restoreProgress(file)),
        protect: (action, options) => run(() => view.protect(action, options)),
    });
}

export function mountWorkspace(root, { view, mountEditor, signal, confirm, host, newId, name,
    preferences, references, batch, floor, prompt, focusId, historyVersion, historyOnly = false, reopen,
    pageMemory = new Map() }) {
    const { add, button } = elements(root);
    const page = add(root, 'div', 'stack');
    const top = add(page, 'div', 'progress-header');
    const row = add(top, 'div', 'row progress-meta');
    const origin = add(row, 'strong', 'stretch', '', 'source');
    const badge = add(row, 'span', 'badge', '', 'state');
    const tools = add(top, 'div', 'row progress-tools');
    const message = add(top, 'div', 'notice', '', 'notice');
    message.setAttribute('role', 'status');
    const updates = add(top, 'div', 'row notice', '', 'newer');
    updates.hidden = true;
    add(updates, 'span', 'stretch', view.refreshForChecks
        ? '进度有更新。只新增了检定时，可在原表单重读检定。重开会重置临时表单。'
        : '进度有更新。重开会保留暂存的编辑，临时表单将重置。');
    button(updates, 'reopen', '读取新进度', async () => {
        if (working || closed || signal.aborted || updates.hidden) return;
        working = true;
        refresh();
        try { await reopen(); }
        catch (error) { notice(error.message || '无法读取新进度。', true); }
        finally { working = false; refresh(); }
    }, 'quiet');
    const history = add(top, 'details', 'progress-records', '', 'history');
    if (historyOnly) history.open = true;
    let clearBackups;
    const heading = add(history, 'summary', '', '存档与历史');
    history.ontoggle = () => {
        if (!history.open) clearBackups?.();
        if (!closed && state?.pins) historyLabel();
    };
    function historyLabel() {
        const title = '存档与历史' + (state.pins.length ? ' · ' + state.pins.length + ' 份存档' : '');
        heading.title = title;
        heading.textContent = history.open || pane || historyOnly ? title : '存档';
        heading.setAttribute('aria-label', title);
    }
    const list = add(history, 'div', 'stack');
    const editor = add(page, 'div', 'progress-editor');
    let state, value, dirty, working = false, release, input, pageSize = 12, generation = 0, closed = false;
    const filter = Number.isSafeInteger(historyVersion) && historyVersion >= 0 ?
        { version: String(historyVersion + 1) } : {};
    const save = button(tools, 'save', '保存修改', () => submit('edit'), 'primary');
    save.setAttribute('aria-label', '保存' + name + '修改');
    const undo = button(tools, 'undo', '撤销', () => submit('undo'), 'quiet');
    undo.title = '撤销上次进度修改';
    undo.setAttribute('aria-label', undo.title);
    const discard = button(tools, 'discard', '放弃编辑', () => submit('discard'), 'quiet');
    let toggle, pane, syncPrompt;
    if (prompt) {
        const label = () => view.effectMode?.() === 'legacy' ? '旧版提醒已开' :
            prompt.enabled() ? '正文提示已开' : '开启正文提示';
        const explain = syncPrompt = () => {
            toggle.textContent = label();
            toggle.title = prompt.enabled() ? '关闭本应用的正文提示' : '开启本应用的正文提示';
            toggle.setAttribute('aria-label', toggle.title);
            toggle.setAttribute('aria-pressed', String(prompt.enabled()));
        };
        toggle = button(tools, 'prompt', label(), async () => {
            try {
                view.check();
                toggle.disabled = true;
                const enabled = !prompt.enabled();
                if (await prompt.configure(enabled, signal)) {
                    explain();
                    release?.promptChanged?.();
                    notice(enabled ? '已允许把符合条件的已存记录用于本聊天正文。' : '已关闭本应用的正文提示。');
                }
            } catch (error) { notice(error.message, true); }
            finally { toggle.disabled = false; }
        }, 'quiet');
        explain();
    }
    function notice(text = '', problem = false) {
        if (signal.aborted || closed) return;
        message.classList.toggle('error', problem);
        message.textContent = text;
    }
    function refresh() {
        if (signal.aborted || closed) return;
        const { readOnly, head, own, changedElsewhere } = state;
        const version = head >= 0 ? '版本 ' + (head + 1) : '';
        origin.textContent = state.label;
        badge.textContent = readOnly ? '历史 · 只读' : working ? '处理中…' :
            dirty ? changedElsewhere ? '保存版本有变化' : '未保存' :
            own ? '已保存 · ' + version : head >= 0 ? '继承 · ' + version : '尚无记录';
        history.hidden = readOnly;
        row.hidden = !!pane && !pane.info && (pane.display || !dirty);
        tools.hidden = readOnly || (!!pane && !pane.edit && (pane.display || !dirty));
        pane?.showDraft?.(dirty);
        top.classList.toggle('progress-quiet', row.hidden && tools.hidden);
        save.disabled = working || !dirty;
        save.hidden = historyOnly || !dirty;
        discard.hidden = !dirty;
        undo.hidden = dirty || !state.canUndo;
        editor.inert = list.inert = tools.inert = working;
    }
    function change(next) {
        if (signal.aborted || working || state.readOnly) return;
        value = next;
        dirty = JSON.stringify(next) !== JSON.stringify(state.saved);
        // Store the baseline reference as well as the edited content. A save
        // from another tab must not silently turn an old draft into a new edit.
        view.keep(dirty ? { value: structuredClone(next), ref: state.changedElsewhere ? state.originalRef : state.ref } : null);
        if (!dirty) state.changedElsewhere = false;
        notice();
        refresh();
    }
    async function download(pin, branch = false, copy = false) {
        if (working || signal.aborted || closed) return;
        try {
            view.check();
            if (branch || copy) {
                const epoch = generation;
                const ok = await confirm(copy ? { title: '复制“' + pin.title + '”的存档文本？',
                    description: '剪贴板会包含聊天归属、备注、已保存进度和资料副本原文基线。设备可能同步剪贴板，请只粘贴到可信位置。可保存为 UTF-8 JSON 文件后收纳。',
                    accept: '复制存档文本' } : { title: '导出“' + pin.title + '”的分支副本？',
                    description: '文件包含已保存的进度及角色、世界资料副本和原文基线。可在同账号同角色或同群组的另一段聊天中，通过数据页手动收纳。不会新建聊天或同步后续修改。',
                    accept: '导出分支副本' });
                if (ok !== true || signal.aborted || closed || working || epoch !== generation) return;
                view.check();
            }
            const output = Number.isInteger(pin?.version) && !pin.id ? view.exportVersion(pin.version) :
                branch ? branchFile(view.exportPoint(pin.id)) :
                pin ? view.exportPoint(pin.id) : view.exportAll();
            const json = JSON.stringify(output);
            const data = new Blob([json], { type: 'application/json' });
            if (data.size > 32 * 1024 * 1024) throw Error('文件超过恢复上限，未导出。请分别导出命名存档。');
            if (copy) {
                try { await root.ownerDocument.defaultView.navigator.clipboard.writeText(json); }
                catch { throw Error('无法写入剪贴板，请用「导出此存档」保存 JSON 文件。'); }
                notice('已复制单份存档文本，请妥善保管。');
                return;
            }
            const link = root.ownerDocument.createElement('a');
            link.download = 'AminOS-' + (branch ? '分支副本-' : '') + (pin ? '存档-' + pin.title.replace(/[^\p{L}\p{N}_-]/gu, '_') : '全部进度') +
                '-' + new Date().toISOString().slice(0, 10) + '.json';
            link.href = URL.createObjectURL(data);
            const url = link.href;
            setTimeout(() => URL.revokeObjectURL(url), 10000);
            link.click();
            notice('已请求下载，请核对文件。可在“数据”页选择文件' + (pin ? '收纳此存档。' : '恢复进度。'));
        } catch (error) { notice(error.message, true); }
    }
    function records() {
        clearBackups?.();
        const branch = branchAction({ view, notice, blocked: () => working || dirty || closed || signal.aborted });
        const protect = view.protect && ((action, options) => submit('protect', { action, options }));
        list.replaceChildren();
        historyLabel();
        const line = add(list, 'div', 'row');
        input = add(line, 'input', 'stretch', '', 'name');
        input.type = 'text';
        input.maxLength = 60;
        input.value = '';
        input.placeholder = '留空按楼层和时间命名';
        input.setAttribute('aria-label', '存档名称');
        function noteField(parent, id, text = '') {
            const node = add(parent, 'textarea', '', '', id);
            node.maxLength = 500;
            node.rows = 2;
            node.value = text;
            node.placeholder = '存档备注（可选，最多 500 字）';
            node.setAttribute('aria-label', '存档备注');
            return node;
        }
        const note = noteField(list, 'note');
        const create = button(line, 'pin', '快速存档', () => submit('pin', {
            title: input.value.trim() || quickSaveTitle(state), note: note.value ?? '',
        }), 'primary');
        input.oninput = () => {
            const named = !!input.value.trim();
            create.textContent = named ? '新建存档' : '快速存档';
            create.disabled = !named && state.head < 0;
            if (create.disabled) input.placeholder = '还没有已保存的进度，可命名保存空白';
        };
        input.oninput();
        add(list, 'p', 'muted', '存档包含本聊天已保存的进度' +
            (state.names.length ? '（' + state.names.join('、') + '）' : '') +
            '。备注按纯文本保存，随存档导出，不生成链接或自动摘录聊天原文。读取前可以核对差异，聊天正文和应用授权保持原样。');
        if (state.history) {
            const usage = add(list, 'details', '');
            add(usage, 'summary', '', '备份与容量 · ' + amount(state.bytes) + ' / 12 MiB', 'usage');
            for (const item of state.history.usage) add(usage, 'p', 'muted', item.name + ' · ' + amount(item.bytes));
            add(usage, 'p', 'muted', '总量含索引与历史。删除名称不会删除版本。导出仅含已保存进度，不含聊天原文、授权或普通应用资料。');
            if (state.bytes && view.exportAll) button(usage, 'export', '备份全部候选与历史', () => download());
            if (state.bytes > 0.85 * 12 * 1024 * 1024) add(list, 'p', 'notice error', '进度空间接近上限，请先导出备份。');
            const epoch = generation;
            if (view.restoreFile) clearBackups = backupPanel(list, { add, button, amount, view, protect,
                alive: () => generation === epoch && !signal.aborted && !closed,
                restore: file => submit('restoreFile', { file }) });
            checkpointPanel(list, { add, button, state, view, date, download, protect, branch,
                save: config => submit('checkpoints', { config }),
                recover: version => submit('recover', { version }) });
        }
        for (const [i, pin] of state.pins.entries()) {
            const card = add(list, 'section', 'panel stack');
            add(card, 'strong', '', pin.title, 'title-' + i);
            add(card, 'span', 'muted', date(pin.when) + ' · ' + (pin.version < 0 ? '初始空白' : '版本 ' + (pin.version + 1)));
            add(card, 'div', 'sub pin-summary', pin.summary);
            if (pin.note) add(card, 'p', 'sub', pin.note, 'saved-note-' + i);
            const edit = add(card, 'details', '');
            add(edit, 'summary', '', pin.note ? '修改备注' : '添加备注');
            const revised = noteField(edit, 'edit-note-' + i, pin.note);
            button(edit, 'update-note-' + i, '保存备注', () => submit('annotate', { pin: pin.id, note: revised.value }));
            const origin = state.history?.pins[pin.id];
            if (origin) add(card, 'span', 'muted', origin);
            const controls = add(card, 'div', 'row');
            button(controls, 'load-' + i, '预览并读取', () => submit('load', { pin: pin.id }));
            if (view.exportPoint) button(controls, 'export-' + i, '导出此存档', () => download(pin));
            if (view.exportPoint) button(controls, 'copy-' + i, '复制存档文本', () => download(pin, false, true), 'quiet');
            if (view.exportPoint) button(controls, 'branch-' + i, '导出分支副本', () => download(pin, true), 'quiet');
            if (branch) button(controls, 'fork-' + i, '从此处新开分支', () => branch(pin), 'quiet');
            button(controls, 'delete-' + i, '删除名称', () => submit('unpin', { pin: pin.id }), 'quiet');
        }
        if (!state.versions.length) return;
        const versions = add(list, 'details', '');
        if (filter.version) history.open = versions.open = true;
        add(versions, 'summary', '', '查看所有候选的保存记录 · ' + state.versions.length, 'versions');
        const fields = add(versions, 'details', '');
        add(fields, 'summary', '', '按候选、消息、发言人、应用或日期定位', 'filters');
        fields.open = Object.values(filter).some(Boolean);
        const filterBox = add(fields, 'div', 'stack');
        const total = add(versions, 'p', 'muted', '', 'results');
        const navigation = add(versions, 'div', 'row');
        const entries = add(versions, 'div', 'stack');
        let offset = 0;
        function field(label, key, type, options) {
            const wrap = add(filterBox, 'label', 'field', label);
            const e = add(wrap, options ? 'select' : 'input', '', '', 'filter-' + key);
            if (options) {
                add(e, 'option', '', '全部').value = '';
                for (const [value, title] of options) add(e, 'option', '', title).value = value;
            } else {
                e.type = type;
                if (type === 'text') e.inputMode = 'numeric';
            }
            e.value = filter[key] ?? '';
            const update = () => { filter[key] = e.value.trim(); offset = 0; pageSize = 12; show(); };
            e.oninput = e.onchange = update;
        }
        if (state.history) {
            add(filterBox, 'p', 'muted', '消息序号从 1 开始，不计系统消息。来源号区分同一位置保存的不同候选和修订，不随酒馆候选排序变化。');
            const sources = Object.entries(state.history.sources);
            if (sources.length > 100) {
                if (filter.source === 'here') { filter.source = ''; filter.range = 'here'; }
                field('候选范围', 'range', '', [['here', '仅本处']]);
                field('来源号', 'source', 'text');
            } else field('候选与来源', 'source', '', [['here', '仅本处'], ...sources]);
            field('修改涉及的应用', 'owner', '', state.names.map(n => [n, n]));
            if (state.history.visible) {
                const speakers = new Set(state.history.versions.map(item => item.speaker).filter(Boolean));
                if (filter.speaker && !speakers.has(filter.speaker)) delete filter.speaker;
                field('当前路径上的发言人', 'speaker', '', [...speakers].map(s => [s,s]));
                field('当前路径上的酒馆楼层', 'floor', 'text');
            }
            field('消息序号', 'depth', 'text');
            field('定位版本号', 'version', 'text');
            field('保存日期', 'date', 'date');
            button(filterBox, 'reset', '清空筛选', () => {
                for (const key of Object.keys(filter)) delete filter[key];
                for (const item of filterBox.querySelectorAll('input,select')) item.value = '';
                offset = 0;
                pageSize = 12;
                show();
            }, 'quiet');
        }
        function show() {
            entries.replaceChildren();
            navigation.replaceChildren();
            const filtered = filterHistory(state.versions, state.history, filter);
            total.textContent = filtered.length ? '符合条件的记录 · ' + filtered.length + ' · 从新到旧，第 ' +
                (offset + 1) + ' 条起' : '没有符合条件的记录';
            function move(id, title, index) {
                const control = button(navigation, id, title, () => { offset = index; pageSize = 12; show(); });
                control.disabled = index < 0 || index >= filtered.length || index === offset;
            }
            move('previous', '上一条（较早）', offset + 1);
            move('next', '下一条（较新）', offset - 1);
            move('latest', '最新', 0);
            if (!historyOnly) button(navigation, 'back-editor', '返回当前编辑', () => {
                history.open = false;
                if (pane?.resume) pane.resume();
                else heading.focus?.();
            }, 'quiet');
            for (const row of filtered.slice(offset, offset + pageSize)) {
                const block = add(entries, 'div', 'row');
                const detail = add(block, 'div', 'field stretch');
                add(detail, 'span', '', '版本 ' + (row.version + 1) + ' · ' + row.title);
                const info = state.history?.versions[row.version];
                if (info) add(detail, 'span', 'muted', info.origin + (info.speaker ? ' · ' + info.speaker : '') +
                    (info.owners.length ? ' · ' + info.owners.join('、') : ''));
                if (info?.quotes?.length) {
                    const proof = add(detail, 'details', 'stack', '', 'proof-' + row.version);
                    add(proof, 'summary', '', '核对本楼依据 · ' + info.quotes.length + ' 条');
                    for (const quote of info.quotes) add(proof, 'div', 'muted', quote);
                }
                add(detail, 'span', 'muted', date(row.when) + (row.here ? ' · 本处' : ' · 其他来源'));
                if (row.version === state.head) add(block, 'span', 'badge', '当前');
                else button(block, 'recover-' + row.version, '预览恢复', () => submit('recover', { version: row.version }));
            }
            if (offset + pageSize < filtered.length) button(entries, 'more', '查看更多', () => { pageSize += 12; show(); }, 'quiet');
        }
        show();
    }
    function draw() {
        const epoch = ++generation;
        updates.hidden = true;
        const live = () => !closed && !signal.aborted && epoch === generation;
        release?.();
        state = view.read();
        dirty = !!state.draft;
        value = structuredClone(state.draft ?? state.saved);
        if (!state.readOnly) records();
        pane = undefined;
        editor.replaceChildren();
        release = mountEditor(editor, { value, saved: structuredClone(state.saved), signal, host, newId,
            pages: (parent, options) => pages(parent, options, pageMemory),
            // A value-first app may put the shared actions alongside its own
            // history and preferences. The workspace still owns their lifetime.
            workspace: !historyOnly && historyVersion === undefined && ((archive, settings) => {
                if (!state.readOnly) {
                    archive.append(history);
                    if (toggle) settings.append(toggle);
                }
                return next => {
                    if (!live()) return;
                    if (next.archive && !pane?.archive && !state.readOnly) history.open = true;
                    pane = next;
                    if (state.pins) historyLabel();
                    refresh();
                };
            }),
            focusId: epoch === 1 ? focusId : undefined,
            previousSaved: structuredClone(state.previousSaved ?? null), floorRecords: view.floorRecords,
            draftScope: state.draftScope && { ...state.draftScope, digest: sha256HexSync },
            refreshForChecks: !historyOnly && historyVersion === undefined && view.refreshForChecks && (async () => {
                if (!live() || working) return false;
                working = true;
                refresh();
                try {
                    const next = await view.refreshForChecks();
                    if (!live()) return false;
                    if (next) {
                        state = next;
                        updates.hidden = true;
                        records();
                    }
                    return true;
                } finally { working = false; refresh(); }
            }),
            refreshSaved: view.reload && (async () => {
                if (!live() || working) return false;
                if (dirty || view.read().draft) throw Error('请先保存或放弃编辑，再刷新已保存的资料。');
                working = true;
                refresh();
                try {
                    await view.reload();
                    if (!live() || dirty) return false;
                    draw();
                    notice('已重新读取并核验本候选的保存版本。');
                    return true;
                } finally { working = false; refresh(); }
            }),
            readOnly: state.readOnly, assertActive: view.check, hasOwnRecord: state.own, confirm, preferences, references, batch, floor,
            notice: (...args) => { if (live()) notice(...args); },
            change: next => { if (live()) change(next); },
            save: async () => live() && submit('edit'),
            ...(view.effectMode && !state.readOnly ? {
                effectMode: view.effectMode, effectTiming: state.effectTiming,
                upgradePrompt: prompt && (async () => {
                    if (!live() || working || view.effectMode() !== 'legacy') return;
                    view.check();
                    if (await prompt.configure(true, signal) && live()) {
                        syncPrompt();
                        release?.promptChanged?.();
                        notice('本聊天已使用完整能力记录。');
                    }
                }),
                saveEffect: (next, effect) => live() && submit('edit', { value: next }, effect),
            } : {}) });
        refresh();
        if (state.readOnly) notice(state.own ? '这是当时保存的版本。请从桌面打开当前进度进行编辑。' :
            state.head < 0 ? '本楼没有已保存的状态。' : '本楼没有单独修改，展示之前最近的进度。');
        else if (state.changedElsewhere) notice('其他操作更新过这里的记录。保存前请核对两个版本。', true);
        else if (!state.own && state.head >= 0 && !dirty) notice('本楼沿用之前的进度，保存修改只影响这条候选。');
    }

    async function submit(type, options = {}, effect) {
        if (signal.aborted || closed || working || state.readOnly || (type === 'edit' && !dirty && !effect)) return false;
        working = true;
        refresh();
        notice();
        try {
            view.check();
            if (type === 'protect') {
                if (dirty) throw Error('请先保存或放弃本次编辑，再操作备份。');
                const result = await view.protect(options.action, options.options);
                if (!result || signal.aborted || closed) return false;
                draw();
                notice(result);
                return true;
            }
            if (type === 'checkpoints') {
                await view.setCheckpoints(options.config);
                notice('已记住本聊天的检查点范围。');
                return true;
            }
            if (type === 'restoreFile') {
                if (dirty) throw Error('请先保存或放弃本次编辑，再核对文件。');
                const result = await view.restoreFile(options.file);
                if (!result || signal.aborted || closed) return false;
                draw();
                notice(result);
                return true;
            }
            if (type === 'discard') {
                if (!await confirm({ title: '放弃本次编辑？', description: '恢复这条候选最后保存的内容。',
                    accept: '放弃编辑', dangerous: true }) || signal.aborted || closed) return false;
                view.check();
                view.keep(null);
            } else {
                const command = { type, ...options, head: state.head };
                if (type === 'edit') command.value = structuredClone(effect ? options.value : value);
                if (!await view.run(command, effect)) return false;
            }
            if (signal.aborted || closed) return false;
            // Updating a bookmark must not reset material opt-outs, a prompt
            // being composed, or an unfinished form on another page.
            if (['pin', 'annotate', 'unpin'].includes(type)) {
                const next = view.read();
                if (next.head === state.head && next.ref === state.ref && !next.draft && !dirty) {
                    state = next;
                    records();
                } else draw();
            } else draw();
            if (effect) syncPrompt?.();
            if (['load', 'undo', 'recover'].includes(type)) history.open = historyOnly;
            if (type === 'load' || type === 'recover') pane?.restored?.();
            notice({
                edit: effect ? '已保存到当前候选。' + (effect.kind === 'clock' ? '已核对剧情时间。' :
                    effect.kind === 'remove' ? '已撤销这条发动记录。' :
                    prompt?.enabled() ? '下次生成正文时使用。' : '正文提示已关闭。') :
                    '已保存到当前进度。', discard: '已重读保存版本。', pin: '已创建存档。',
                annotate: '已更新存档备注。', unpin: '已删除存档名称与备注，历史版本仍在。', undo: '已撤销上次修改，聊天正文未变。',
                load: '已按存档恢复资料，聊天正文未变。', recover: '已恢复所选版本，聊天正文未变。',
            }[type]);
            return true;
        } catch (error) {
            notice(error.message || '保存未确认，当前编辑仍在。', error.code !== 'UNCHANGED');
            return false;
        } finally {
            working = false;
            refresh();
        }
    }
    draw();
    const dispose = () => { closed = true; clearBackups?.(); release?.(); page.remove(); };
    dispose.resume = options => {
        if (closed || signal.aborted) return;
        if (options?.panelRole && !state.readOnly) release?.selectPanel?.(options.panelRole);
        if (!reopen) return;
        try { view.check(); updates.hidden = true; }
        catch (error) {
            if (error.code === 'CONFLICT') updates.hidden = false;
        }
    };
    return dispose;
}
