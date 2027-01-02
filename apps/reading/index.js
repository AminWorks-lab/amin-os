import { createPlayer, plan } from './speech.js';
import { mountScript } from './script.js';
import { mountService } from './service.js';
import { mountHistory, sourceFor } from './history.js';
import { readingPreferences } from './presets.js';

function clean(value) {
    const number = (v, min, max, fallback = 1) => Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
    return {
        text: typeof value?.text === 'string' ? value.text : '',
        voice: typeof value?.voice === 'string' ? value.voice : '',
        rate: number(value?.rate, 0.5, 2),
        volume: number(value?.volume, 0, 2),
        engine: value?.engine === 'legacy' ? 'legacy' : 'local',
        pauseMs: number(value?.pauseMs, 0, 5000, 0),
        dialogueRate: number(value?.dialogueRate ?? value?.rate, 0.5, 2),
        dialogueVolume: number(value?.dialogueVolume ?? value?.volume, 0, 2),
        dialoguePauseMs: number(value?.dialoguePauseMs, 0, 5000, 0),
    };
}

export function activate(ctx) {
    ctx.assertActive();
    const { scratch, store, signal } = ctx;
    const draft = scratch.draft ??= {};
    let conflict;
    function reconcile(saved, discard = false) {
        if (!draft.dirty || discard) {
            const data = clean(saved.value);
            Object.assign(draft, data, { version: saved.version, dirty: false,
                settingsDirty: false, savedText: data.text, textConflict: false });
        }
        conflict = draft.version !== saved.version ? saved.version : undefined;
    }
    reconcile(store.read());
    let state = { active: false, paused: false, message: '等待朗读' };
    let render, renderSave, unmount, disposed = false, saving = false;
    let legacy, floorTimer;
    function update(next) {
        if (!next.active) clearInterval(floorTimer);
        state = next;
        render?.();
    }
    const player = createPlayer(globalThis, update);
    function stopPlayback(message = '已停止') {
        legacy?.abort();
        legacy = undefined;
        player.stop();
        update({ active: false, paused: false, message });
    }
    function active() {
        if (disposed || signal.aborted) throw Error('本次朗读已失效。');
        ctx.assertActive();
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        signal.removeEventListener('abort', dispose);
        unmount?.();
        stopPlayback();
    }
    signal.addEventListener('abort', dispose, { once: true });

    function mount(root, { floor, action } = {}) {
        active();
        unmount?.();
        if (!saving) reconcile(store.read());
        const view = new AbortController();
        const doc = root.ownerDocument;
        function add(parent, tag, classes, text, id) {
            const el = doc.createElement(tag);
            el.className = classes;
            if (text) el.textContent = text;
            if (id) el.dataset.testid = 'reading-' + id;
            parent.append(el);
            return el;
        }
        const page = add(root, 'div', 'stack');
        const paged = typeof ctx.pages === 'function';
        let tab = 'play';
        const controls = add(page, 'div', 'row');
        function button(parent, label, id, handler, classes = 'quiet') {
            const el = add(parent, 'button', classes, label, id);
            el.type = 'button';
            el.onclick = () => {
                if (view.signal.aborted) return;
                active();
                return handler();
            };
            return el;
        }
        function checkSource() {
            active();
            if (view.signal.aborted) throw Error('窗口已关闭。');
            floor?.assertActive();
        }
        let retry, historyId;
        function invalidate() {
            retry = undefined;
            retryButton.hidden = true;
            if (state.active && !state.linked && !historyId) stopPlayback('朗读内容已更改，请重新开始。');
        }
        function runHistory(operation, id) {
            if (legacy && operation === 'regenerate') {
                status.textContent = '请先结束当前任务，再重新生成。';
                return;
            }
            if (operation === 'regenerate' && !ctx.voice.available()) {
                status.textContent = '请先配置语音服务，再重新生成。';
                return;
            }
            return serviceJob(operation, id);
        }
        async function serviceJob(operation, value, options = {}) {
            stopPlayback();
            const request = legacy = new AbortController();
            historyId = operation === 'play' ? undefined : value;
            const valid = () => legacy === request && !request.signal.aborted && !view.signal.aborted;
            function onStatus({ phase, message }) {
                if (valid()) update({ active: phase !== 'idle', paused: phase === 'paused', loading: phase === 'loading', message });
            }
            onStatus({ phase: 'loading', message: operation.startsWith('replay') ? '正在读取音频…' : '等待本次合成确认…' });
            function result(data) {
                if (!valid() || !data) return;
                if (data.retryId) {
                    retry = { id: data.retryId, history: !!historyId };
                    retryButton.textContent = '补生成未完成的 ' + data.failed + ' 段';
                    retryButton.hidden = false;
                } else if (data.total && operation !== 'replay') {
                    retry = undefined;
                    retryButton.hidden = true;
                }
                if (data.total) {
                    const message = data.retryId ? '已完成 ' + (data.total - data.failed) + '/' + data.total + ' 段，补生成不会重复已完成的段落。' :
                        options.generateOnly || operation === 'regenerate' ? '已生成 ' + data.total + ' 段，可在本机音频库重听。' : '朗读完成。';
                    onStatus({ phase: 'idle', message: message + (data.temporary ? '其中 ' + data.temporary + ' 段仅本次会话可用。' : '') });
                }
            }
            try {
                const data = await ctx.voice[operation](value, {
                    ...options, signal: request.signal, onStatus,
                    assertActive: historyId || options.history ? active : checkSource,
                });
                result(data);
                if (state.active) onStatus({ phase: 'idle', message: '操作已结束。' });
            } catch (error) {
                if (error?.retryId) result(error);
                else onStatus({ phase: 'idle', message: error?.name === 'AbortError' ? '已取消朗读。' :
                    error?.message || '操作失败，请检查语音服务与播放权限。' });
            } finally {
                if (valid()) {
                    legacy = historyId = undefined;
                    history?.refresh();
                }
            }
        }
        function start(generateOnly = false) {
            try {
                checkSource();
                const selected = script.selected();
                if (!selected.length) throw Error('没有可朗读的内容，请检查文字和段落选择。');
                if (play.disabled) throw Error(info.textContent);
                if (legacy) return;
                if (draft.engine === 'legacy') return serviceJob('play', plan(selected, draft), {
                    generateOnly, source: sourceFor(floor, selected),
                });
                if (generateOnly) throw Error('浏览器本机朗读不支持生成文件。');
                stopPlayback();
                historyId = undefined;
                player.play(selected, draft, view.signal, undefined, checkSource);
                if (floor && !legacy && state.active) floorTimer = setInterval(() => {
                    try { checkSource(); }
                    catch { stopPlayback('原楼层已变化，请重新打开。'); }
                }, 300);
            } catch (error) { status.textContent = error.message; }
        }
        const play = button(controls, floor ? '朗读这楼' : '朗读本页', 'play', start, 'primary');
        const pause = button(controls, '暂停', 'pause', () => legacy ? ctx.voice.toggle() : player.toggle());
        const stop = button(controls, '停止', 'stop', () => stopPlayback());
        const generate = button(controls, '仅生成', 'generate', () => start(true));
        const retryButton = button(controls, '补生成', 'retry', () => {
            if (!retry || state.active) return;
            try { if (!retry.history) checkSource(); }
            catch (error) { status.textContent = error.message; return; }
            return serviceJob('play', [], { generateOnly: true, retryId: retry.id, history: retry.history });
        });
        retryButton.hidden = true;
        const status = add(page, 'div', 'notice', '', 'status');
        status.setAttribute('role', 'status');
        function transport() {
            // Keep pause and stop reachable when editing voices during playback.
            controls.hidden = tab !== 'play' && !state.active;
            status.hidden = tab !== 'play' && tab !== 'history' && !state.active;
        }
        render = () => {
            transport();
            pause.disabled = !state.active || !!state.loading;
            stop.disabled = !state.active;
            retryButton.disabled = state.active;
            pause.textContent = state.paused ? '继续' : '暂停';
            status.textContent = state.message;
        };
        render();
        const ui = { page, add, button, paged, signal: view.signal, voice: ctx.voice,
            preferences: readingPreferences(ctx.preferences, view.signal) };
        const info = add(page, 'div', 'muted', '', 'availability');
        const scriptPanel = add(page, 'div', 'stack');
        const script = mountScript({ ...ui, page: scriptPanel, floor, draft, edit, invalidate });
        const settings = add(page, paged ? 'div' : 'details', '', '', 'settings');
        if (!paged) add(settings, 'summary', '', '语音引擎与对话、旁白设置');
        const panel = add(settings, 'div', 'stack panel');
        const engine = add(add(panel, 'label', 'field', '主动播放使用'), 'select', '', '', 'engine');
        add(engine, 'option', '', '浏览器本机声音').value = 'local';
        add(engine, 'option', '', '语音服务（可沿用旧版配置）').value = 'legacy';
        engine.value = draft.engine;
        engine.onchange = () => { invalidate(); edit('engine', engine.value); refresh(); updateLevels(); };
        add(panel, 'span', 'muted', '联动只用浏览器本机声音，不能生成文件。语音服务按段合成，每次发送前确认，音频和选段保存在本机。');
        const servicePanel = paged && ctx.voice?.settings && ctx.voice.configure
            ? add(page, 'div', 'stack', '', 'service') : null;
        const enterService = mountService({ ...ui, panel: servicePanel || panel, applied(useService) {
            invalidate();
            if (useService) {
                engine.value = 'legacy';
                edit('engine', engine.value);
            }
            refresh();
            updateLevels();
        } });
        const voices = add(panel, 'div', 'row');
        const voice = add(add(voices, 'label', 'field stretch', '本机声音'), 'select', '', '', 'voice');
        button(voices, '刷新声音', 'refresh', refresh);
        function refresh() {
            if (view.signal.aborted) return;
            voice.replaceChildren();
            add(voice, 'option', '', '自动选择（中文优先）').value = '';
            const list = player.voices();
            for (const v of list) add(voice, 'option', '', v.name + ' · ' + v.lang).value = v.voiceURI;
            if (draft.voice && !list.some(v => v.voiceURI === draft.voice)) {
                add(voice, 'option', '', '上次选择的声音不可用').value = draft.voice;
            }
            voice.value = draft.voice;
            generate.hidden = draft.engine !== 'legacy' || !ctx.voice?.history;
            if (draft.engine === 'legacy') {
                const prior = ctx.voice?.available();
                generate.disabled = play.disabled = !prior;
                info.textContent = prior ? prior.name + ' · ' + prior.destination :
                    servicePanel ? '请在「服务方案」配置语音服务，或在「声音」改用本机声音。' : '请配置语音服务，或改用浏览器本机声音。';
                return;
            }
            try {
                const selected = player.choose(draft.voice);
                info.textContent = '下次使用 ' + selected.name + ' · 只使用浏览器标记为本机的声音。';
                play.disabled = false;
            } catch (error) {
                info.textContent = error.message + (list.length ? '请改选本机声音或自动选择。' : '') +
                    (servicePanel ? '也可在「服务方案」配置语音服务。' : ctx.voice?.configure ? '也可配置语音服务。' : '');
                play.disabled = true;
            }
        }
        voice.onchange = () => { edit('voice', voice.value); refresh(); };
        refresh();
        globalThis.speechSynthesis?.addEventListener?.('voiceschanged', refresh);
        const gainNotice = add(panel, 'div', 'muted', '', 'gain-notice');
        const profiles = add(panel, 'div', 'pair');
        const restoreSliders = [];
        function updateLevels() {
            gainNotice.textContent = draft.engine !== 'legacy' ? '浏览器本机声音及自动朗读音量上限为 100%。' :
                ctx.voice?.supportsGain?.() ? '服务音频可放大至 200%。高增益可能失真，请从较低音量开始。下载文件不含播放增益。' :
                '此环境不支持 Web Audio 增益，音量上限为 100%。';
            restoreSliders.forEach(restore => restore());
        }
        let sliders;
        function slider(key, label, min, max, step, format) {
            const field = add(sliders, 'label', 'field');
            const output = add(field, 'span', '', label + format(draft[key]));
            const input = add(field, 'input', '', '', key);
            Object.assign(input, { type: 'range', min, max, step, value: draft[key] });
            const volume = key === 'volume' || key === 'dialogueVolume';
            restoreSliders.push(() => {
                const limit = volume && draft.engine === 'legacy' && ctx.voice?.supportsGain?.() ? 2 : max;
                input.max = limit;
                input.value = Math.min(draft[key], limit);
                output.textContent = label + format(Number(input.value)) +
                    (draft[key] > limit ? '（已存 ' + format(draft[key]) + '）' : '');
            });
            input.oninput = () => {
                edit(key, Math.min(Number(input.max), Number(input.value)));
                output.textContent = label + format(draft[key]);
            };
        }
        for (const dialogue of [false, true]) {
            sliders = add(profiles, 'div', 'stack');
            add(sliders, 'strong', '', dialogue ? '对话' : '旁白');
            slider(dialogue ? 'dialogueRate' : 'rate', '语速 ', 0.5, 2, 0.1, v => v.toFixed(1) + '×');
            slider(dialogue ? 'dialogueVolume' : 'volume', '音量 ', 0, 1, 0.05, v => Math.round(v * 100) + '%');
            slider(dialogue ? 'dialoguePauseMs' : 'pauseMs', '段后停顿 ', 0, 5000, 100, v => v + ' 毫秒');
        }
        updateLevels();

        const saveArea = add(page, 'div', 'stack');
        const footer = add(saveArea, 'div', 'row');
        const save = button(footer, floor ? '保存本聊天设置' : '保存文本与设置', 'save', commit);
        const receipt = add(footer, 'span', 'muted', '', 'receipt');
        receipt.setAttribute('role', 'status');
        const resolve = add(saveArea, 'div', 'row');
        const reload = button(resolve, floor ? '重读已保存的设置' : '重读已保存版本', 'reload', () => {
            if (saving || !hasConflict()) return;
            if (!doc.defaultView.confirm(floor ? '放弃本地设置修改？独立文本草稿会保留。' : '放弃本地草稿和设置修改，读取已保存版本？')) return;
            active();
            const pending = floor && draft.text !== draft.savedText ? draft.text : undefined;
            const baseline = draft.savedText;
            const unresolved = draft.textConflict;
            reconcile(store.read(), true);
            if (pending !== undefined && pending !== draft.savedText) {
                draft.text = pending;
                draft.dirty = true;
                draft.textConflict = unresolved || baseline !== draft.savedText;
            }
            if (!floor) script.restore();
            engine.value = draft.engine;
            updateLevels();
            refresh();
            sync();
        });
        const overwrite = button(resolve, floor ? '用本地设置覆盖' : '用本地版本覆盖', 'overwrite', () => {
            if (saving || !hasConflict() || !changed()) return;
            if (doc.defaultView.confirm(floor ? '覆盖已保存的朗读设置？已保存的正文会保留。' : '用当前文本和设置覆盖已保存版本？')) commit(true);
        });
        function edit(key, value) {
            if (view.signal.aborted) return;
            active();
            draft[key] = value;
            draft.dirty = true;
            if (key !== 'text') draft.settingsDirty = true;
            sync();
        }
        function changed() { return floor ? draft.settingsDirty : draft.dirty; }
        function hasConflict() { return conflict !== undefined || (!floor && draft.textConflict); }
        function sync(failed = false) {
            save.disabled = saving || !changed() || hasConflict();
            resolve.hidden = !hasConflict();
            reload.disabled = saving;
            overwrite.disabled = saving || !changed();
            receipt.textContent = failed ? '保存未确认，草稿仍在。请检查当前聊天和资料版本。' :
                saving ? '正在保存…' : hasConflict() ? '已保存版本有更新，本地修改仍保留。请选择重读或覆盖。' :
                changed() ? '有未保存的更改' :
                draft.version ? '已保存到本聊天' : '仅在本聊天保存';
        }
        renderSave = sync;
        sync();
        async function commit(confirmed = false) {
            if (saving || !changed() || (hasConflict() && !confirmed)) return;
            active();
            const latest = store.read();
            if (latest.version !== (confirmed ? conflict ?? draft.version : draft.version)) {
                reconcile(latest);
                sync();
                return;
            }
            const content = clean(draft);
            if (floor) content.text = clean(latest.value).text;
            saving = true;
            sync();
            try {
                const result = await store.write(content, latest.version);
                active();
                conflict = undefined;
                draft.version = result.version;
                if (floor && draft.text === draft.savedText) draft.text = content.text;
                draft.textConflict = !!floor && draft.text !== content.text && (draft.textConflict || draft.savedText !== content.text);
                draft.savedText = content.text;
                draft.settingsDirty = Object.keys(content).some(key => key !== 'text' && content[key] !== draft[key]);
                draft.dirty = draft.settingsDirty || content.text !== draft.text;
                saving = false;
                renderSave?.();
            } catch {
                saving = false;
                if (disposed) return;
                try { reconcile(store.read()); } catch { /* The host may have closed this session. */ }
                renderSave?.(conflict === undefined);
            }
        }
        const library = paged && ctx.voice?.history ? add(page, 'div', 'stack') : page;
        const history = mountHistory({ ...ui, page: library, floor, active, run: runHistory, stop(id) {
            if (historyId === id) stopPlayback();
        } });
        const tabs = [
            { key: 'play', label: '朗读', panel: [play, generate, retryButton, info, scriptPanel] },
            { key: 'sound', label: '声音', panel: settings },
        ];
        if (servicePanel) tabs.push({ key: 'service', label: '服务方案', panel: servicePanel });
        if (history) tabs.push({ key: 'history', label: '录音', panel: library });
        ctx.pages?.(page, {
            prefix: 'reading', label: '朗读', initial: 'play', tabs,
            onChange(key, prev) {
                if (view.signal.aborted) return;
                tab = key;
                saveArea.hidden = key !== 'play' && key !== 'sound';
                transport();
                if (prev === 'history') history.leave();
                if (key === 'history') history.enter();
                if (key === 'service') enterService();
            },
        });
        unmount = () => {
            if (view.signal.aborted) return;
            render = renderSave = unmount = undefined;
            globalThis.speechSynthesis?.removeEventListener?.('voiceschanged', refresh);
            if (legacy) stopPlayback();
            view.abort();
            page.remove();
        };
        if (floor && action === 'play') start();
        return unmount;
    }
    return {
        mount, dispose,
        commands: {
            'speech.speak@1': async ({ text }, { signal: request, finished }) => {
                active();
                if (request?.aborted) throw Error('本次朗读已取消。');
                if (typeof text !== 'string' || !text.trim()) throw Error('请传入要朗读的文字。');
                if (legacy) {
                    player.choose(draft.voice);
                    stopPlayback();
                }
                player.play(text, draft, request, finished, active);
                return { accepted: true };
            },
        },
    };
}
