import { readDraft, speechText, sameDraft, fillInput } from './draft.js';
import { buildPrompt, parseChoices, sources } from './candidates.js';
import { createSettings } from './settings.js';
import { sampleDirections } from './directions.js';
import { combinedReference, originalPicker } from './originals.js';
import { floorSlot, recoveryPanel } from './floor-drafts.js';

const speech = 'speech.speak@1';

export function activate(ctx) {
    const views = new Set();
    const editing = new Set();
    return {
        mount(root, { floor, inline, viewSignal } = {}) {
            const open = identity => {
                viewSignal?.throwIfAborted();
                return mount(root, ctx, floor, views, inline === true, editing, identity);
            };
            return inline === true && floor?.draftIdentity ?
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

function mount(root, ctx, floor, views, inline, editing, identity) {
    function assertCurrent() {
        ctx.assertActive();
        if (identity) identity.assertActive();
        else floor?.assertActive();
    }
    assertCurrent();
    let saved = ctx.store.read();
    let baseline = readDraft(saved.value);
    const { drafts, key, temporary } = inline ? floorSlot(ctx.scratch,floor,identity,editing) : {};
    const pending = inline ? drafts.get(key) : ctx.scratch.draft;
    const initial = pending ? readDraft(pending) : baseline;
    let changedElsewhere = pending && pending.version !== saved.version && !sameDraft(initial, baseline);
    const windowTask = new AbortController();
    const { signal } = windowTask;
    let generation, undo, previousDraft, reference, batch, saving = false, speaking = false, linking = false;
    let sourceEpoch = 0;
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
    if (floor) {
        const source = add(page, 'div', 'panel', '', 'floor');
        add(source, 'strong', '', '参考上限 · 第 ' + (floor.index + 1) + ' 楼');
        if (inline) add(source, 'p', temporary ? 'notice' : 'muted', temporary ?
            '暂时无法区分候选，本次不自动恢复。关闭后可从写作主窗口找回未存正文。保存会更新本聊天的共用草稿。' :
            '未存草稿按楼层和候选暂存。保存会更新本聊天的共用草稿。');
        const excerpt = add(source, 'div', 'muted', floor.text.slice(0, 100) + (floor.text.length > 100 ? '…' : ''));
        excerpt.style.overflowWrap = 'anywhere';
    }
    const draft = field(page, '草稿', 'draft', 5, initial.text, '写下回复、片段或想扩写的构想…');
    const actions = add(page, 'div', 'row');
    const saveButton = button(actions, '保存草稿', 'save', save, 'primary');
    const restoreButton = button(actions, '重读已保存版本', 'restore', restore, 'quiet');
    const state = add(actions, 'span', 'muted', '', 'state');
    const hostActions = add(page, 'div', 'row');
    button(hostActions, '从输入框导入', 'import', () => {
        const input = ctx.host.input();
        const value = input.body ?? input.value;
        if (!value.trim()) throw new Error('聊天输入框为空。');
        replaceDraft(value);
    });
    button(hostActions, '填回输入框', 'fill', () => fill(draft.value));
    const undoButton = button(hostActions, '撤销填入', 'undo', () => {
        const restored = ctx.host.setInput(undo.original, undo.token);
        if (batch?.input?.value === undo.value) batch.input = restored;
        undo = null;
        undoButton.disabled = true;
        report('已恢复原输入。');
    }, 'quiet');
    undoButton.disabled = true;
    const revert = button(hostActions, '还原替换前的草稿', 'revert', () => {
        draft.value = previousDraft;
        previousDraft = undefined;
        changed();
    }, 'quiet');
    const speechRow = add(page, 'div', 'row');
    const speak = button(speechRow, '朗读全文', 'speak', () => speakOnce(speechText(draft)));
    const auto = button(speechRow, '', 'auto', async () => {
        linking = true;
        updateSpeech();
        try { await ctx.capabilities.setLinked(speech, !ctx.capabilities.linked(speech), { signal }); }
        finally { linking = false; updateSpeech(); }
    }, 'quiet');
    const hint = add(speechRow, 'span', 'muted');
    const notice = add(page, 'div', 'notice', '', 'notice');
    notice.setAttribute('role', 'status');
    if (!floor) recoveryPanel(page,{add,button,replaceDraft},ctx,editing);

    const ai = add(page, 'div', 'panel stack');
    const references = add(ai, 'div', 'row');
    const pick = button(references, '选择本次参考', 'reference', async () => {
        const epoch = ++sourceEpoch;
        pick.disabled = true;
        try {
            const result = await ctx.references.pick({ floor, signal });
            if (result && !signal.aborted && epoch === sourceEpoch) {
                assertCurrent();
                result.assertActive();
                invalidate();
                reference = result;
                showReferences();
            }
        } finally { if (!signal.aborted) pick.disabled = false; }
    });
    const clear = button(references, '移除', 'clear-reference', () => {
        sourceEpoch++;
        reference = undefined;
        originals?.clear();
        showReferences();
    }, 'quiet');
    const details = add(references, 'span', 'muted', '', 'reference-note');
    const available = ctx.host.canGenerate();
    const originals = available && typeof ctx.host.listSources === 'function'
        ? originalPicker({ add, button }, ai, {
            host: ctx.host, active: assertCurrent, signal,
            changed() { invalidate(); showReferences(); },
        }) : null;
    const review = add(ai, 'details', '', '', 'reference-preview');
    add(review, 'summary', '', '查看所选资料');
    const reviewList = add(review, 'div', 'stack');
    const aiActions = add(ai, 'div', 'row');
    const suggest = button(aiActions, '生成回复候选', 'generate', () => generate(false), 'primary');
    const expand = button(aiActions, '根据草稿扩写', 'expand', () => generate(true));
    const expandInput = button(aiActions, '扩写输入框', 'expand-input', () => generate(true, true), 'quiet');
    const stop = button(aiActions, '停止等待', 'stop', () => {
        cancelWaiting();
        report('已停止等待，宿主请求可能仍在进行。');
    }, 'quiet');
    const options = createSettings({ add, field, button }, ai, ctx, floor, initial, changed, signal);
    const candidates = add(ai, 'div', 'stack', '', 'candidates');
    if (!available) add(ai, 'span', 'muted', '当前宿主未提供生成服务。');

    function showReferences() {
        if (signal.aborted) return;
        pick.hidden = !available || !ctx.references?.available();
        if (pick.hidden) reference = undefined;
        if (reference) {
            try { reference.assertActive(); }
            catch { reference = undefined; report('本次参考已失效，请重新选择。', true); }
        }
        const items = [...(reference?.items || []), ...(originals?.items() || [])];
        pick.textContent = reference ? '重新选择应用资料' : '选择本次参考';
        references.hidden = pick.hidden && !items.length;
        clear.hidden = !items.length;
        clear.textContent = '移除全部';
        details.textContent = items.length ? '已选 ' + items.length + ' 项 · 仅下次生成' : '应用资料 · 按条授权';
        reviewList.replaceChildren();
        review.hidden = !items.length;
        for (const { title, text } of items) {
            const item = add(reviewList, 'div', 'panel');
            add(item, 'strong', '', title);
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
        suggest.textContent = author ? '生成作者构想' : '生成回复候选';
        expand.textContent = author ? '展开草稿构想' : '根据草稿扩写';
        const edit = dirty || saving ? {
            ...value, version: changedElsewhere ? pending.version : saved.version,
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
    async function save() {
        if (options.presets.busy()) throw Error('请等预设保存完成。');
        if (changedElsewhere && !doc.defaultView.confirm('保存版本已更新。仍要用当前草稿和设置覆盖它？')) return;
        const value = { text: draft.value, ...options.read() };
        saving = true;
        refresh();
        try {
            const { version } = await ctx.store.write(value, saved.version);
            if (signal.aborted) return;
            saved = { value, version };
            baseline = value;
            changedElsewhere = false;
        } finally {
            saving = false;
            if (!signal.aborted) refresh();
        }
    }
    function restore() {
        if (options.presets.busy()) throw Error('请等预设保存完成。');
        const latest = ctx.store.read();
        const value = readDraft(latest.value);
        if (!doc.defaultView.confirm('放弃未保存的草稿和设置修改，重新读取保存版本？')) return;
        saved = latest;
        baseline = value;
        changedElsewhere = false;
        draft.value = value.text;
        options.load(value);
        previousDraft = undefined;
        changed();
    }
    function replaceDraft(text) {
        if (draft.value === text) return;
        if (draft.value && !doc.defaultView.confirm('用这段文字替换当前草稿？')) return;
        previousDraft = draft.value;
        draft.value = text;
        changed();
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
        undoButton.disabled = false;
        report('已填入聊天输入框，尚未发送。');
    }
    function cancelWaiting() {
        generation?.abort();
        generation = null;
        stop.hidden = true;
        suggest.disabled = expand.disabled = expandInput.disabled = !available;
        candidates.inert = false;
    }
    function invalidate() {
        cancelWaiting();
        batch = null;
        candidates.replaceChildren();
    }
    function changed() {
        if (signal.aborted) return;
        invalidate();
        report();
        refresh();
    }
    async function generate(withDraft, fromInput = false) {
        const { settings, style } = options.read();
        const presets = options.presets.verify();
        const directions = sampleDirections(settings);
        let input;
        try { input = ctx.host.input(); }
        catch (error) { if (fromInput) throw error; }
        const source = { input, expanded: withDraft };
        const recent = sources(ctx.host, floor, settings);
        const originalsRows = originals?.rows() || [];
        const selected = combinedReference(reference, originalsRows, ctx.host, () => {
            signal.throwIfAborted();
            assertCurrent();
        });
        source.reference = selected;
        function checkSources() {
            assertCurrent();
            options.presets.verify();
            selected?.assertActive();
            if (JSON.stringify(recent) !== JSON.stringify(sources(ctx.host, floor, settings))) {
                candidates.replaceChildren();
                throw new Error('参考消息已变化，请重新生成。');
            }
        }
        const prompt = buildPrompt({
            draft: fromInput ? input.body ?? input.value : withDraft ? draft.value : undefined,
            recent, style, settings, references: selected?.items, directions, presets,
        });
        reference = undefined;
        originals?.clear();
        showReferences();
        checkSources();
        cancelWaiting();
        const task = new AbortController();
        generation = task;
        suggest.disabled = expand.disabled = expandInput.disabled = true;
        candidates.inert = true;
        stop.hidden = false;
        report('正在等待候选…');
        try {
            function verifyRequest() {
                task.signal.throwIfAborted();
                checkSources();
                if (fromInput && ctx.host.input().value !== input.value) throw Error('原输入已经修改，请重新扩写。');
            }
            const verify = originalsRows.length ? () => selected.verify(verifyRequest) : selected?.verify;
            if (originalsRows.length) await verify();
            verifyRequest();
            const result = await ctx.host.generate(prompt, { signal: task.signal, assertActive: verifyRequest,
                verify });
            if (task.signal.aborted) return;
            verifyRequest();
            const texts = parseChoices(result, settings.count);
            candidates.replaceChildren();
            batch = source;
            report(texts.length < settings.count ? '已保留 ' + texts.length + ' 条有效候选。' : '');
            for (const [index, choice] of texts.entries()) {
                const { text } = choice;
                const card = add(candidates, 'div', 'panel stack');
                add(card, 'strong', '', directions[choice.index] || '候选 ' + (index + 1));
                async function use(action) {
                    if (generation) return;
                    try {
                        if (selected) await selected.verify();
                        if (signal.aborted || generation || !candidates.contains(card)) return;
                        checkSources();
                    } catch (error) {
                        if (!candidates.contains(card)) return;
                        candidates.replaceChildren();
                        throw error;
                    }
                    return action();
                }
                const copy = add(card, 'div', '', text);
                copy.style.whiteSpace = 'pre-wrap';
                copy.style.overflowWrap = 'anywhere';
                const row = add(card, 'div', 'row');
                button(row, '填入输入框', 'fill-' + index, () => use(() => fill(text, source)), 'primary');
                button(row, '用作草稿', 'choose-' + index, () => use(() => replaceDraft(text)));
                button(row, '朗读本条', 'speak-' + index, () => use(() => speakOnce(text)), 'quiet');
            }
            updateSpeech();
        } catch (error) {
            if (!task.signal.aborted) throw error;
        } finally {
            if (generation === task) {
                generation = null;
                stop.hidden = true;
                candidates.inert = false;
                suggest.disabled = expand.disabled = expandInput.disabled = !available;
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
        try { batch?.reference?.assertActive(); }
        catch { invalidate(); report('候选引用的资料已失效，请重新选择。', true); }
        updateSpeech();
        showReferences();
    });
    function reset() {
        if (signal.aborted) return;
        sourceEpoch++;
        reference = undo = null;
        originals?.clear();
        undoButton.disabled = true;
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
        unsubscribe();
        ctx.signal.removeEventListener('abort', cleanup);
        page.remove();
    }
    ctx.signal.addEventListener('abort', cleanup, { once: true });
    return cleanup;
}

