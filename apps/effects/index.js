import { defaults, validatePreferences } from './library.js';
import { renderLibrary } from './library-view.js';
import { renderEffects, launchForm, promptPage } from './records-view.js';
import { tiles } from './model.js';

export function mountEditor(root, options) {
    const { signal, readOnly, value, change, host = {}, preferences, notice = () => {} } = options;
    if (signal?.aborted) return () => {};
    const doc = root.ownerDocument, controller = new AbortController();
    let closed = false, writing = false, pageVersion = 0, dirty = false, revision = 0;
    const stored = readOnly ? null : preferences?.read();
    let prefs = structuredClone(stored?.value ?? defaults()), version = stored?.version ?? 0;
    validatePreferences(prefs);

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
                if (active() && pageId === pageVersion) notice(err.message || '操作未完成。', true);
            } finally { if (page.contains(el)) el.disabled = !available(); }
        };
        return el;
    }
    function field(parent, label, key, initial = '', type = 'input', update) {
        const tick = type === 'check', choices = Array.isArray(type);
        const wrap = add(parent, 'label', '', tick ? 'check' : 'field');
        if (!tick) add(wrap, 'span', label);
        const el = add(wrap, choices ? 'select' : tick ? 'input' : type, '', '', key);
        if (choices) {
            for (const [v, title] of type) add(el, 'option', title).value = v;
        } else if (tick || type === 'input') el.type = tick ? 'checkbox' : 'text';
        if (tick) {
            el.checked = initial;
            add(wrap, 'span', label);
        } else el.value = initial;
        el[choices || tick ? 'onchange' : 'oninput'] = () => {
            if (!active() || !page.contains(el) || writing || readOnly) return;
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
        show(render);
    }
    function show(render) {
        if (!active()) return;
        pageVersion++;
        dirty = false;
        page.replaceChildren();
        if (!readOnly) {
            const tabs = line(page);
            for (const [label, key, fn] of [['生效记录','records',renderEffects],['能力库','library',renderLibrary],
                ['正文提醒','preview',promptPage]]) {
                button(tabs, label, key, () => go(fn), render === fn ? 'primary' : '');
            }
        }
        render(ui);
    }
    async function savePrefs(next, render = renderLibrary, message = '能力库与偏好已单独保存。') {
        validatePreferences(next);
        writing = true;
        page.inert = true;
        try {
            const result = preferences ? await preferences.write(structuredClone(next), version) : { version };
            if (!active()) return;
            prefs = next;
            version = result.version;
            show(render);
            notice(preferences ? message : '未提供偏好存储，能力库仅本次打开可用，请导出备份。', !preferences);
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
    const focus = options.focusId;
    const visible = focus && tiles(value,prefs).some(row => row.id === focus);
    function locate(card, id) {
        if (pageVersion !== 1 || !visible || focus !== id) return;
        add(card,'span','已定位','badge','focused');
        queueMicrotask(() => {
            if (active() && page.contains(card)) card.scrollIntoView?.({ block: 'center' });
        });
    }
    const ui = { page, value, host, readOnly, add, panel, line, note, details, field, button, go, show, locate,
        references: options.references, floor: options.floor, assertActive: options.assertActive, libraryFilters: {},
        refreshForChecks: options.refreshForChecks, related: options.related,
        ask, guard, savePrefs, commit, notice, get prefs() { return prefs; }, mark(value = true) { dirty = value; revision++; },
        signal: controller.signal, newId: options.newId ?? (() => crypto.randomUUID()), batch: options.batch,
        launch: skill => go(current => launchForm(current, skill)), saved: options.saved };
    function close() {
        if (closed) return;
        closed = true;
        signal?.removeEventListener('abort', close);
        controller.abort();
        page.remove();
    }
    signal?.addEventListener('abort', close, { once: true });
    if (focus && !visible) notice('条目已变化或不可见，已打开生效记录。');
    show(!readOnly && visible && (focus === 'effects:library' || focus.startsWith('skill:')) ? renderLibrary : renderEffects);
    return close;
}
