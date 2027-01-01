import assert from 'node:assert/strict';

// Minimal DOM for native editor handlers. Detached controls keep their own
// methods so tests can exercise events arriving after a replacement.
class Element {
    constructor(tag, doc) {
        this.tagName = tag;
        this.ownerDocument = doc;
        this.children = [];
        this.dataset = {};
        this.style = {};
        this.attributes = {};
        this.label = '';
        this.classList = { toggle: (name, enabled) => {
            const names = new Set((this.className ?? '').split(/\s+/u).filter(Boolean));
            if (enabled) names.add(name); else names.delete(name);
            this.className = [...names].join(' ');
        } };
    }
    set textContent(value) { this.replaceChildren(); this.label = String(value); }
    get textContent() { return this.label + this.children.map(n => n.textContent).join(''); }
    append(...nodes) {
        for (const node of nodes) {
            node.remove();
            this.children.push(node);
            node.parentNode = this;
        }
    }
    remove() {
        const parent = this.parentNode;
        if (parent) parent.children.splice(parent.children.indexOf(this), 1);
        this.parentNode = null;
    }
    replaceChildren(...nodes) {
        this.children.forEach(n => { n.parentNode = null; });
        this.children = [];
        this.label = '';
        this.append(...nodes);
    }
    contains(other) { return this === other || this.children.some(node => node.contains(other)); }
    setAttribute(key, value) {
        this.attributes[key] = value;
        if (key === 'data-testid') this.dataset.testid = value;
    }
    flatten() { return [this, ...this.children.flatMap(n => n.flatten())]; }
    querySelector(selector) {
        const key = selector.match(/^\[data-testid="(.+)"\]$/u)?.[1];
        assert.ok(key, selector);
        return this.flatten().find(n => n.dataset.testid === key);
    }
    focus() { this.ownerDocument.activeElement = this; }
    getScreenCTM() { return { a: 1, d: 1 }; }
}

export function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { resolve, reject, promise };
}

export function prefs(initial = null) {
    let value = initial, version = 0;
    return {
        read: () => ({ value: structuredClone(value), version }),
        async write(next, expected) {
            if (version !== expected) throw Error('设置已变化。');
            value = structuredClone(next);
            return { version: ++version };
        },
    };
}

export function fixture(prefix, mount, value, options = {}) {
    const doc = {
        createElement(tag) { return new Element(tag, this); },
        createElementNS(ns, tag) { assert.equal(ns, 'http://www.w3.org/2000/svg'); return this.createElement(tag); },
    };
    const controller = new AbortController(), changes = [], notices = [], confirmations = [];
    const root = doc.createElement('main');
    let id = 0;
    const dispose = mount(root, { signal: controller.signal, value, saved: structuredClone(value),
        change(next) { assert.equal(next, value); changes.push(structuredClone(next)); },
        notice(message, error = false) { notices.push({ message, error }); },
        newId: () => prefix + '-' + ++id,
        confirm: async message => { confirmations.push(message); return true; },
        ...options });
    function find(id) { return root.querySelector('[data-testid="' + prefix + '-' + id + '"]'); }
    function get(id) { const node = find(id); assert.ok(node, '应能找到 ' + id); return node; }
    function fill(key, value, blur = true) {
        const input = get(key);
        if (input.type === 'checkbox') input.checked = value; else input.value = value;
        if (input.oninput) input.oninput();
        if (blur && input.onchange) input.onchange();
    }
    return { controller, root, value, changes, notices, confirmations, dispose, get, find, fill,
        click: key => get(key).onclick(), last: () => notices.at(-1)?.message ?? '' };
}
