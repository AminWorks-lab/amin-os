import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { activate } from '../apps/extensions/index.js';
import { change, parsePackage, readWorkshop, MAX_BYTES } from '../apps/extensions/model.js';

const sample = suffix => readFileSync(new URL('../docs/sample-app/scene-notes' + suffix + '.json', import.meta.url), 'utf8');
const v1 = parsePackage(sample('')), v2 = parsePackage(sample('-1.1'));
const id = v1.id;
const installed = change(null, 'install', id, v1);
const values = { title: '驿站', day: '3', phase: '交涉', next: '等来人', ended: true };
const saved = change(installed, 'save', id, values);

test('本地小应用的不同版本、启停、卸载保留、重装和独立清除', () => {
    const other = { ...v1, id: 'another.notes' };
    const data = change(saved, 'install', other.id, other);
    const disabled = change(data, 'disable', id);
    assert.throws(() => change(disabled, 'save', id, {}));
    const updated = change(disabled, 'install', id, v2);
    assert.equal(updated.entries[0].state, 'disabled');
    assert.deepEqual(updated.entries[0].values, { ...values, clue: '' });
    const removed = change(change(updated, 'enable', id), 'uninstall', id);
    assert.throws(() => change(removed, 'save', id, {}));
    const restored = change(removed, 'restore', id);
    assert.equal(restored.entries[0].values.title, '驿站');
    assert.equal(change(restored, 'clear', id).entries[0].values.title, '');
    assert.deepEqual(change(removed, 'clear', id).entries, [data.entries[1]]);
    assert.equal(saved.entries[0].pkg.version, '1.0.0');
    assert.equal(change(change(saved, 'uninstall', id), 'install', id, v2).entries[0].state, 'enabled');
});

test('拒绝脚本、HTML、宿主和网络声明、异常选项、原型字段、无效 ID 和超限文件', () => {
    const bad = [
        { script: 'run()' }, { html: '<div>' }, { name: '<b>标记</b>' }, { description: 'abc\u202edef' },
        { permissions: ['chat'] }, { url: 'https://example.invalid/' }, { id: 'amin.reading' }, { id: 'constructor.x' },
        { fields: [{ id: 'constructor', type: 'text', label: '危险' }] },
        { fields: [{ ...v1.fields[0], oninput: 'go' }] }, { fields: [{ ...v1.fields[0], type: 'iframe' }] },
        { fields: [{ ...v1.fields[2], options: ['a', 'a'] }] }, { fields: [v1.fields[0], v1.fields[0]] },
        { format: 'amin.form/2' }, { version: '1.0.0-beta' }, { fields: [] },
    ];
    for (const patch of bad) assert.throws(() => parsePackage(JSON.stringify({ ...v1, ...patch })));
    assert.throws(() => parsePackage(sample('').replace('{', '{"__proto__":{},')));
    assert.throws(() => parsePackage(' '.repeat(MAX_BYTES) + sample('')));
    assert.throws(() => parsePackage('not json'));
    assert.equal({}.polluted, undefined);
});

test('不兼容升级、降级和损坏的旧数据均不覆盖', () => {
    const initial = JSON.stringify(saved);
    for (const patch of [
        { dataVersion: 2 }, { version: '0.9.0' }, { version: v1.version },
        { fields: v2.fields.slice(1) },
        { fields: v2.fields.map(f => f.id === 'title' ? { ...f, type: 'textarea' } : f) },
        { fields: v2.fields.map(f => f.id === 'phase' ? { ...f, options: ['探索'] } : f) },
    ]) assert.throws(() => change(saved, 'install', id, { ...v2, ...patch }));
    assert.equal(JSON.stringify(saved), initial);
    assert.throws(() => readWorkshop({ ...saved, format: 2 }));
    assert.throws(() => readWorkshop({ format: 1, entries: [{ pkg: v1, state: 'enabled' }] }));
    for (const patch of [{ day: '0.5' }, { phase: '游玩' }, { ended: 1 }, { title: 'a'.repeat(241) }, { xyz: '' }])
        assert.throws(() => change(saved, 'save', id, { ...values, ...patch }));
});

function chat(value = null) {
    let version = value ? 1 : 0;
    return {
        read: () => ({ value: structuredClone(value), version }),
        async write(next, baseline) {
            await Promise.resolve();
            if (version !== baseline) throw Object.assign(Error('version'), { code: 'CONFLICT' });
            value = structuredClone(next);
            return { version: ++version };
        },
    };
}

function windowFor(store, scratch = {}) {
    const doc = {
        defaultView: { confirm: () => true },
        createElement(tag) {
            return {
                ownerDocument: doc, tag, dataset: {}, children: [], append(el) { this.children.push(el); },
                replaceChildren() { this.children = []; }, setAttribute() {}, remove() {},
            };
        },
    };
    const root = doc.createElement('main'), abort = new AbortController();
    const app = activate({ store, scratch, signal: new AbortController().signal, assertActive() {} });
    if (store) app.mount(root, { viewSignal: abort.signal });
    const find = (key, node = root) => {
        if (node.dataset.testid === 'extensions-' + key) return node;
        for (const child of node.children) {
            const result = find(key, child);
            if (result) return result;
        }
    };
    return {
        find, abort, root,
        click: key => find(key).onclick(),
        input(key, value) {
            const node = find(key);
            if (node.type === 'checkbox') node.checked = value;
            else node.value = value;
            node.oninput();
        },
    };
}

test('窗口实际挂载、预览、安装、填写五种控件、切换聊天、关闭后忽略迟到选包', async () => {
    const a = chat(), b = chat(), view = windowFor(a);
    view.input('paste', sample(''));
    await view.click('preview');
    assert.equal(a.read().version, 0);
    await view.click('install');
    await view.click('open-' + id);
    for (const [key, value] of Object.entries(values)) view.input('field-' + key, value);
    await view.click('save');
    assert.deepEqual(a.read().value, saved);
    assert.equal(windowFor(b).find('open-' + id), undefined);
    const other = windowFor(b);
    const file = other.find('file');
    const pending = Promise.withResolvers();
    file.files = [{ size: 500, text: () => pending.promise }];
    const done = file.onchange();
    other.abort.abort();
    pending.resolve(sample(''));
    await done;
    assert.equal(other.find('install'), undefined);
    assert.equal(b.read().value, null);
});

test('两个窗口并发保存只接受一个版本，另一窗口保留输入并提示冲突', async () => {
    const store = chat(saved), a = windowFor(store), b = windowFor(store);
    await Promise.all([a.click('open-' + id), b.click('open-' + id)]);
    a.input('field-title', '城门');
    b.input('field-title', '营地');
    await Promise.all([a.click('save'), b.click('save')]);
    assert.equal(store.read().version, 2);
    assert.equal(store.read().value.entries[0].values.title, '城门');
    assert.equal(b.find('field-title').value, '营地');
    assert.match(b.find('notice').textContent, /未覆盖/);
    await b.click('reload-form');
    assert.equal(b.find('field-title').value, '城门');
});

test('已关闭窗口的操作不能保存，重新挂载可恢复未提交表单', async () => {
    const store = chat(saved), scratch = {}, a = windowFor(store, scratch);
    await a.click('open-' + id);
    a.input('field-next', '新的线索');
    a.abort.abort();
    await a.click('save');
    assert.equal(store.read().version, 1);
    const b = windowFor(store, scratch);
    assert.equal(b.find('field-next').value, '新的线索');
    await b.click('save');
    assert.equal(store.read().value.entries[0].values.next, '新的线索');
    assert.equal(scratch.draft, undefined);
});


test('真实目录与聊天存储接入，两次会话重新加载后只在原聊天恢复表单', async () => {
    const { catalog, contracts } = await import('../catalog.js');
    const { createDirectory } = await import('../core/directory.js');
    const { openSession } = await import('../core/session.js');
    const { emptyRecord, checkCommit } = await import('../core/storage.js');
    const key = 'amin.extensions';
    const entry = catalog.find(e => e.manifest.id === key);
    assert.deepEqual(entry.manifest.permissions, []);
    assert.deepEqual(entry.manifest.stores, ['chat']);
    const directory = createDirectory([entry], contracts), records = new Map();
    async function open(chatId) {
        const view = windowFor();
        const session = await openSession({
            scope: { key: chatId, label: chatId, assertActive() {} }, directory, contracts,
            signal: view.abort.signal, drafts: new Map(), changed() {}, report() {},
            storage: {
                async load(k) { return structuredClone(records.get(k) ?? emptyRecord(k)); },
                async commit(old, next, verify) {
                    checkCommit(old, next, records.get(old.key));
                    verify();
                    records.set(old.key, structuredClone(next));
                },
            },
        });
        if (!session.snapshot().apps[0].installed) await session.manage(key, 'install');
        await session.mount(key, view.root);
        return view;
    }
    const first = await open('A');
    first.input('paste', sample(''));
    await first.click('preview');
    await first.click('install');
    await first.click('open-' + id);
    first.input('field-title', '江边');
    await first.click('save');
    first.abort.abort();
    const second = await open('B');
    assert.equal(second.find('open-' + id), undefined);
    second.abort.abort();
    const again = await open('A');
    await again.click('open-' + id);
    assert.equal(again.find('field-title').value, '江边');
    again.abort.abort();
});

