// Synthetic progress in two chats with the same speakers, text, field IDs and
// candidate order. Only the host, consent UI and durable transaction are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { createProgress } from '../services/progress/index.js';
import { definition } from '../apps/effects/library.js';

const packages = catalog.filter(pkg => pkg.manifest.stores.includes('progress'));
const models = new Map(await Promise.all(packages.map(async pkg => [pkg.manifest.id, await pkg.loadModel()])));
const ids = [...models.keys()];
const status = 'amin.status', copies = 'amin.copies';
const blob = data => new Blob([JSON.stringify(data)], { type: 'application/json' });
const noop = () => {};

function fixture(n) {
    const tag = '旅程' + n;
    const values = {};
    for (const [id, model] of models) {
        switch (id) {
        case 'amin.status':
            values[id] = { groups: [{ id: 'travel', title: '行程', fields: [
                { id: 'coins', name: '余额', type: 'number', value: String(n) },
            ] }] };
            break;
        case 'amin.copies':
            values[id] = { items: ['character', 'world'].map(kind => ({
                kind, id: kind, title: kind + tag, text: ('副本专属-' + kind + tag).repeat(100),
                origin: { id: kind, source: '本地样例' },
                baseline: { title: kind, text: ('原始基线-' + kind).repeat(100) },
            })) };
            break;
        case 'amin.effects': {
            const skill = { ...definition('wind', { title: '顺风', source: '手册', text: '船帆鼓起' }),
                mode: 'direct', rule: '顺风加速', scope: '海岸', condition: '上岸' };
            values[id] = model.launch(model.empty(), skill, { ...model.activation(skill), user: tag,
                target: '', notify: true }, 'wind-active');
            break;
        }
        case 'amin.dice':
            values[id] = model.receipt(model.empty(), { id: 'ride', name: tag, lines: ['登船' + n],
                rollId: null, createdAt: 1700000000000 + n });
            break;
        default: {
            // Build real records through each owner's pure structured-input
            // adapter. No network, generation request or permission grant.
            const empty = model.empty();
            const example = structuredClone(model.generationSpec(empty).example);
            const field = id === 'amin.relationships' ? 'attitude' : id === 'amin.journal' ? 'title' : 'name';
            example[field] += tag;
            values[id] = model.applyGeneration(empty, example, { id: 'entry',
                source: [{ floor: 1, candidate: 1, revision: 'b'.repeat(64) }] });
        }
        }
        assert.equal(model.validate(values[id]), true, id);
        assert.notDeepEqual(values[id], model.empty(), id);
    }
    return values;
}

function room(name = '原聊', db = new Map()) {
    const key = JSON.stringify([['user', 'local'], 'character', 'sample.png', name, 'id-' + name]);
    const row = { name: '旅客', mes: '启航', swipes: ['启航', '靠岸'], swipe_id: 0 };
    const context = { chat: [row] };
    const scope = { key, assertActive: noop, context: () => context, label: name };
    const signal = new AbortController().signal;
    const disk = () => db.get(key) ?? { commits: 0 };
    const decisions = { allow: true, prompts: [] };
    const service = createProgress({
        directory: createDirectory(catalog, contracts), scope, signal, drafts: new Map(),
        current: () => disk().meta,
        storage: {
            load: async k => ({ progress: structuredClone(db.get(k)?.meta) }),
            rawProgress: async k => db.get(k)?.raw,
        },
        async commit(change, verify, after) {
            verify();
            assert.equal(change.previous, disk().raw);
            db.set(key, { meta: structuredClone(change.meta), raw: change.raw, commits: disk().commits + 1 });
            after();
        },
        async confirm(prompt) {
            decisions.prompts.push(prompt);
            if (!decisions.allow) return false;
            return prompt.choices ? [prompt.choices.findIndex(c => c.title.includes('启航前'))] : true;
        },
    });
    const view = (id = status) => service.open(id, { signal, assertActive: noop, scratch: {} });
    const run = async (type, options = {}, id) => {
        const editor = await view(id);
        return editor.run({ type, ...options, head: editor.read().head });
    };
    const save = async values => {
        const frame = await service.inspect(ids, noop);
        const before = disk().commits;
        assert.ok(await frame.submit({ values: structuredClone(values), label: '行程联合保存' }));
        assert.equal(disk().commits, before + 1);
        assert.deepEqual(Object.keys(disk().meta.owners).sort(), [...ids].sort());
    };
    const check = async expected => {
        const { entries } = await service.inspect(ids, noop);
        for (const [id, model] of models) {
            assert.deepEqual(entries.get(id).value, expected?.[id] ?? model.empty(), name + ' · ' + row.mes + ' · ' + id);
        }
    };
    const swipe = i => { row.swipe_id = i; row.mes = row.swipes[i]; };
    return { service, disk, decisions, view, run, save, check, swipe, reopen: () => room(name, db) };
}

async function journey(w) {
    const first = fixture(100), later = fixture(70), sibling = fixture(42);
    for (const id of ids) {
        assert.notDeepEqual(first[id], later[id], id);
        assert.notDeepEqual(first[id], sibling[id], id);
    }
    await w.save(first);
    await w.run('pin', { title: '启航前', note: '联合检查' }, copies);
    const pin = (await w.view()).read().pins[0].id;
    await w.save(later);
    w.swipe(1);
    await w.check(null);
    await w.save(sibling);
    w.swipe(0);
    await w.check(later);
    return { first, later, sibling, pin };
}

test('目录全部 12 个进度模型 · 同名资料跨候选独立，任一应用读档和整批撤销后重开不串聊', async () => {
    assert.equal(ids.length, 12, '若进度目录变化，请为新模型增加非空样例并更新断言');
    const db = new Map(), w = room('甲', db), other = room('乙', db);
    const { first, later, sibling, pin } = await journey(w);
    const peer = fixture(999);
    await other.save(peer);
    await other.run('pin', { title: '启航前' });
    const peerDisk = other.disk();
    w.swipe(1);
    const before = w.disk();
    w.decisions.allow = false;
    assert.equal(await w.run('load', { pin }, 'amin.map'), false);
    assert.equal(w.disk(), before);
    w.decisions.allow = true;
    await w.run('load', { pin }, 'amin.map');
    assert.equal(w.disk().commits, before.commits + 1);
    for (const pkg of packages) assert.ok(w.decisions.prompts.at(-1).preview.includes(pkg.manifest.name));
    await w.check(first);
    const re = w.reopen();
    await re.check(later);
    re.swipe(1);
    await re.check(first);
    await re.run('undo', {}, 'amin.dice');
    await re.check(sibling);
    re.swipe(0);
    await re.run('undo', {}, 'amin.effects');
    await re.check(first);
    re.swipe(1);
    await re.check(sibling);
    assert.equal(other.disk(), peerDisk);
    await other.reopen().check(peer);
});

test('目录全部进度模型 · 整档空库恢复、已有库选点、单档收纳、撤销和异聊拒绝', async () => {
    const source = room();
    const { first, later, sibling, pin } = await journey(source);
    const v = await source.view('amin.inventory');
    const full = blob(v.exportAll()), point = blob(v.exportPoint(pin));
    const from = source.disk();
    const fresh = room();
    await fresh.service.restore(full);
    assert.equal(fresh.disk().raw, from.raw);
    await fresh.check(later);
    fresh.swipe(1);
    await fresh.check(sibling);
    const unchanged = fresh.disk();
    await fresh.service.restore(full);
    assert.equal(fresh.disk(), unchanged);
    const newer = fixture(39);
    await fresh.save(newer);
    await fresh.service.restore(full);
    await fresh.check(first);
    await fresh.run('undo');
    await fresh.check(newer);
    fresh.swipe(0);
    await fresh.check(later);
    const target = room(), local = fixture(888);
    await target.save(local);
    await target.service.restore(point);
    await target.check(local);
    const saved = (await target.view()).read().pins;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].note, '联合检查');
    await target.run('load', { pin: saved[0].id });
    await target.check(first);
    await target.run('undo');
    await target.check(local);
    const other = room('同角色别聊');
    await other.save(local);
    const peerDisk = other.disk();
    for (const file of [full, point]) await assert.rejects(other.service.restore(file), { code: 'PROGRESS_CORRUPT' });
    assert.equal(other.disk(), peerDisk);
    await other.check(local);
    assert.equal(source.disk(), from);
});

test('目录全部进度模型 · 清除角色与世界副本后，命名档、历史、撤销和新备份均不复活，另 11 项不变', async () => {
    const w = room();
    const { first, later, sibling, pin } = await journey(w);
    const withoutCopies = data => ({ ...data, [copies]: models.get(copies).empty() });
    assert.match(w.disk().raw, /原始基线/);
    await w.service.clear(copies, noop);
    assert.doesNotMatch(w.disk().raw, /副本专属|原始基线/);
    const graph = JSON.parse(w.disk().raw);
    assert.equal(Object.keys(graph.owners).length, 11);
    for (const change of graph.changes) assert.ok(!Object.hasOwn(change.refs, copies));
    await w.check(withoutCopies(later));
    await w.run('load', { pin });
    await w.check(withoutCopies(first));
    await w.run('undo');
    await w.check(withoutCopies(later));
    w.swipe(1);
    await w.check(withoutCopies(sibling));
    const restored = room();
    const redacted = await w.view();
    const full = blob(redacted.exportAll()), point = blob(redacted.exportPoint(pin));
    const intact = room();
    await intact.save(later);
    const before = intact.disk();
    for (const file of [full, point]) await assert.rejects(intact.service.restore(file), { code: 'INCOMPLETE' });
    assert.equal(intact.disk(), before);
    await intact.check(later);
    await restored.service.restore(full);
    await restored.check(withoutCopies(later));
    restored.swipe(1);
    await restored.check(withoutCopies(sibling));
    await restored.run('recover', { version: 0 });
    await restored.check(withoutCopies(first));
});
