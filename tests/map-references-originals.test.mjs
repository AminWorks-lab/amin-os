import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/map/index.js';
import { empty, sheet } from '../apps/map/model.js';
import { bindSourcePicker } from '../services/progress/index.js';
import { listSources, listSourceBooks } from '../host/sources.js';
import { recentMessages } from '../host/tavern.js';
import { catalog } from '../catalog.js';

const dom = await import('jsdom').catch(e => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; });
const turn = () => new Promise(resolve => setImmediate(resolve));

async function setup(t) {
    const { window } = new dom.JSDOM('<main></main>', { pretendToBeVisual: true });
    window.HTMLCanvasElement.prototype.getContext = () => ({});
    window.requestAnimationFrame = () => 1;
    const root = window.document.querySelector('main'), life = new AbortController();
    t.after(() => { life.abort(); window.close(); });
    const h = { calls: [], prompts: [], notices: [], reads: [], dialogs: [], changed: false, onConfirm: () => true };
    const ctx = h.ctx = {
        aminPreview: true, groupId: 0, groups: [{ id: 0, members: ['a.png', 'b.png'] }],
        characters: [{ avatar: 'a.png', data: { name: '同名', description: '所选角色原文' } },
            { avatar: 'b.png', data: { name: '同名', description: '不选的角色原文' } }],
        chatMetadata: { world_info: '聊天书' }, world_info: { globalSelect: ['甲书', '乙书', '不选书'] },
        powerUserSettings: { persona_description_lorebook: '人设书' }, userAvatar: '初始',
        chat: Array.from({ length: 40 }, (_, i) => ({ name: '甲', mes: '楼层-' + i + '。' })),
        readPreviewWorld(name) {
            h.reads.push(name);
            return { entries: [{ uid: 0, comment: '同名条目', content: name + '原文' }] };
        },
    };
    const assertActive = () => { if (h.changed || life.signal.aborted) throw Error('聊天或候选切换'); };
    const options = { context: () => ctx, signal: life.signal, assertActive };
    const host = {
        listSources(kind, ids, bookKey) {
            h.calls.push({ kind, ids, bookKey });
            return listSources(kind, { ...options, ids, bookKey });
        },
        listSourceBooks: kind => listSourceBooks(kind, options),
        recent: (limit, end) => recentMessages(ctx.chat, limit, end),
        async generate(prompt, { verify }) {
            h.prompts.push(prompt);
            await verify();
            h.afterGenerate?.();
            return JSON.stringify({ name: '城', nodes: [{ name: '桥', x: 1, y: 1 }], edges: [] });
        },
    };
    const value = { ...empty(), maps: [sheet('city', '故城')] };
    let id = 0;
    mountEditor(root, {
        signal: life.signal, host, assertActive, value, sourcePicker: await bindSourcePicker(host),
        floor: { index: 36, assertActive }, newId: () => String(++id), change: data => { h.draft = structuredClone(data); },
        notice: msg => h.notices.push(msg), confirm: req => { h.dialogs.push(req); return h.onConfirm(req); },
        references: { pick: async () => ({ items: [{ title: '应用标题', text: '应用副本' }], assertActive, verify: assertActive }) },
    });
    h.find = id => root.querySelector('[data-testid="map-' + id + '"]');
    h.get = id => { const n = h.find(id); assert.ok(n, id + ' · ' + h.notices.join(' / ')); return n; };
    h.click = async id => { h.get(id).click(); await turn(); };
    h.input = (id, text) => {
        const node = h.get(id);
        node.value = text;
        (node.oninput ?? node.onchange)();
    };
    await h.click('tab-ai');
    h.input('request', '沿河建桥');
    return h;
}

test('制图 · 超过十万字符的近文完整预览并交给 AI 连接，预算只显示实长', { skip: !dom }, async t => {
    const h = await setup(t);
    const text = '长'.repeat(100001) + '末尾的钟楼';
    h.ctx.chat[35].mes = text;
    h.input('ai-chat', '30');
    await h.click('generate');
    const preview = h.dialogs.find(d => d.title === '本次制图材料');
    assert.ok(preview, h.notices.join(' / '));
    assert.ok(preview.preview.includes(text));
    assert.ok(preview.description.includes('共 ' + preview.preview.length + ' 字符'));
    assert.doesNotMatch(preview.description, /40000|4 万/);
    assert.equal(h.prompts[0], preview.preview);
});

test('地图原件 · 声明授权后提供书目，不自动读角色、聊天或书正文', { skip: !dom }, async t => {
    const manifest = catalog.find(p => p.manifest.id === 'amin.map').manifest;
    assert.ok(['sources', 'recent', 'references'].every(p => manifest.permissions.includes(p)));
    const h = await setup(t);
    assert.equal(h.get('originals').open, false);
    assert.match(h.get('pick').textContent, /已保存的应用资料/);
    assert.equal(h.get('ai-chat').value, '0');
    assert.deepEqual(h.calls, []);
    await h.click('load-world-global');
    assert.deepEqual(h.reads, []);
    await h.click('book-open-1');
    assert.deepEqual(h.reads, ['乙书']);
    await h.click('generate');
    assert.doesNotMatch(h.prompts[0], /原文|楼层-/);
});

test('地图原件 · 多本同名条目、群成员、应用副本与逐条近文分别勾选，采用后不写入地图或自动沿用', { skip: !dom }, async t => {
    const h = await setup(t);
    await h.click('pick');
    await h.click('load-character');
    await h.click('card-pick-0');
    await h.click('load-world-global');
    await h.click('book-open-0');
    await h.click('book-pick-0');
    await h.click('book-open-1');
    await h.click('book-pick-0');
    await h.click('load-world');
    await h.click('book-pick-0');
    await h.click('load-world-persona');
    await h.click('book-pick-0');
    h.input('ai-chat', '30');
    await h.click('recent-pick');
    await h.click('recent-0');
    await h.click('recent-29');
    assert.equal(h.get('ai-chat').value, '0');
    assert.equal(h.get('ai-chat').disabled, true);
    await h.click('generate');
    assert.deepEqual(h.notices, []);
    for (const text of ['所选角色原文', '甲书原文', '乙书原文', '聊天书原文', '人设书原文', '应用副本', '楼层-7。', '楼层-36。']) {
        assert.ok(h.prompts[0].includes(text), text);
        assert.ok(!JSON.stringify(h.draft).includes(text));
    }
    assert.doesNotMatch(h.prompts[0], /不选|楼层-8。|楼层-37。/);
    assert.ok(!h.reads.includes('不选书'));
    assert.ok(h.calls.some(c => c.kind === 'character' && c.ids?.length === 1));
    await h.click('tab-ai');
    assert.equal(h.find('card-pick-0'), null);
    assert.equal(h.find('book-pick-0'), null);
    assert.equal(h.get('ai-chat').disabled, false);
    assert.equal(h.get('request').value, '沿河建桥');
    await h.click('retry-reference');
    assert.match(h.dialogs.at(-1).preview, /应用副本/);
    assert.doesNotMatch(h.dialogs.at(-1).preview, /书原文|角色原文|楼层-/);
});

test('地图原件 · 连续最多 30 条，遵守指定楼层且过滤系统消息', { skip: !dom }, async t => {
    const h = await setup(t);
    h.ctx.chat[35].is_system = true;
    h.input('ai-chat', '30');
    await h.click('generate');
    assert.equal(h.prompts[0].match(/楼层-/g).length, 30);
    assert.match(h.prompts[0], /楼层-6。/);
    assert.doesNotMatch(h.prompts[0], /楼层-(5|35|37)。/);
});

test('地图原件 · 预览后修改角色、人设绑定、书原文、聊天内容或候选，取消请求且保留手写要求', { skip: !dom }, async t => {
    for (const change of [
        h => { h.ctx.characters[0].data.description = '改写'; },
        h => { h.ctx.userAvatar = '另一人设'; },
        h => { h.ctx.readPreviewWorld = () => ({ entries: [] }); },
        h => { h.ctx.chat[7].mes = '改写'; },
        h => { h.changed = true; },
    ]) {
        const h = await setup(t);
        for (const id of ['load-character', 'card-pick-0', 'load-world-persona', 'book-pick-0', 'recent-pick', 'recent-0']) await h.click(id);
        h.onConfirm = () => { change(h); return true; };
        await h.click('generate');
        assert.ok(h.notices.length);
        assert.deepEqual(h.prompts, []);
        assert.equal(h.get('request').value, '沿河建桥');
        assert.equal(h.find('card-pick-0'), null);
        assert.equal(h.find('book-pick-0'), null);
        assert.equal(h.find('recent-0'), null);
        assert.equal(h.draft, undefined);
    }
});

test('地图原件 · 模型返回后继续复核，原书失效不得采用', { skip: !dom }, async t => {
    const h = await setup(t);
    await h.click('load-world');
    await h.click('book-pick-0');
    h.afterGenerate = () => { h.ctx.chatMetadata.world_info = '另一书'; };
    await h.click('generate');
    assert.equal(h.prompts.length, 1);
    assert.equal(h.draft, undefined);
    assert.equal(h.find('book-pick-0'), null);
    assert.match(h.notices.at(-1), /变化/);
});
