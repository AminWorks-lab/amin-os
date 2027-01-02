import test from 'node:test';
import assert from 'node:assert/strict';
import { createBookLibrary } from '../host/worldbooks.js';

const file = name => JSON.stringify(['file', name]);
const card = avatar => JSON.stringify(['card', avatar]);
function library(ctx, signal) {
    return createBookLibrary({ context: () => ctx, assertActive() {}, signal });
}

test('same-name group members with identically named embedded books show distinct file labels', async () => {
    const members = ['x.png', 'y.png'];
    const api = library({
        aminPreview: true, groupId: 1, groups: [{ id: 1, members }],
        characters: members.map(avatar => ({ avatar, name: 'Jane', data: {
            character_book: { name: 'Story', entries: [{ uid: 0, comment: 'Ability', content: avatar }] },
        } })),
    });
    const { books } = await api.list();
    assert.deepEqual(books.map(b => b.sources), members.map(avatar => ['卡内 · Jane · ' + avatar]));
    for (const [index, book] of books.entries()) {
        assert.equal(book.key, card(members[index]));
        assert.equal((await api.read(book.key)).rows[0].text, members[index]);
    }
});

test('catalogue includes unselected files, attached books and card data without reading entries or acquiring writes', async () => {
    const calls = [];
    const ctx = {
        aminPreview: true, characterId: 0,
        chatMetadata: { world_info: 'AI' },
        powerUserSettings: { persona_description_lorebook: '人设' },
        characters: [{ avatar: 'a.png', name: '甲', data: { extensions: { world: 'AI' },
            character_book: { name: '书', get entries() { calls.push('卡内'); return [{ keys: ['水'], content: '水系' }]; } },
        } }],
        getWorldInfoSettings: () => ({ world_info: { charLore: [{ name: 'a', extraBooks: ['附加'] }], globalSelect: ['启用'] } }),
        worldNames: ['AI', '启用', '书'],
        get aminWorldbookTransactionsV1() { assert.fail(); },
        readPreviewWorld(name) { calls.push(name); return { entries: { 0: { key: ['火'], content: '火系', disable: true } } }; },
    };
    const api = library(ctx);
    assert.deepEqual(Object.keys(api).sort(), ['list', 'read']);
    const { books, complete } = await api.list();
    assert.equal(complete, true);
    assert.deepEqual(books.map(b => b.name), ['AI', '人设', '附加', '书', '启用', '书']);
    assert.deepEqual(books[0].sources, ['聊天', '角色 · 甲']);
    assert.equal(books[4].global, true);
    assert.deepEqual(books[5], { name: '书', key: file('书'), embedded: false, sources: [], global: false });
    await assert.rejects(api.read(file('其他')), /变化/);
    assert.deepEqual(calls, []);
    const embedded = await api.read(card('a.png'));
    assert.equal(embedded.rows[0].id, JSON.stringify(['embedded', 'a.png', '书', 'title', '水']));
    const chosen = await api.read(file('书'));
    assert.deepEqual(chosen.rows, [{ id: JSON.stringify(['world', '书', 'id', '0']), uid: '0', title: '火',
        source: '世界书 · 书 · 0', keys: ['火'], enabled: false, text: '火系' }]);
    assert.deepEqual(calls, ['卡内', '书']);
});

test('book reader preserves a 120k entry through its last character', async () => {
    const content = '原'.repeat(119999) + '尾';
    const api = library({ aminPreview: true, chatMetadata: { world_info: 'W' },
        readPreviewWorld: () => ({ entries: [{ uid: 0, content }] }) });
    const { rows } = await api.read(file('W'));
    assert.equal(rows[0].text, content);
});

test('ids survive reorder, ambiguous or unsafe rows stay visible but unavailable, long text is not clipped', async () => {
    const entries = [
        { uid: 0, key: ['', '<img>', '风'], content: 'data: 恢复体力', disabled: true },
        { keys: ['石'], content: '石化', enabled: false },
        { name: '水', content: '一' }, { comment: '水', content: '二' },
        { uid: 2, content: '三' }, { id: '2', content: '四' },
        { content: '无名' }, { uid: 3, content: '<script>' }, { uid: 4, content: 'x'.repeat(2_000_001) },
        { uid: 5, content: 'data:text/html,hello' }, { uid: 6, content: '' },
    ];
    const api = library({ aminPreview: true, chatMetadata: { world_info: 'W' }, readPreviewWorld: () => ({ entries }) });
    assert.equal((await api.list()).complete, false);
    const { rows, token } = await api.read(file('W'));
    assert.equal(rows.length, entries.length);
    assert.equal(rows[0].text, entries[0].content);
    assert.equal(rows[0].title, '风');
    assert.deepEqual(rows[0].keys, ['风']);
    assert.ok(rows.slice(0, 2).every(r => !r.enabled && !r.problem));
    assert.ok(rows.slice(2).every(r => r.problem));
    assert.ok(rows.slice(2, 7).every(r => !r.id));
    assert.equal(rows[8].text, '');
    entries[1].content = '新正文';
    entries.reverse();
    const refreshed = await api.read(file('W'));
    assert.equal(refreshed.token, token);
    assert.equal(refreshed.rows.at(-2).id, rows[1].id);
    assert.equal(refreshed.rows.at(-2).text, '新正文');
});

test('binding and persona changes invalidate tokens even while a file remains in the full catalogue', async () => {
    const ctx = { aminPreview: true, worldNames: ['A'], world_info: { globalSelect: [] },
        userAvatar: 'a.png', powerUserSettings: { persona_description_lorebook: 'A' },
        readPreviewWorld: () => ({ entries: [] }) };
    const api = library(ctx);
    const a = await api.read(file('A'));
    ctx.userAvatar = 'b.png';
    const b = await api.read(file('A'));
    assert.notEqual(a.token, b.token);
    ctx.readPreviewWorld = () => { ctx.world_info.globalSelect.push('A'); return { entries: [] }; };
    await assert.rejects(api.read(file('A')), /变化/);
    ctx.readPreviewWorld = () => ({ entries: [] });
    assert.notEqual((await api.read(file('A'))).token, b.token);
});

test('listing a changed group retires only affected tokens, without opening any book', async () => {
    const group = { id: 1, members: ['a.png'] };
    const calls = [];
    const ctx = {
        aminPreview: true, groupId: 1, groups: [group], worldNames: ['A', 'B'],
        characters: [{ avatar: 'a.png', name: '甲', data: {
            extensions: { world: 'A' },
            character_book: { name: '甲', get entries() { calls.push('embedded'); return []; } },
        } }],
        readPreviewWorld(name) { calls.push(name); return { entries: [] }; },
    };
    const api = library(ctx);
    const tokens = async () => Promise.all([file('A'), card('a.png'), file('B')].map(async key => (await api.read(key)).token));
    const original = await tokens();
    await api.list();
    await api.list();
    assert.deepEqual(await tokens(), original);
    calls.length = 0;
    group.members = [];
    const { books } = await api.list();
    assert.ok(!books.some(book => book.embedded));
    assert.deepEqual(books.find(book => book.name === 'A').sources, []);
    group.members = ['a.png'];
    await api.list();
    assert.deepEqual(calls, []);
    const current = await tokens();
    assert.notEqual(current[0], original[0]);
    assert.notEqual(current[1], original[1]);
    assert.equal(current[2], original[2]);
});

test('cancelled requests discard responses and never read another book', async () => {
    const controller = new AbortController();
    const ctx = { aminPreview: true, worldNames: ['A', 'B'],
        readPreviewWorld(name) {
            assert.equal(name, 'A');
            controller.abort();
            return { get entries() { assert.fail(); } };
        } };
    const api = library(ctx, controller.signal);
    await assert.rejects(api.read(file('A')), { code: 'EXPIRED' });
    await assert.rejects(api.list(), { code: 'EXPIRED' });
});

test('raw host reads call only the read endpoint and only for the chosen file', async t => {
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        calls.push([url, init.method, JSON.parse(init.body), init.mode, init.redirect]);
        return { ok: true, json: async () => ({ entries: [] }) };
    });
    const api = library({ world_names: ['A', 'B'], getRequestHeaders: () => ({}) });
    const { books } = await api.list();
    await api.read(books[1].key);
    assert.deepEqual(calls, [['/api/worldinfo/get', 'POST', { name: 'B' }, 'same-origin', 'error']]);
});
