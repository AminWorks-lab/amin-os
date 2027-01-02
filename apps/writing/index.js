import { readDraft, speechText, sameDraft, fillInput } from './draft.js';
import { buildPrompt, parseChoices, sources, stylePrompt } from './candidates.js';
import { createSettings } from './settings.js';
import { openShared } from './library.js';
import { sampleDirections } from './directions.js';
import { combinedReference, originalPicker } from './originals.js';
import { floorSlot, recoveryPanel } from './floor-drafts.js';
import { candidateCard } from './choice-card.js';
import { creative, sameCreative, differences, saveQueue } from './save-coordination.js';

const speech = 'speech.speak@1';

export function activate(ctx) {
    const views = new Set();
    const editing = new Set();
    const enqueue = saveQueue();
    return {
        mount(root, { floor, inline, viewSignal } = {}) {
            const render = (identity, shared) => {
                viewSignal?.throwIfAborted();
                return mount(root, ctx, floor, views, inline === true || !!floor?.draftIdentity, editing, identity, enqueue, shared);
            };
            const open = identity => ctx.sharedLibrary ?
                openShared(ctx.sharedLibrary, viewSignal ?? ctx.signal).then(data => render(identity, data)) : render(identity);
            return floor?.draftIdentity ?
                Promise.resolve(floor.draftIdentity()).then(open) : open();
        },
        clearCandidates() { for (const reset of views) reset(); },
        events: {
            async 'self.saved@1'({ version, value, signal, send }) {
                if (signal.aborted || ctx.store.read().version !== version) return;
                const { text } = readDraft(value);
                if (text.trim()) await send({ text });
            },
        },
    };
}

function mount(root, ctx, floor, views, inline, editing, identity, enqueue, shared) {
    function assertCurrent() {
        ctx.assertActive();
        floor?.assertActive();
        identity?.assertActive();
    }
    assertCurrent();
    let saved = ctx.store.read();
    function readSaved(record) {
        const value = readDraft(record.value);
        const creative = ctx.preferences?.read().value?.creative;
        // An explicit draft save/import supersedes the earlier standalone defaults.
        return creative?.draftVersion === record.version
            ? readDraft({ text: value.text, settings: creative.settings, style: creative.style }) : value;
    }
    let baseline = readSaved(saved);
    const { drafts, key, temporary } = inline ? floorSlot(ctx.scratch,floor,identity,editing) : {};
    const pending = inline ? drafts.get(key) : ctx.scratch.draft;
    let initial = pending ? readDraft(pending) : baseline;
    let creativeBase = pending?.creativeBase ?? creative(baseline);
    if (sameCreative(initial, creativeBase) || sameCreative(initial, baseline)) {
        creativeBase = creative(baseline);
        initial = { ...initial, ...creativeBase };
    }
    let changedElsewhere = pending && pending.version !== saved.version && !sameDraft(initial, baseline);
    const windowTask = new AbortController();
    const { signal } = windowTask;
    let generation, undo, previousDraft, reference, batch, saving = false, speaking = false, linking = false;
    let sourceEpoch = 0, retry;
    const doc = root.ownerDocument;

    function add(parent, tag, className, text, id) {
        const el = doc.createElement(tag);
        if (className) el.className = className;
        if (text) el.textContent = text;
        if (id) el.dataset.testid = 'writing-' + id;
        parent.append(el);
        return el;
    }
    function report(message = '', error = false) {
        if (signal.aborted) return;
        notice.textContent = message;
        notice.classList.toggle('error', error);
    }
    function button(parent, label, id, action, kind = '') {
        const el = add(parent, 'button', kind, label, id);
        el.type = 'button';
        el.onclick = async () => {
            if (signal.aborted || el.disabled) return;
            try {
                assertCurrent();
                report();
                await action();
            } catch (error) {
                report(error.message || '操作未完成，请重试。', true);
            }
        };
        return el;
    }
    function field(parent, label, id, rows, value, placeholder) {
        const el = add(add(parent, 'label', 'field', label), 'textarea', '', '', id);
        el.rows = rows;
        el.value = value;
        el.placeholder = placeholder;
        return el;
    }

    const page = add(root, 'div', 'stack');
    const notice = add(page, 'div', 'notice', '', 'notice');
    notice.setAttribute('role', 'status');
    const conflict = add(page, 'div', 'panel stack', '', 'settings-conflict');
    conflict.hidden = true;
    const stop = button(page, '停止等待', 'stop', () => {
        cancelWaiting();
        report('已停止等待，宿主请求可能仍在进行。');
    }, 'quiet');
    const compose = add(page, 'div', 'stack', '', 'compose');
    const material = add(page, 'div', 'stack', '', 'material');
    const styles = add(page, 'div', 'stack', '', 'styles');
    const settings = add(page, 'div', 'stack', '', 'settings');
    const stored = add(page, 'div', 'stack', '', 'stored');
    let nav;
    const back = () => nav?.select('compose');
    if (floor) {
        const source = add(compose, 'details', '', '', 'floor');
        add(source, 'summary', '', '参考上限 · 第 ' + (floor.index + 1) + ' 楼' + (temporary ? ' · 不自动恢复' : ''));
        if (inline) add(source, 'p', temporary ? 'notice' : 'muted', temporary ?
            '暂时无法区分候选，本次不自动恢复。关闭后可从写作主窗口找回未存正文。保存会更新本聊天的共用草稿。' :
            '未存草稿按楼层和候选暂存。保存会更新本聊天的共用草稿。');
        const excerpt = add(source, 'div', 'muted', floor.text.slice(0, 100) + (floor.text.length > 100 ? '…' : ''));
        excerpt.style.overflowWrap = 'anywhere';
    }
    const aiActions = add(compose, 'div', 'row');
    const suggest = button(aiActions, '生成回复候选', 'generate', () => generate('reply'), 'primary');
    const expandInput = button(aiActions, '扩写输入框', 'expand-input', () => generate('input'));
    const restyle = button(aiActions, '只转文风', 'restyle', () => generate('style'));
    restyle.title = '只用聊天输入框正文和文风，不附加摘录、资料或应用草稿。';
    const quick = add(compose, 'div', 'row', '', 'recent-styles');
    const reuse = add(compose, 'div', 'row');
    const repeatButton = button(reuse, '核对上次资料再换一批', 'repeat-reference', () => retrySelection(true));
    const retryButton = button(reuse, '复核并重选上次资料', 'retry-reference', () => retrySelection(false), 'quiet');
    const details = ctx.pages ? button(compose, '', 'reference-note', () => {
        review.open = true;
        nav.select('material');
    }, 'quiet') : add(compose, 'span', 'muted', '', 'reference-note');
    const candidates = add(compose, 'div', 'stack', '', 'candidates');
    const draft = field(compose, '草稿', 'draft', 4, initial.text, '写下回复、片段或想扩写的构想…');
    const actions = add(compose, 'div', 'row');
    const saveButton = button(actions, '保存草稿', 'save', save, 'primary');
    button(actions, '填回输入框', 'fill', () => fill(draft.value));
    const savedActions = add(stored, 'div', 'row');
    button(savedActions, '核对保存稿', 'check-saved', checkSaved);
    const restoreButton = button(savedActions, '重读已保存版本', 'restore', restore, 'quiet');
    function checkSaved() {
        const latest = ctx.store.read();
        if (!latest.version) throw Error('本聊天还没有保存稿。');
        const value = readSaved(latest);
        savedReview.replaceChildren();
        add(savedReview, 'strong', '', '本聊天保存稿 · 版本 ' + latest.version);
        const text = add(savedReview, 'div', '', value.text || '正文为空');
        text.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:14rem;overflow:auto';
        if (value.text) button(savedReview, '只载入正文', 'load-saved-text', () => {
            if (ctx.store.read().version !== latest.version) throw Error('保存稿已经变化，请重新核对。');
            replaceDraft(value.text);
        });
        if (latest.version !== saved.version) button(savedReview, '用当前草稿覆盖此版本', 'overwrite-saved', () => {
            if (ctx.store.read().version !== latest.version) throw Error('保存稿已经变化，请重新核对。');
            if (doc.defaultView.confirm('确认用手头的正文和创作设置覆盖刚核对的版本？')) return save(latest.version);
        }, 'quiet');
        button(savedReview, '收起', 'hide-saved', () => { savedReview.hidden = true; }, 'quiet');
        savedReview.hidden = false;
        nav?.select('drafts');
        restoreButton.disabled = saving;
    }
    const savedReview = add(stored, 'div', 'panel stack', '', 'saved-preview');
    savedReview.hidden = true;
    button(actions, '从输入框导入', 'import', () => {
        const input = ctx.host.input();
        const value = input.body ?? input.value;
        if (!value.trim()) throw new Error('聊天输入框为空。');
        replaceDraft(value);
    }, 'quiet');
    const state = add(actions, 'span', 'muted', '', 'state');
    const hostActions = add(compose, 'div', 'row');
    const expand = button(hostActions, '根据草稿扩写', 'expand', () => generate('draft'));
    const restyleDraft = button(hostActions, '只转草稿文风', 'restyle-draft', () => generate('style-draft'));
    restyleDraft.title = '只转换上方草稿的文风，不附加聊天输入、摘录或资料。';
    const undoButton = button(aiActions, '撤销填入', 'undo', () => {
        const restored = ctx.host.setInput(undo.original, undo.token);
        if (batch?.input?.value === undo.value) batch.input = restored;
        undo = null;
        undoButton.hidden = undoButton.disabled = true;
        report('已恢复原输入。');
    }, 'quiet');
    undoButton.hidden = undoButton.disabled = true;
    const revert = button(hostActions, '还原替换前的草稿', 'revert', () => {
        draft.value = previousDraft;
        previousDraft = undefined;
        changed();
    }, 'quiet');
    const speak = button(hostActions, '朗读全文', 'speak', () => speakOnce(speechText(draft)));
    const auto = button(hostActions, '', 'auto', async () => {
        linking = true;
        updateSpeech();
        try { await ctx.capabilities.setLinked(speech, !ctx.capabilities.linked(speech), { signal }); }
        finally { linking = false; updateSpeech(); }
    }, 'quiet');
    const hint = add(settings, 'span', 'muted');
    recoveryPanel(stored,{add,button,replaceDraft},ctx,editing,key);

    const references = add(material, 'div', 'row');
    const pick = button(aiActions, '选择本次参考', 'reference', pickReference, 'quiet');
    const materialPick = button(references, '选择应用资料', 'pick-material', pickReference);
    async function pickReference() {
        const epoch = ++sourceEpoch;
        pick.disabled = materialPick.disabled = true;
        try {
            const result = await ctx.references.pick({ floor, signal });
            if (result && !signal.aborted && epoch === sourceEpoch) {
                assertCurrent();
                result.assertActive();
                retry = undefined;
                invalidate();
                reference = result;
                showReferences();
            }
        } finally { if (!signal.aborted) pick.disabled = materialPick.disabled = false; }
    }
    const clear = button(references, '移除', 'clear-reference', () => {
        sourceEpoch++;
        retry = undefined;
        reference = undefined;
        originals?.clear();
        showReferences();
    }, 'quiet');
    const materialNote = add(references, 'span', 'muted', '', 'material-note');
    const review = add(material, 'details', '', '', 'reference-preview');
    add(review, 'summary', '', '查看所选资料');
    const reviewList = add(review, 'div', 'stack');
    const available = ctx.host.canGenerate();
    const originals = available && typeof ctx.host.listSources === 'function'
        ? originalPicker({ add, button }, material, {
            host: ctx.host, active: assertCurrent, signal,
            expanded: !!ctx.pages,
            changed() { sourceEpoch++; retry = undefined; invalidate(); showReferences(); },
        }) : null;
    const aiSettings = button(settings, 'AI 设置', 'ai-settings', () => {
        const open = ctx.openAISettings;
        if (!open) throw Error('请先在本聊天启用 AI 设置。');
        return open();
    }, 'quiet');
    const options = createSettings({ add, field, button, loadSettings, back, shared },
        {material, styles, settings, quick}, ctx, floor, initial, changed, signal, saveSettings);
    if (!available) add(compose, 'span', 'muted', '当前宿主未提供生成服务。');
    const materialGenerate = button(references, '生成候选', 'material-generate', () => {
        back();
        return generate('reply');
    }, 'primary');
    materialGenerate.hidden = !ctx.pages || !available;
    if (ctx.pages) {
        button(material, '返回写作', 'material-back', back);
        button(stored, '返回写作', 'drafts-back', back, 'quiet');
        nav = ctx.pages(page, {prefix:'writing', label:'写作', initial:'compose', tabs:[
            {key:'compose', label:'写作', panel:compose},
            {key:'material', label:'取材', panel:material},
            {key:'style', label:'文风', panel:styles},
            {key:'settings', label:'设置', panel:settings},
            {key:'drafts', label:'存稿', panel:stored},
        ]});
    }

    function showRetry() {
        reuse.hidden = retryButton.hidden = !retry || !!generation;
        repeatButton.hidden = reuse.hidden || !retry?.completed;
    }
    async function retrySelection(repeat) {
        const last = retry;
        if (!last || generation || (repeat && !last.completed)) return;
        const epoch = ++sourceEpoch;
        retryButton.disabled = repeatButton.disabled = true;
        try {
            await last.selected.verify();
            if (signal.aborted || epoch !== sourceEpoch || last !== retry) return;
            assertCurrent();
            const preview = last.selected.items.map(item => item.title + '\n' + item.text).join('\n\n');
            const task = {input:'扩写当前聊天输入框', draft:'扩写当前应用草稿', reply:'按当前创作设置生成候选'}[last.mode];
            const title = repeat ? '重新使用以下资料，' + task + '？' : '重新选中以下资料，仅供下一次生成？';
            const ok = ctx.confirm ? await ctx.confirm({ title, preview, signal,
                description: '仅本次有效。提交给模型前仍需核对请求。', accept: repeat ? '继续换一批' : '重新选中' }) :
                doc.defaultView.confirm(title + '\n\n' + preview);
            if (!ok || signal.aborted || epoch !== sourceEpoch || last !== retry) return;
            assertCurrent();
            last.selected.assertActive();
            if (repeat) return generate(last.mode, last);
            await last.selected.verify();
            if (signal.aborted || epoch !== sourceEpoch || last !== retry) return;
            assertCurrent();
            retry = undefined;
            invalidate();
            reference = last.reference;
            if (last.rows.length) originals.restore(last.rows);
            showReferences();
            review.open = true;
            nav?.select('material');
            report('已重新选中资料，请核对后再生成。');
        } finally { retryButton.disabled = repeatButton.disabled = false; }
    }
    function showReferences() {
        if (signal.aborted) return;
        aiSettings.hidden = !ctx.openAISettings;
        showRetry();
        materialPick.hidden = pick.hidden = !available || !ctx.references?.available();
        if (pick.hidden) reference = undefined;
        if (reference) {
            try { reference.assertActive(); }
            catch { reference = undefined; report('本次参考已失效，请重新选择。', true); }
        }
        const items = [...(reference?.items || []), ...(originals?.items() || [])];
        pick.textContent = reference ? '重选资料' : '选择本次参考';
        materialPick.textContent = reference ? '重新选择应用资料' : '选择应用资料';
        references.hidden = pick.hidden && !items.length && materialGenerate.hidden;
        clear.hidden = !items.length;
        clear.textContent = '移除全部';
        materialNote.textContent = details.textContent = items.length ? '已选 ' + items.length + ' 项 · 仅下次生成' : '';
        details.hidden = !items.length;
        reviewList.replaceChildren();
        review.hidden = !items.length;
        const selected = reference;
        for (const [i, { title, text }] of items.entries()) {
            const item = add(reviewList, 'div', 'panel');
            add(item, 'strong', '', title);
            if (i < (selected?.items.length ?? 0)) {
                button(item, '移除这项', 'reference-remove-' + i, () => {
                    if (selected !== reference || !reviewList.contains(item)) return;
                    sourceEpoch++;
                    const remaining = selected.items.filter((_, index) => index !== i);
                    // Keep the original picker ticket and its full permission checks.
                    reference = remaining.length ? { ...selected, items: remaining } : undefined;
                    retry = undefined;
                    invalidate();
                    showReferences();
                }, 'quiet');
            }
            const body = add(item, 'div', '', text);
            body.style.whiteSpace = 'pre-wrap';
            body.style.overflowWrap = 'anywhere';
        }
    }
    function refresh() {
        if (signal.aborted) return;
        const value = { text: draft.value, ...options.read() };
        const dirty = !sameDraft(value, baseline);
        const author = value.settings.mode === 'author';
        materialGenerate.textContent = author ? '生成作者构想' : '生成回复候选';
        suggest.textContent = batch && !batch.styleOnly ? '换一批' : author ? '生成作者构想' : '生成回复候选';
        expand.textContent = author ? '展开草稿构想' : '根据草稿扩写';
        const edit = dirty || saving ? {
            ...value, creativeBase, version: changedElsewhere ? pending.version : saved.version,
        } : null;
        if (inline) {
            if (edit) drafts.set(key, edit);
            else drafts.delete(key);
        } else if (edit) ctx.scratch.draft = edit;
        else delete ctx.scratch.draft;
        state.textContent = saving ? '保存中…' : dirty && changedElsewhere ? '未保存 · 已保存版本有变化' :
            dirty ? '未保存 · 仅本次会话保留' :
            saved.version ? '已保存' : '空白草稿';
        saveButton.disabled = saving || !dirty;
        restoreButton.disabled = saving || !dirty;
        revert.hidden = previousDraft === undefined;
        updateSpeech();
    }
    function updateSpeech() {
        if (signal.aborted) return;
        const count = ctx.capabilities.list(speech).length;
        const enabled = count > 0;
        speak.disabled = !enabled || speaking || !draft.value.trim();
        for (const el of candidates.querySelectorAll('[data-testid^="writing-speak-"]')) {
            el.disabled = !enabled || speaking;
        }
        speak.textContent = draft.selectionEnd > draft.selectionStart ? '朗读选区' : '朗读全文';
        const linked = ctx.capabilities.linked(speech);
        auto.hidden = !enabled || (!linked && count > 1);
        auto.disabled = linking;
        auto.setAttribute('aria-pressed', String(linked));
        auto.textContent = linked ? '保存后朗读 · 已开启' : '保存后朗读 · 已关闭';
        hint.textContent = !enabled ? '安装并启用朗读应用后可用。' : auto.hidden ? '可在联动页选择接收应用。' : '';
        hint.hidden = !hint.textContent;
    }
    async function speakOnce(text) {
        speaking = true;
        updateSpeech();
        try {
            await ctx.capabilities.request(speech, { text }, { signal });
            if (!signal.aborted) assertCurrent();
        } finally {
            speaking = false;
            updateSpeech();
        }
    }
    function acknowledgeSettings(next) {
        creativeBase = creative(next);
        baseline = { ...baseline, ...creativeBase };
        conflict.hidden = true;
    }
    function resolveSettings(local, latest) {
        if (sameCreative(local, latest) || sameCreative(latest, creativeBase)) return local;
        if (sameCreative(local, creativeBase)) {
            options.presets.reload();
            return creative(latest);
        }
        conflict.replaceChildren();
        add(conflict, 'strong', '', '两个窗口都改了创作设置，尚未保存');
        const changes = add(conflict, 'div', '', differences(local, latest));
        changes.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:14rem;overflow:auto';
        add(conflict, 'small', 'muted', '选定后仍需再次保存。正文不会被替换。');
        const resolve = useLocal => {
            if (saving || options.presets.busy()) throw Error('请等保存完成。');
            const current = readSaved(ctx.store.read());
            if (!sameCreative(current, latest) || !sameCreative(options.read(), local)) {
                conflict.hidden = true;
                throw Error('创作设置再次变化，请重新保存并核对。');
            }
            options.presets.reload();
            if (!useLocal) options.load(current);
            acknowledgeSettings(current);
            changed();
            report('已选用' + (useLocal ? '本窗口' : '已保存') + '设置。需要保留的修改请再次保存。');
        };
        const controls = add(conflict, 'div', 'row');
        button(controls, '保留本窗口设置', 'keep-local-settings', () => resolve(true));
        button(controls, '采用已保存设置', 'use-saved-settings', () => resolve(false));
        conflict.hidden = false;
        conflict.scrollIntoView?.({block:'nearest'});
        throw Error('本聊天创作设置已在其他窗口修改，请先核对。两边的修改均已保留。');
    }
    function loadSettings() {
        if (saving) throw Error('请等草稿保存完成。');
        const latest = ctx.store.read();
        const next = readSaved(latest);
        if (!doc.defaultView.confirm('载入本聊天最新创作设置和预设库？当前创作选项会被替换，正文不变。')) return;
        options.presets.reload();
        options.load(next);
        acknowledgeSettings(next);
        changed();
        report('已载入本聊天创作设置。正文保持不变。');
    }
    async function saveSettings() {
        if (saving) throw Error('请等保存完成。');
        const local = options.read();
        return enqueue(async () => {
            signal.throwIfAborted();
            assertCurrent();
            if (!sameCreative(local, options.read())) throw Error('创作设置已变化，请重新保存。');
            const record = ctx.store.read();
            const value = resolveSettings(local, readSaved(record));
            if (sameCreative(value, local)) {
                const { verifyShared } = options.presets.verify();
                if (verifyShared) {
                    await verifyShared(signal);
                    signal.throwIfAborted();
                    assertCurrent();
                    if (!sameCreative(local, options.read()) || ctx.store.read().version !== record.version)
                        throw Error('核对期间草稿版本或创作设置已变化，请重新保存。');
                    // Editing the selected preset does not change its ID.
                    options.presets.verify();
                }
                await options.presets.remember({ ...value, draftVersion: record.version });
            } else {
                options.load(value);
                invalidate();
            }
            if (signal.aborted) return;
            acknowledgeSettings(value);
            refresh();
            report(sameCreative(value, local) ? '已记住本聊天创作设置。草稿正文保持不变。' :
                '本窗口没有修改设置，已保留其他窗口记住的设置。');
        });
    }
    async function save(checkedVersion) {
        if (saving) return;
        if (options.presets.busy()) throw Error('请等预设保存完成。');
        if (checkedVersion === undefined && ctx.store.read().version !== saved.version) {
            checkSaved();
            throw Error('其他窗口已保存新稿，请先核对下方正文。当前编辑仍在。');
        }
        if (checkedVersion === undefined && changedElsewhere &&
            !doc.defaultView.confirm('保存版本已更新。仍要用当前草稿和设置覆盖它？')) return;
        const local = options.read();
        const text = draft.value;
        saving = true;
        refresh();
        try {
            await enqueue(async () => {
                signal.throwIfAborted();
                assertCurrent();
                const record = ctx.store.read();
                if (record.version !== (checkedVersion ?? saved.version)) {
                    checkSaved();
                    throw Error('保存稿已经变化，请重新核对。');
                }
                const resolved = resolveSettings(local, readSaved(record));
                const value = { text, ...resolved };
                const { version } = await ctx.store.write(value, record.version);
                if (signal.aborted) return;
                saved = { value, version };
                savedReview.hidden = true;
                baseline = value;
                changedElsewhere = false;
                if (!sameCreative(local, resolved)) {
                    const current = options.read();
                    if (!sameCreative(local, current) && !sameCreative(current, resolved)) {
                        // The user edited the old form during the write. It has not
                        // seen the merged settings yet, so keep its earlier base.
                        report('正文已保存。写入期间两个窗口都改了设置，请再次保存并核对。');
                        return;
                    }
                    options.load(resolved);
                    invalidate();
                    report('已保存正文，并沿用其他窗口最新的创作设置。');
                }
                acknowledgeSettings(resolved);
            });
        } finally {
            saving = false;
            if (!signal.aborted) refresh();
        }
    }
    function restore() {
        if (options.presets.busy()) throw Error('请等预设保存完成。');
        const latest = ctx.store.read();
        const value = readSaved(latest);
        if (!doc.defaultView.confirm('放弃未保存的草稿和设置修改，重新读取保存版本？')) return;
        options.presets.reload();
        saved = latest;
        savedReview.hidden = true;
        baseline = value;
        acknowledgeSettings(value);
        changedElsewhere = false;
        draft.value = value.text;
        options.load(value);
        previousDraft = undefined;
        changed();
        back();
    }
    function replaceDraft(text, preserveBatch = false) {
        if (draft.value === text) return;
        if (draft.value && !doc.defaultView.confirm('用这段文字替换当前草稿？')) return;
        previousDraft = draft.value;
        draft.value = text;
        if (preserveBatch) refresh();
        else changed();
        back();
        draft.focus();
    }
    function fill(text, source) {
        const mode = source?.expanded ? 'replace' : options.read().settings.fill;
        // A new batch starts from the input seen by that request. Only switching
        // choices inside the batch should reuse the previous replacement point.
        const base = source && source.input !== undo ? null : undo;
        const next = fillInput(ctx.host, text, mode, base, msg => doc.defaultView.confirm(msg), source?.input);
        if (next === base) return;
        undo = next;
        if (source) source.input = next;
        undoButton.hidden = undoButton.disabled = false;
        report('已填入聊天输入框，尚未发送。');
    }
    function cancelWaiting() {
        generation?.abort();
        finishWaiting();
    }
    function finishWaiting() {
        generation = null;
        showRetry();
        stop.hidden = true;
        materialGenerate.disabled = suggest.disabled = expand.disabled = expandInput.disabled = restyle.disabled = restyleDraft.disabled = !available;
        candidates.inert = false;
    }
    function invalidate() {
        cancelWaiting();
        batch = null;
        candidates.hidden = true;
        suggest.textContent = options.read().settings.mode === 'author' ? '生成作者构想' : '生成回复候选';
        candidates.replaceChildren();
    }
    function changed() {
        if (signal.aborted) return;
        sourceEpoch++;
        invalidate();
        report();
        refresh();
    }
    async function generate(mode, reuseSelection) {
        const styleOnly = mode === 'style' || mode === 'style-draft';
        const fromInput = mode === 'style' || mode === 'input';
        const withDraft = mode !== 'reply';
        const { settings, style } = options.read();
        if (styleOnly && settings.writingId === 'sample')
            throw Error('只转文风不会读取聊天。请改选文风预设或填写补充文风要求并取消模仿近文。');
        const presets = options.presets.verify({styleOnly});
        const directions = styleOnly ? [] : sampleDirections(settings);
        let input;
        try { input = ctx.host.input(); }
        catch (error) { if (fromInput) throw error; }
        const source = { input, expanded: withDraft, styleOnly };
        const recent = styleOnly ? [] : sources(ctx.host, floor, settings);
        const appRows = reuseSelection ? reuseSelection.reference : reference;
        const originalsRows = styleOnly ? [] : reuseSelection?.rows ?? originals?.rows() ?? [];
        const selected = styleOnly ? undefined : combinedReference(appRows, originalsRows, ctx.host, () => {
            signal.throwIfAborted();
            assertCurrent();
        });
        source.reference = selected;
        function checkSources() {
            assertCurrent();
            options.presets.verify({styleOnly});
            selected?.assertActive();
            if (!styleOnly && JSON.stringify(recent) !== JSON.stringify(sources(ctx.host, floor, settings))) {
                batch = null;
                candidates.hidden = true;
                suggest.textContent = settings.mode === 'author' ? '生成作者构想' : '生成回复候选';
                candidates.replaceChildren();
                throw new Error('参考消息已变化，请重新生成。');
            }
        }
        const originalText = fromInput ? input.body ?? input.value : withDraft ? draft.value : undefined;
        if (mode === 'style-draft' && !originalText.trim()) throw Error('请先在写作草稿中填写要转换的正文。');
        const prompt = styleOnly ? stylePrompt(originalText, style, presets.writing, settings.count) : buildPrompt({
            draft: originalText,
            recent, style, settings, references: selected?.items, directions, presets,
        });
        sourceEpoch++;
        if (!styleOnly) {
            retry = selected ? { selected, reference: appRows, rows: originalsRows, mode } : undefined;
            reference = undefined;
            originals?.clear();
            showReferences();
        }
        checkSources();
        cancelWaiting();
        const task = new AbortController();
        generation = task;
        showRetry();
        materialGenerate.disabled = suggest.disabled = expand.disabled = expandInput.disabled = restyle.disabled = restyleDraft.disabled = true;
        candidates.inert = true;
        stop.hidden = false;
        report('正在等待候选…');
        try {
            function verifyRequest() {
                task.signal.throwIfAborted();
                checkSources();
                if (fromInput && ctx.host.input().value !== input.value)
                    throw Error(styleOnly ? '原输入已经修改，请重新转换文风。' : '原输入已经修改，请重新扩写。');
                if (mode === 'style-draft' && draft.value !== originalText) throw Error('草稿已经修改，请重新转换文风。');
            }
            const verify = selected || presets.verifyShared ? async () => {
                if (selected) await selected.verify(originalsRows.length ? verifyRequest : undefined);
                if (presets.verifyShared) await presets.verifyShared(task.signal);
                verifyRequest();
            } : undefined;
            if (verify) await verify();
            verifyRequest();
            const result = await ctx.host.generate(prompt, { signal: task.signal, assertActive: verifyRequest,
                verify, inputOnly: styleOnly });
            if (task.signal.aborted) return;
            verifyRequest();
            const texts = parseChoices(result, settings.count);
            candidates.replaceChildren();
            candidates.hidden = false;
            batch = source;
            if (!styleOnly && retry) retry.completed = true;
            suggest.textContent = styleOnly ? (settings.mode === 'author' ? '生成作者构想' : '生成回复候选') : '换一批';
            report(texts.length < settings.count ? '已保留 ' + texts.length + ' 条有效候选。' : '');
            if (styleOnly) {
                const original = add(candidates, 'details', '', '', 'restyle-original');
                add(original, 'summary', '', '对照本次原文');
                const text = add(original, 'div', '', originalText);
                text.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere';
            }
            for (const [index, choice] of texts.entries()) {
                const card = add(candidates, 'div', 'stack');
                async function authorize(action) {
                    if (generation) return;
                    try {
                        if (selected) await selected.verify();
                        if (presets.verifyShared) await presets.verifyShared(signal);
                        if (signal.aborted || generation || !candidates.contains(card)) return;
                        checkSources();
                    } catch (error) {
                        if (!candidates.contains(card)) return;
                        invalidate();
                        throw error;
                    }
                    return action();
                }
                candidateCard(card, choice, index, {add, button, field, report}, {
                    authorize, styleOnly, title: directions[choice.index], speak: speakOnce,
                    fill: text => fill(text, source), choose: text => replaceDraft(text, mode !== 'draft'),
                });
            }
            updateSpeech();
        } catch (error) {
            if (!task.signal.aborted) throw error;
        } finally {
            if (generation === task) {
                finishWaiting();
            }
        }
    }

    draft.oninput = () => {
        previousDraft = undefined;
        changed();
    };
    draft.onselect = draft.onselectionchange = updateSpeech;
    const unsubscribe = ctx.capabilities.subscribe(() => {
        if (signal.aborted) return;
        try { retry?.selected.assertActive(); }
        catch { retry = undefined; sourceEpoch++; }
        try { batch?.reference?.assertActive(); }
        catch { invalidate(); report('候选引用的资料已失效，请重新选择。', true); }
        updateSpeech();
        showReferences();
    });
    function reset() {
        if (signal.aborted) return;
        sourceEpoch++;
        reference = undo = null;
        retry = undefined;
        originals?.clear();
        undoButton.hidden = undoButton.disabled = true;
        invalidate();
        showReferences();
        report();
    }
    views.add(reset);
    if (inline) editing.add(key);
    showReferences();
    invalidate();
    refresh();
    function cleanup() {
        if (signal.aborted) return;
        windowTask.abort();
        generation?.abort();
        views.delete(reset);
        if (inline) editing.delete(key);
        options.dispose();
        nav?.dispose?.();
        unsubscribe();
        ctx.signal.removeEventListener('abort', cleanup);
        page.remove();
    }
    ctx.signal.addEventListener('abort', cleanup, { once: true });
    return cleanup;
}

