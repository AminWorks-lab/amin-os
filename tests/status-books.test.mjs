import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/status/index.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
const one = { id: '1', source: '甲', title: '学校', text: '校内资料' };
const two = { id: '2', source: '甲', title: '学生', text: '个人资料' };
const three = { id: '3', source: '乙', title: '住址', text: '住在附近' };

function editor(host) {
    function* nodes(element) {
        yield element;
        for (const child of element.children) yield* nodes(child);
    }
    const doc = {
        createElement() {
            return {
                ownerDocument: doc, dataset: {}, style: {}, children: [],
                append(child) { this.children.push(child); child.parent = this; },
                contains(node) { return [...nodes(this)].includes(node); },
                focus() {},
                querySelector(selector) {
                    return [...nodes(this)].find(node => selector === '[data-testid="' + node.dataset.testid + '"]');
                },
                setAttribute() {},
                replaceChildren() { this.children = []; },
                remove() { this.parent.children = this.parent.children.filter(node => node !== this); },
            };
        },
    };
    const root = doc.createElement();
    const notices = [], controller = new AbortController();
    mountEditor(root, { host, value: { groups: [] }, signal: controller.signal,
        notice: message => notices.push(message), change() { assert.fail('不得写入草稿'); } });
    const get = id => [...nodes(root)].find(node => node.dataset.testid === 'status-' + id);
    const click = async id => { get(id).onclick(); await settle(); };
    return { get, click, notices, leave: () => controller.abort() };
}

test('选书才读正文，筛选跨书多选，预览不发送，发送只使用一次', async () => {
    const reads = [], sends = [];
    const { click, get } = editor({
        listSourceBooks: () => [{ key: 'a', name: '甲' }, { key: 'b', name: '乙' }],
        listSources(kind, ids, book) {
            reads.push([kind, ids, book]);
            if (ids) return [three, one, two].filter(item => ids.includes(item.id));
            return book === 'a' ? [one, two] : [three];
        },
        async generate(prompt, { verify }) { await verify(); sends.push(prompt); return '{"groups":[]}'; },
    });
    await click('open-assistant');
    assert.equal(get('assistant').open, true);
    assert.equal(get('mode').value, 'fill');
    await click('books-world');
    assert.deepEqual(reads, []);
    await click('book-open-0');
    assert.deepEqual(reads, [['world', undefined, 'a']]);
    get('book-filter').value = '校内';
    get('book-filter').oninput();
    await click('book-all');
    assert.equal(get('book-entry-1').checked, false);
    await click('book-open-1');
    get('book-entry-0').checked = true;
    get('book-entry-0').onchange();
    await click('prompt');
    assert.deepEqual(reads.at(-1), ['world', ['1', '3'], undefined]);
    const preview = get('prompt-text').value;
    assert.match(preview, /校内资料.*住在附近/su);
    assert.doesNotMatch(preview, /个人资料/u);
    assert.deepEqual(sends, []);
    await click('generate');
    assert.deepEqual(sends, [preview]);
    assert.equal(get('book-entry-0').checked, false);
    get('instructions').value = '重新建档';
    await click('generate');
    assert.doesNotMatch(sends[1], /校内资料|住在附近/u);
});

test('人设切换、解绑、原文变化时阻止使用旧条目', async () => {
    for (const changed of [[], [{ ...one, binding: 'B' }], [{ ...one, text: '变化', binding: 'A' }]]) {
        let calls = 0;
        const { click, notices } = editor({
            listSourceBooks: () => [{ key: 'a', name: '甲' }],
            listSources(kind, ids) {
                assert.equal(kind, 'world-persona');
                return ids ? changed : [{ ...one, binding: 'A' }];
            },
            generate() { calls++; },
        });
        await click('books-world-persona');
        await click('book-open-0');
        await click('book-all');
        await click('generate');
        assert.equal(calls, 0);
        assert.match(notices.at(-1), /世界书内容或绑定已变化/u);
    }
});

test('换书或离开聊天后丢弃迟到的条目，无书接口仍可选角色和人设', async () => {
    const fallback = editor({ listSources: () => [] });
    assert.ok(!fallback.get('books') && fallback.get('character-load') && fallback.get('identity-load'));
    for (const leave of [false, true]) {
        const wait = Promise.withResolvers();
        const { click, get, leave: close } = editor({
            listSourceBooks: () => [{ key: 'a', name: '甲' }],
            listSources: () => wait.promise,
        });
        await click('books-world');
        await click('book-open-0');
        if (leave) close();
        else await click('books-world-global');
        wait.resolve([one]);
        await settle();
        assert.equal(get('book-entry-0'), undefined);
    }
});
