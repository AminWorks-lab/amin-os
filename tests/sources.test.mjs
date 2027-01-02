import test from 'node:test';
import assert from 'node:assert/strict';
import { listSources } from '../host/sources.js';
import { bindServices } from '../host/tavern.js';
import { copyOf, sourcesOf, validate } from '../apps/copies/model.js';

function fixture(changes = {}) {
    const reads = [], task = new AbortController();
    const ctx = {
        aminPreview: true, chatMetadata: { integrity: 'A' }, characterId: 0,
        characters: [
            { name: '林岚', avatar: 'a.png', data: { description: '住车站旁', personality: '直爽', scenario: '候车' } },
            { name: '林岚', avatar: 'b.png', description: '在家读书' },
        ],
        readPreviewWorld(name) {
            reads.push(name);
            return { entries: { 0: { uid: 0, comment: '时刻', content: name + '今晚发车' } } };
        },
        ...changes,
    };
    const scope = { context: () => ctx, assertActive() {}, signal: task.signal };
    return { ctx, scope, reads, task, list: kind => listSources(kind, scope) };
}

function forbid(record, ...keys) {
    for (const key of keys) Object.defineProperty(record, key, {
        enumerable: true, get: () => assert.fail('不应访问 ' + key),
    });
    return record;
}

test('只提取当前角色公开字段，不读取图片、全局设置、聊天、世界书或其他角色资料', async () => {
    const { ctx, reads, list } = fixture();
    const card = ctx.characters[0];
    forbid(ctx, 'chat', 'readPreviewWorld', 'powerUserSettings', 'extensionSettings', 'worldInfoSettings');
    forbid(card, 'json_data', 'image', 'avatarData');
    forbid(card.data, 'extensions', 'creator_notes', 'character_book', 'system_prompt', 'post_history_instructions');
    forbid(ctx.characters[1], 'description');
    Object.freeze(card.data);
    Object.freeze(card);
    const [row] = await list('character');
    assert.deepEqual(row, {
        id: JSON.stringify(['character', 'a.png']), kind: 'character', title: '林岚',
        text: '描述\n住车站旁\n\n性格\n直爽\n\n情境\n候车', source: '角色卡 · a.png',
    });
    row.text = '改动副本';
    assert.ok((await list('character'))[0].text.includes('住车站旁'));
    assert.deepEqual(reads, []);
});

test('群聊编号为零也能辨认，成员使用文件名而非角色名，群聊未就绪时不回退到私聊', async () => {
    const { ctx, list } = fixture({ groupId: 0, groups: [{ id: '0', members: ['b.png', 'a.png', 'b.png', '林岚'] }] });
    const [first, second, extra] = await list('character');
    assert.equal(first.title, second.title);
    assert.notEqual(first.id, second.id);
    assert.match(first.text, /在家读书/);
    assert.equal(extra, undefined);
    ctx.groups[0].members.reverse();
    assert.equal((await list('character')).find(r => r.text.includes('在家')).id, first.id);
    ctx.groupId = '缺失';
    assert.deepEqual(await list('character'), []);
});

test('世界书按聊天和当前角色的明确绑定去重，忽略全局和人格设置，屏蔽禁用条目', async () => {
    const { ctx, reads, list } = fixture();
    ctx.chatMetadata.world_info = '车站';
    ctx.characters[0].data.extensions = { world: '铁路' };
    ctx.characters[1].data = { extensions: { world: '无关' } };
    ctx.worldInfoSettings = { world_info: {
        charLore: [{ name: 'a', extraBooks: ['时刻表', '车站'] }, { name: 'b', extraBooks: ['书房'] }],
        globalSelect: ['全局'],
    } };
    forbid(ctx, 'getWorldInfoNames', 'generateRaw', 'saveWorldInfo', 'getRequestHeaders', 'powerUserSettings');
    ctx.readPreviewWorld = async file => {
        reads.push(file);
        return { entries: {
            0: forbid({ uid: 0, comment: '同名', content: file + '内容' }, 'extensions', 'apiKey', 'image'),
            1: forbid({ disable: true }, 'content'),
            2: forbid({ enabled: false }, 'content'),
            3: { content: '   ' },
        } };
    };
    const rows = await list('world');
    assert.deepEqual(reads, ['车站', '铁路', '时刻表']);
    assert.equal(new Set(rows.map(r => r.id)).size, 3);
    assert.deepEqual(rows.map(r => r.text), ['车站内容', '铁路内容', '时刻表内容']);
    assert.deepEqual(Object.keys(rows[0]).sort(), ['id', 'kind', 'source', 'text', 'title']);
    assert.ok(rows.every(r => Object.values(r).every(v => typeof v === 'string' && v.trim())));
});

test('没有显式绑定时不访问世界书服务，支持可独立读取的内嵌书且不使用数组下标做来源', async () => {
    const { ctx, list } = fixture({ readPreviewWorld: undefined });
    assert.deepEqual(await list('world'), []);
    const book = { name: '天气', entries: [
        { id: 12, name: '名称一', content: '晴' }, { comment: '名称二', content: '雨' },
    ] };
    ctx.characters[0].data.character_book = book;
    const original = await list('world');
    book.entries.reverse();
    assert.deepEqual(await list('world'), [...original].reverse());
    book.entries[1].content = '大雪';
    const edited = await list('world');
    assert.equal(edited[1].id, original[0].id);
    assert.equal(edited[1].text, '大雪');
    assert.equal(original[0].text, '晴');
    book.entries.push({ uid: '12', name: '重复', content: '重复' });
    await assert.rejects(list('world'), { code: 'SOURCE_ID' });
    book.entries[2] = { content: '来源无法唯一辨认' };
    await assert.rejects(list('world'), { code: 'SOURCE_ID' });
});

test('按群组成员限制来源，同名内嵌书同编号也不会混淆，组外角色的书不读', async () => {
    const { ctx, reads, list } = fixture({ groupId: 'g', groups: [{ id: 'g', members: ['a.png','b.png'] }] });
    ctx.characters.forEach(card => {
        card.data = { character_book: { name: '同名书', entries: [{ id: 0, content: card.avatar }] } };
    });
    ctx.characters.push(forbid({ avatar: 'other.png' }, 'data', 'name'));
    const rows = await list('world');
    assert.equal(rows.length, 2);
    assert.notEqual(rows[0].id, rows[1].id);
    assert.notEqual(rows[0].source, rows[1].source);
    assert.deepEqual(reads, []);
});

test('不携带可执行标记、指令或媒体，来源列表保留普通中文与静态占位符', async () => {
    const { ctx, list } = fixture();
    ctx.characters[0].data.description = '<script>doSomething()</script>';
    ctx.characters[0].data.personality = '<img src="x" onerror="doSomething()">';
    ctx.characters[0].data.scenario = '{{char}} 在候车。';
    assert.equal((await list('character'))[0].text, '情境\n{{char}} 在候车。');
    ctx.chatMetadata.world_info = '车站';
    ctx.readPreviewWorld = () => ({ entries: {
        a: { content: '<iframe src="x">' }, b: { content: '/run x' },
        c: { content: '{{setvar::x::y}}' }, d: { content: '3 < 5' },
    } });
    assert.deepEqual((await list('world')).map(r => r.text), ['3 < 5']);
});

test('单条十二万字角色和世界书完整读取，按编号复核仍受总量约束', async () => {
    const { ctx, list, scope } = fixture();
    const content = '原'.repeat(119999) + '尾';
    ctx.characters[0].data = { description: content };
    ctx.chatMetadata.world_info = '车站';
    ctx.readPreviewWorld = () => ({ entries: [{ uid: 1, content }] });
    for (const kind of ['character', 'world']) {
        const [row] = await list(kind);
        assert.equal(row.text, kind === 'world' ? content : '描述\n' + content);
        assert.deepEqual(await listSources(kind, { ...scope, ids: [row.id] }), [row]);
    }
    ctx.readPreviewWorld = () => ({ entries: [1, 2].map(uid => ({ uid, content: '字'.repeat(1_000_000) })) });
    await assert.rejects(list('world'), { code: 'SOURCE_LIMIT' });
});

test('拒绝未声明来源、大条目和过多条目，不静默截断', async () => {
    const { ctx, list } = fixture();
    await assert.rejects(list('all'), { code: 'SOURCE_KIND' });
    ctx.characters[0].data.description = '文'.repeat(2_000_001);
    await assert.rejects(list('character'), { code: 'SOURCE_LIMIT' });
    ctx.chatMetadata.world_info = '车站';
    ctx.readPreviewWorld = () => ({ entries: Array.from({ length: 501 }, (_, uid) => ({ uid, content: '测试' })) });
    await assert.rejects(list('world'), { code: 'SOURCE_LIMIT' });
});

test('宿主读取失败不会返回半份列表，也不会在错误中泄露底层异常详情', async () => {
    const { ctx, list } = fixture();
    ctx.chatMetadata.world_info = '车站';
    for (const load of [undefined, () => null, () => ({}), async () => { throw Error('内部调试信息'); }]) {
        ctx.readPreviewWorld = load;
        await assert.rejects(list('world'), err => err.code === 'SOURCE_READ' && !err.message.includes('内部调试信息'));
    }
});

test('等待期间更换绑定即停止，不会继续访问旧来源或泄漏结果', async () => {
    const { ctx, list, reads } = fixture();
    ctx.chatMetadata.world_info = '车站';
    ctx.characters[0].data.extensions = { world: '不应再读' };
    ctx.readPreviewWorld = async file => {
        reads.push(file);
        ctx.chatMetadata.world_info = '书房';
        return { entries: { a: { content: '原聊天' } } };
    };
    await assert.rejects(list('world'), { code: 'SOURCE_CHANGED' });
    assert.deepEqual(reads, ['车站']);
});

test('聊天切换后的旧执行权即使回到同一段聊天也不可复用', async () => {
    const { ctx, list, scope } = fixture();
    ctx.chatMetadata.world_info = '车站';
    let epoch = 1;
    scope.assertActive = () => { if (epoch !== 1) throw Object.assign(Error('过期'), { code: 'EXPIRED' }); };
    ctx.readPreviewWorld = () => {
        epoch = 3;
        return { entries: { a: { content: '原聊天' } } };
    };
    await assert.rejects(list('world'), { code: 'EXPIRED' });
    await assert.rejects(list('character'), { code: 'EXPIRED' });
});

test('宿主不响应时可立即取消，不发起下一次查询', async () => {
    const { ctx, list, task } = fixture();
    const pending = Promise.withResolvers(), started = Promise.withResolvers();
    ctx.chatMetadata.world_info = '车站';
    ctx.readPreviewWorld = () => { started.resolve(); return pending.promise; };
    const response = list('world');
    await started.promise;
    task.abort();
    await assert.rejects(response, { code: 'EXPIRED' });
    pending.resolve({ entries: { a: { content: '迟到' } } });
    await assert.rejects(list('world'), { code: 'EXPIRED' });
});

test('宿主调用前绑定失效时零读取，宿主调用内同步中止仍能处理迟到的异常', async () => {
    const { ctx, list, reads, task } = fixture();
    ctx.chatMetadata.world_info = '车站';
    const first = list('world');
    ctx.chatMetadata.world_info = '海边';
    await assert.rejects(first, { code: 'SOURCE_CHANGED' });
    assert.deepEqual(reads, []);
    ctx.readPreviewWorld = () => {
        task.abort();
        return Promise.reject(Error('迟到的失败'));
    };
    await assert.rejects(list('world'), { code: 'EXPIRED' });
});

test('宿主超时结束等待，后续重试取得原来源的新内容，不复用失败的请求', async t => {
    const { ctx, list, reads } = fixture();
    ctx.chatMetadata.world_info = '车站';
    const late = Promise.withResolvers();
    let expire;
    const timer = t.mock.method(globalThis, 'setTimeout', (fire, ms) => {
        assert.equal(ms, 20000);
        expire = fire;
    });
    ctx.readPreviewWorld = file => {
        reads.push(file);
        return reads.length === 1 ? late.promise : { entries: { 0: { content: '新内容' } } };
    };
    const first = list('world');
    await Promise.resolve();
    timer.mock.restore();
    expire();
    await assert.rejects(first, { code: 'SOURCE_TIMEOUT' });
    late.resolve({ entries: { 0: { content: '旧内容' } } });
    assert.deepEqual((await list('world')).map(x => x.text), ['新内容']);
    assert.deepEqual(reads, ['车站', '车站']);
});

test('仅获授权的应用能按需列出来源，导入后两类副本不持有原件引用', async () => {
    const { ctx, scope, reads, task } = fixture();
    ctx.characters[0].data.extensions = { world: '列车' };
    const { host: denied } = await bindServices({ permissions: [] }, scope, scope);
    assert.equal(denied.listSources, undefined);
    const { host } = await bindServices({ permissions: ['sources'] }, scope, scope);
    assert.deepEqual(reads, []);
    const items = [];
    for (const kind of ['character', 'world']) {
        const [item] = sourcesOf(await host.listSources(kind), kind);
        items.push(copyOf(item, kind));
    }
    assert.equal(validate({ items }), true);
    assert.deepEqual(items.map(i => i.title), ['林岚', '时刻']);
    assert.deepEqual(reads, ['列车']);
    ctx.characters[0].data.description = '改过原件';
    assert.match(items[0].baseline.text, /住车站旁/);
    items[0].text = '改过副本';
    assert.equal(ctx.characters[0].data.description, '改过原件');
    task.abort();
    await assert.rejects(host.listSources('character'), { code: 'EXPIRED' });
});

test('真实宿主只取绑定文件的原始条目，旧格式不会经过可回写的世界书加载器', async t => {
    const { ctx, list } = fixture({
        aminPreview: false, getRequestHeaders: () => ({ 'X-CSRF-Token': 'token' }),
    });
    ctx.chatMetadata.world_info = '旧书';
    forbid(ctx, 'loadWorldInfo', 'saveWorldInfo', 'readPreviewWorld');
    const source = { entries: { 31: { uid: 31, content: '小站', characterFilter: ['旅人'] } } };
    const original = structuredClone(source), calls = [];
    t.mock.method(globalThis, 'fetch', async (route, options) => {
        calls.push([route, options]);
        return { ok: true, json: async () => source };
    });
    assert.equal((await list('world'))[0].text, '小站');
    assert.deepEqual(source, original);
    assert.equal(calls.length, 1);
    const [[route, options]] = calls;
    assert.equal(route, '/api/worldinfo/get');
    assert.equal(options.method, 'POST');
    assert.deepEqual(options.headers, ctx.getRequestHeaders());
    assert.deepEqual(JSON.parse(options.body), { name: '旧书' });
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    assert.equal(options.mode, 'same-origin');
    assert.ok(options.signal instanceof AbortSignal);
});

test('只读接口失败或不提供请求头时不会切换到宿主自动迁移接口', async t => {
    const { ctx, list } = fixture({ aminPreview: false, getRequestHeaders: () => ({}) });
    ctx.chatMetadata.world_info = '旧书';
    let migrated = false;
    ctx.loadWorldInfo = () => { migrated = true; return { entries: {} }; };
    const mock = t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 503 }));
    await assert.rejects(list('world'), { code: 'SOURCE_READ' });
    delete ctx.getRequestHeaders;
    await assert.rejects(list('world'), { code: 'SOURCE_READ' });
    assert.equal(migrated, false);
    assert.equal(mock.mock.callCount(), 1);
});
