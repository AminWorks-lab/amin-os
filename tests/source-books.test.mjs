import test from 'node:test';
import assert from 'node:assert/strict';
import { listSources, listSourceBooks } from '../host/sources.js';
import { characterLore, enabledWorlds } from '../host/book-index.js';

const file = name => JSON.stringify(['world', name]);
const embedded = avatar => JSON.stringify(['embedded', avatar]);
const rowId = name => JSON.stringify(['world', name, 'id', '0']);
function preview(ctx) {
    const controller = new AbortController();
    const options = { context: () => ctx, assertActive() {}, signal: controller.signal };
    ctx.aminPreview = true;
    return {
        books: kind => listSourceBooks(kind, options),
        read: (kind, bookKey, ids) => listSources(kind, { ...options, bookKey, ids }),
        stop: () => controller.abort(),
    };
}

test('a disabled twin never inherits the selected row identifier or exposes its content', async () => {
    for (const same of [{ uid: 0 }, { comment:'同名' }]) {
        const a = { ...same, content: '甲' };
        const b = { ...same, disable: true, get content() { assert.fail('read disabled text'); } };
        const entries = [a, { uid: 9, content: '丙' }];
        const { read } = preview({ chatMetadata: { world_info:'书' }, readPreviewWorld: () => ({ entries }) });
        const [chosen, other] = await read('world');
        entries.push(b);
        await assert.rejects(read('world'), { code: 'SOURCE_ID' });
        await assert.rejects(read('world', file('书'), [chosen.id]), { code: 'SOURCE_ID' });
        assert.deepEqual(await read('world', file('书'), [other.id]), [other]);
        a.disable = true;
        entries[2] = { ...same, content: '乙' };
        await assert.rejects(read('world', file('书'), [chosen.id]), { code: 'SOURCE_ID' });
    }
});

test('bound directory reads only names, resolves duplicate embedded labels and excludes stale exports', async () => {
    const calls = [];
    const ctx = {
        groupId: 0, groups: [{ id: 0, members: ['a.png', 'b.png', 'c.png'] }],
        chatMetadata: { world_info: '聊天' },
        world_info: { charLore: [{ name: 'a', extraBooks: ['附加', '聊天'] }] },
        characters: [
            { avatar: 'a.png', data: { extensions: { world: '主书' }, get character_book() { assert.fail(); } } },
            ...['b.png', 'c.png'].map(avatar => ({ avatar, data: { character_book: {
                name: '聊天', get entries() { calls.push(avatar); return [{ id: 0, content: '正文' }]; },
            } } })),
            { avatar: 'other.png', get data() { assert.fail(); } },
        ],
        get worldNames() { assert.fail(); },
        get powerUserSettings() { assert.fail(); },
        readPreviewWorld(name) { calls.push(name); },
    };
    const { books, read } = preview(ctx);
    assert.deepEqual(await books('world'), [
        ...['聊天', '主书', '附加'].map(name => ({ name, key: file(name) })),
        ...['b.png', 'c.png'].map(avatar => ({ name: '聊天 · 卡内 · ' + avatar, key: embedded(avatar) })),
    ]);
    assert.deepEqual(calls, []);
    const [row] = await read('world', embedded('b.png'));
    assert.equal(row.id, JSON.stringify(['embedded', 'b.png', '聊天', 'id', '0']));
    ctx.groups[0].members = ['a.png'];
    assert.deepEqual(await read('world', embedded('b.png'), [row.id]), []);
    assert.deepEqual(calls, ['b.png']);
});

test('world, enabled global and persona books cannot broaden one another through keys or ids', async () => {
    const calls = [];
    const ctx = {
        chatMetadata: { world_info: 'A' },
        powerUserSettings: { persona_description_lorebook: 'C' },
        getWorldInfoSettings() { return { world_info: { globalSelect: ['B'] } }; },
        get worldNames() { assert.fail(); },
        readPreviewWorld(name) { calls.push(name); return { entries: [{ uid: 0, content: name }] }; },
    };
    const { books, read } = preview(ctx);
    for (const [kind, name] of [['world', 'A'], ['world-global', 'B'], ['world-persona', 'C']]) {
        assert.deepEqual(await books(kind), [{ key: file(name), name }]);
        for (const other of ['A', 'B', 'C', 'unbound'].filter(n => n !== name)) {
            assert.deepEqual(await read(kind, file(other)), []);
            assert.deepEqual(await read(kind, file(name), [rowId(other)]), []);
        }
        assert.equal((await read(kind, file(name), [rowId(name)]))[0].text, name);
    }
    await assert.rejects(books('character'), { code: 'SOURCE_KIND' });
    await assert.rejects(read('world', ''), { code: 'SOURCE_ID' });
    assert.deepEqual(calls, ['A', 'B', 'C']);
});

test('single-book lookup and id recheck bypass unrelated broken and oversized books', async () => {
    const calls = [];
    const selected = Array.from({ length: 30 }, (_, i) => String(i));
    const ctx = {
        worldInfoSettings: { selected_world_info: selected },
        readPreviewWorld(name) {
            calls.push(name);
            if (name === '0') throw Error();
            if (name === '1') return { entries: [{ uid: 0, content: 'x'.repeat(2_000_001) }] };
            return { entries: [{ uid: 0, content: '小书' }] };
        },
    };
    const { books, read } = preview(ctx);
    assert.equal((await books('world-global')).length, 30);
    await assert.rejects(read('world-global'), { code: 'SOURCE_LIMIT' });
    assert.deepEqual(await read('world-global', file('29'), [rowId('1')]), []);
    assert.deepEqual(calls, []);
    assert.equal((await read('world-global', file('29')))[0].text, '小书');
    assert.equal((await read('world-global', undefined, [rowId('29')]))[0].text, '小书');
    await assert.rejects(read('world-global', file('1')), { code: 'SOURCE_LIMIT' });
    await assert.rejects(read('world-global', file('0')), { code: 'SOURCE_READ' });
    assert.deepEqual(calls, ['29', '29', '1', '0']);
});

test('ordinary data labels and safe keywords survive, active content stays excluded', async () => {
    const entries = [
        { uid: 0, key: [' ', '<img src=x>', '海风'], content: 'data: 恢复体力' },
        { keys: ['晨光'], content: 'Data: 3' },
        { uid: 2, name: '名字', key: ['备用'], content: '值' },
        { uid: 3, comment: '备注', name: '名字', content: '值' },
        { uid: 4, disabled: true, content: '值' },
        ...['data:,x', 'data:;base64,x', 'data:text/html', 'data:text/html,x', 'data: image/svg+xml;base64,x',
            'javascript:x', '{{run x}}', '<script>', '/send x'].map((content, i) => ({ uid: 5 + i, content })),
    ];
    const { read } = preview({ chatMetadata: { world_info: 'A' }, readPreviewWorld: () => ({ entries }) });
    const rows = await read('world', file('A'));
    assert.deepEqual(rows.map(r => r.title), ['海风', '晨光', '名字', '备注']);
    assert.equal(rows[0].id, rowId('A'));
    assert.equal(rows[1].id, JSON.stringify(['world', 'A', 'title', '晨光']));
    assert.deepEqual(await read('world', file('A'), rows.map(r => r.id)), rows);
});

test('TT settings use live module and context fallbacks, explicit empty lists win', () => {
    const ctx = { world_info: { charLore: ['ctx'], globalSelect: ['ctx'] } };
    const wi = { world_info: { charLore: [], globalSelect: [] } };
    assert.deepEqual(characterLore(ctx, wi), []);
    assert.deepEqual(enabledWorlds(ctx, wi), []);
    assert.deepEqual(enabledWorlds(ctx), ['ctx']);
    const getter = { getWorldInfoSettings: () => ({ world_info: { charLore: ['a'] }, selected_world_info: ['b'] }) };
    assert.deepEqual(characterLore({}, getter), ['a']);
    assert.deepEqual(enabledWorlds({}, getter), ['b']);
    assert.deepEqual(characterLore(getter), ['a']);
    assert.deepEqual(enabledWorlds(getter), ['b']);
});

test('TT bindings are rechecked after reads and cancellation invalidates the directory', async () => {
    let extraBooks = ['附加'];
    const { read, books, stop } = preview({
        characterId: 0, characters: [{ avatar: 'a.png' }],
        getWorldInfoSettings() { return { world_info: { charLore: [{ name: 'a', extraBooks }] } }; },
        readPreviewWorld() { extraBooks = []; return { entries: [] }; },
    });
    await assert.rejects(read('world', file('附加')), { code: 'SOURCE_CHANGED' });
    assert.deepEqual(await books('world'), []);
    stop();
    await assert.rejects(books('world'), { code: 'EXPIRED' });
});
