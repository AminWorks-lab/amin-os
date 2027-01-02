import { libraries } from './shared.js';
import { renderLibrary } from './library-view.js';
import { renderEffects, launchForm, promptPage } from './records-view.js';
import { tiles } from './model.js';

export function mountEditor(root, options) {
    const { signal, readOnly, value, change, host = {}, preferences, notice = () => {} } = options;
    if (signal?.aborted) return () => {};
    const doc = root.ownerDocument, controller = new AbortController();
    let closed = false, writing = false, pageVersion = 0, dirty = false, revision = 0;
    const newId = options.newId ?? (() => crypto.randomUUID());
    const library = libraries({ ...options, newId }, controller.signal);
    let rendering, loading = 0;
    const inputs = new Map();
    let invalid;
    function clearFieldError() {
        invalid?.el.removeAttribute?.('aria-invalid');
        invalid?.message.remove?.();
        invalid = undefined;
    }
    function showFieldError(error) {
        const key = error.effectField;
        const el = key && (inputs.get('use-' + key) ?? inputs.get(key) ??
            (key === 'target' && inputs.get('recipient')));
        if (!el || !page.contains(el)) return;
        clearFieldError();
        for (let node = el.parentNode; node && node !== page; node = node.parentNode)
            if (node.tagName === 'DETAILS') node.open = true;
        el.setAttribute?.('aria-invalid', 'true');
        invalid = { el, message: add(el.parentNode ?? page, 'span', error.message, 'notice error') };
        el.focus?.({ preventScroll: true });
        el.scrollIntoView?.({ block: 'center' });
    }

    function add(parent, tag, content = '', classes = '', key = '') {
        const el = doc.createElement(tag);
        if (classes) el.className = classes;
        if (key) el.dataset.testid = 'effects-' + key;
        if (content) el.textContent = content;
        parent.append(el);
        return el;
    }
    const page = add(root, 'div', '', 'stack', 'editor');
    const active = () => !closed && !signal?.aborted && root.contains(page) && root.isConnected !== false;
    const panel = parent => add(parent, 'section', '', 'panel stack');
    const line = parent => add(parent, 'div', '', 'row');
    const note = (parent, content, key) => add(parent, 'div', content, 'sub', key);
    function details(parent, label, body) {
        const section = add(parent, 'details', '', 'stack');
        add(section, 'summary', label);
        if (body) {
            const el = note(section, body);
            el.style.whiteSpace = 'pre-wrap';
        }
        return section;
    }
    function checkLive(pageId, stamp) {
        if (!active() || pageId !== pageVersion || stamp !== revision) throw Error('编辑内容已变化，请重新确认。');
    }
    function guard() {
        const pageId = pageVersion, stamp = revision;
        return () => checkLive(pageId, stamp);
    }
    function button(parent, label, key, action, classes = '', available = () => true) {
        if (readOnly) return;
        const el = add(parent, 'button', label, classes, key);
        el.type = 'button';
        el.disabled = !available();
        const pageId = pageVersion;
        el.onclick = async () => {
            if (!active() || !page.contains(el) || writing || el.disabled) return;
            el.disabled = true;
            try { await action(); }
            catch (err) {
                if (active() && pageId === pageVersion) {
                    notice(err.message || '操作未完成。', true);
                    showFieldError(err);
                }
            } finally { if (page.contains(el)) el.disabled = !available(); }
        };
        return el;
    }
    function field(parent, label, key, initial = '', type = 'input', update) {
        const tick = type === 'check', choices = Array.isArray(type), search = type === 'search';
        const wrap = add(parent, 'label', '', tick ? 'check' : 'field');
        if (!tick && !search) add(wrap, 'span', label);
        const el = add(wrap, choices ? 'select' : tick || search ? 'input' : type, '', '', key);
        inputs.set(key, el);
        if (choices) {
            for (const [v, title] of type) add(el, 'option', title).value = v;
        } else if (search) {
            el.type = 'search';
            el.placeholder = label;
            el.setAttribute?.('aria-label', label);
        } else if (tick || type === 'input') el.type = tick ? 'checkbox' : 'text';
        if (tick) {
            el.checked = initial;
            add(wrap, 'span', label);
        } else el.value = initial;
        el[choices || tick ? 'onchange' : 'oninput'] = () => {
            if (!active() || !page.contains(el) || writing || readOnly) return;
            if (invalid?.el === el || (invalid && key === 'use-mode')) {
                clearFieldError();
                notice('');
            }
            revision++;
            if (update) return update(tick ? el.checked : el.value);
            else dirty = true;
        };
        return el;
    }

    async function ask(title, description, preview, accept, dangerous = false) {
        const verify = guard();
        const ok = await options.confirm({ title, description, preview, accept, dangerous, signal: controller.signal });
        verify();
        return ok;
    }
    async function go(render) {
        if (dirty && !await ask('离开编辑？', '这张表单的修改还没有采用。', '', '放弃修改', true)) return;
        if (invalid) clearFieldError();
        if (!library.available || library.ready) notice('');
        show(render);
    }
    function show(render) {
        if (!active()) return;
        pageVersion++;
        inputs.clear();
        invalid = undefined;
        rendering = render;
        dirty = false;
        page.replaceChildren();
        if (!readOnly) {
            const tabs = line(page);
            for (const [label, key, fn] of [['生效记录','records',renderEffects],['能力库','library',renderLibrary],
                ['正文预览','preview',promptPage]]) {
                button(tabs, label, key, () => go(fn), render === fn ? 'primary' : '');
            }
        }
        render(ui);
    }
    async function savePrefs(next, render = renderLibrary, message, area = library.target, switchTo) {
        if (!active() || writing || readOnly) return;
        options.assertActive?.();
        writing = true;
        page.inert = true;
        try {
            await library.write(next,area);
            if (!active()) return;
            if (switchTo) {
                library.scope = switchTo;
                library.clearFilters();
            }
            show(render);
            if (area === 'shared') notice(message || '共用库已保存，同账号的聊天均可使用。');
            else notice(preferences ? message || '本聊天的能力库与偏好已单独保存。' :
                '未提供偏好存储，能力库仅本次打开可用，请导出备份。', !preferences);
        } finally {
            writing = false;
            page.inert = false;
        }
    }
    function commit(next) {
        if (!active() || readOnly) return;
        Object.assign(value, next);
        change(value);
        show(renderEffects);
        notice('效果草稿已更新，请保存当前候选。');
    }
    async function record(next, request = {}) {
        if (!active() || readOnly) return false;
        const check = guard();
        if (options.saveEffect) return options.saveEffect(next, { ...request, check });
        // Standalone editors may lack the workspace transaction.
        if (request.title && !await ask(request.title, request.description, request.preview,
            request.accept, request.dangerous)) return false;
        await request.verify?.();
        check();
        commit(next);
        return true;
    }
    const focus = options.focusId;
    let visible, locating = true;
    function locate(card, id) {
        if (!locating || !visible || focus !== id) return;
        add(card,'span','已定位','badge','focused');
        queueMicrotask(() => {
            if (active() && page.contains(card)) card.scrollIntoView?.({ block: 'center' });
        });
    }
    function initial() {
        visible = focus && tiles(value,library.all).some(row => row.id === focus);
        if (focus && !visible) notice('条目已变化或不可见，已打开生效记录。');
        show(!readOnly && visible && (focus === 'effects:library' || focus.startsWith('skill:')) ? renderLibrary : renderEffects);
        locating = false;
    }
    async function reload(start = false, nextScope = library.ready ? library.scope : 'all') {
        const attempt = ++loading;
        const valid = () => active() && attempt === loading && !writing && !dirty;
        const check = guard();
        try {
            await library.load(() => {
                if (!valid()) throw Error('编辑内容已变化，请重新读取。');
                if (!start) check();
                options.assertActive?.();
            });
            if (start) initial();
            else {
                library.scope = nextScope;
                show(renderLibrary);
            }
        } catch (error) {
            if (!valid()) return;
            if (start) {
                library.scope = 'local';
                initial();
            }
            notice(error.message || '共用库读取失败，请重试。',true);
        }
    }
    function scope(key) {
        if (writing || dirty || key === library.scope && rendering === renderLibrary) return;
        if (key !== 'local' && !library.ready) return reload(false,key);
        loading++;
        library.scope = key;
        show(renderLibrary);
    }
    async function verifySkill(skill) {
        if (library.source(skill) !== 'shared') return;
        const verify = guard();
        await library.verify(skill,verify);
        verify();
        options.assertActive?.();
    }
    const ui = { page, value, host, readOnly, add, panel, line, note, details, field, button, go, show, locate,
        references: options.references, floor: options.floor, assertActive: options.assertActive, library, reload, scope,
        get libraryFilters() { return library.filters; },
        refreshForChecks: options.refreshForChecks, related: options.related,
        ask, guard, savePrefs, record, effectMode: options.effectMode, timing: options.effectTiming,
        upgradePrompt: options.upgradePrompt, notice, get prefs() { return library.prefs(); },
        mark(value = true) { dirty = value; revision++; },
        signal: controller.signal, newId, newLibraryId: () => library.id(), batch: options.batch, verifySkill,
        launch: async skill => {
            if (library.source(skill) === 'shared') await verifySkill(skill);
            return go(current => launchForm(current, skill));
        }, saved: options.saved };
    function close() {
        if (closed) return;
        closed = true;
        signal?.removeEventListener('abort', close);
        controller.abort();
        page.remove();
    }
    close.promptChanged = () => { if (rendering === promptPage) show(promptPage); };
    signal?.addEventListener('abort', close, { once: true });
    if (library.available) {
        note(page,'正在读取共用能力库…','shared-loading');
        button(page,'先用本聊天库','scope-local',()=>scope('local'),'quiet');
        void reload(true);
    } else initial();
    return close;
}
