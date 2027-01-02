import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorage } from '../core/storage.js';
import { openSession } from '../core/session.js';
import { timeline } from '../host/selection.js';
import { createDirectory } from '../core/directory.js';
import { createProgress } from '../services/progress/index.js';
import { catalog, contracts } from '../catalog.js';
import * as effects from '../apps/effects/model.js';
import { definition } from '../apps/effects/library.js';
import * as scene from '../apps/scene/model.js';

const S = 'amin.status', C = 'amin.copies', E = 'amin.effects', T = 'amin.scene';
const noop = () => {};
const money = n => ({ groups: [{ id: 'g', title: '行程', fields: [
    { id: 'coin', type: 'number', name: '余额', value: String(n) },
] }] });
const copies = n => ({ items: [{ kind: 'world', id: 'city', title: '港口',
    text: '专属副本' + n, origin: null, baseline: null }] });

// Small in-memory IDB request queue. Reads are issued in order. Writes are
// staged until oncomplete, allowing us to inject an asynchronous quota abort.
function memory() {
    const data = new Map(), hooks = {};
    const db = { transaction() {
        let aborted = false, writing = false;
        const requests = [], staged = new Map(data);
        const store = {
            get(key) {
                const request = { result: structuredClone(data.get(JSON.stringify(key))) };
                requests.push(request);
                return request;
            },
            put(next, key) { writing = true; staged.set(JSON.stringify(key), structuredClone(next)); },
            delete(key) { writing = true; staged.delete(JSON.stringify(key)); },
        };
        const tx = { objectStore: () => store, abort: () => { aborted = true; } };
        queueMicrotask(() => {
            for (const req of requests) req.onsuccess?.();
            if (aborted) return tx.onabort();
            if (writing && hooks.quota) {
                tx.error = { name: 'QuotaExceededError' };
                return tx.onabort();
            }
            if (writing) {
                data.clear();
                for (const [key, value] of staged) data.set(key, value);
                hooks.afterWrite?.(data);
            }
            tx.oncomplete();
        });
        return tx;
    } };
    const factory = { open() {
        const request = { result: db };
        queueMicrotask(() => request.onsuccess());
        return request;
    } };
    return { storage: createStorage({ factory }), data, hooks };
}

async function room(key = '甲', disk = memory()) {
    const { storage } = disk, life = new AbortController();
    const ctx = { chat: [{ name: '船长', mes: '登船', swipe_id: 0, swipes: ['登船', '离岸'] }] };
    const scope = { key, label: key, context: () => ctx, assertActive: noop };
    const decisions = { allow: prompt => prompt.choices ? [0] : true };
    const drafts = new Map();
    let state = await storage.load(key);
    const service = createProgress({
        scope, storage, directory: createDirectory(catalog, contracts), drafts, signal: life.signal,
        current: () => state.progress, backups: () => structuredClone(state.progressBackups ?? []),
        confirm: async prompt => decisions.allow(prompt),
        async commit(change, verify, after) {
            const next = { ...structuredClone(state), revision: state.revision + 1, token: crypto.randomUUID() };
            if (change.meta) next.progress = change.meta;
            else delete next.progress;
            if (change.backups) next.progressBackups = change.backups.index;
            await storage.commit(state, next, verify, life.signal, change);
            state = next;
            after();
        },
    });
    const view = (owner = S) => service.open(owner, { signal: life.signal, assertActive: noop, scratch: {} });
    async function run(type, options = {}) {
        const v = await view();
        return v.run({ type, head: v.read().head, ...options });
    }
    async function save(n) {
        const frame = await service.inspect([S,C], noop);
        const digest = String(n).padStart(64, '0');
        await frame.submit({ values: { [S]: money(n), [C]: copies(n) }, label: '联合保存',
            claims: { [S]: [digest], [C]: [digest] } });
    }
    async function check(n, other = n) {
        assert.deepEqual((await view()).read().saved, n === null ? { groups: [] } : money(n));
        assert.deepEqual((await view(C)).read().saved, other === null ? { items: [] } : copies(other));
    }
    function swipe(i) {
        const row = ctx.chat[0];
        row.swipe_id = i;
        row.mes = row.swipes[i];
    }
    return { key, storage, scope, life, drafts, decisions, service, disk, save, check, swipe, run, view,
        protect: service.protect, raw: () => storage.rawProgress(key), reopen: () => room(key, disk) };
}

test('楼层摘要不能越过未装、已停用或隐藏入口的参与者撤销整楼，也不泄露副本文字', async () => {
    for (const mode of ['uninstalled','disabled','hidden','prior']) {
        const w = await room();
        await w.save(70);
        if (mode === 'prior') await w.run('edit', { value:money(55) });
        const session = await openSession({ scope:w.scope, storage:w.storage, directory:createDirectory(catalog, contracts),
            signal:w.life.signal, contracts, drafts:w.drafts, confirm:async () => true, report:noop,changed:noop,committed:noop });
        await session.manage(S,'install');
        if (mode !== 'uninstalled') {
            await session.manage(C,'install');
            if (mode === 'disabled') await session.manage(C,'disable');
            else await session.setFloorVisible(C,false);
        }
        const turns = await session.turnSummaries();
        const data = turns.detail({index:0,assertActive:noop});
        assert.deepEqual(data.names,['状态面板']);
        assert.equal(data.hidden,true);
        assert.equal(data.rewind,false);
        assert.equal(data.canUndo,mode==='prior');
        for(const version of data.versions) assert.doesNotMatch(version.compare().detail,/专属副本/);
        await assert.rejects(data.apply('rewind'),{code:'READ_ONLY'});
        if(mode!=='prior') await assert.rejects(data.apply('undo'),{code:'READ_ONLY'});
        await (await w.reopen()).check(mode==='prior'?55:70,70);
    }
});

test('只变更联动处理记录的单项读档也能按楼层定位和单独撤销', async () => {
    const w = await room();
    await w.save(1);
    await w.protect('create');
    await w.save(2);
    await w.run('edit',{value:money(1)});
    const backup = (await w.storage.load(w.key)).progressBackups[0];
    await w.protect('status',backup);
    const session = await openSession({ scope:w.scope, storage:w.storage, directory:createDirectory(catalog, contracts),
        signal:w.life.signal, contracts, drafts:w.drafts, confirm:async()=>true, report:noop,changed:noop,committed:noop });
    await session.manage(S,'install');
    const data = (await session.turnSummaries()).detail({index:0,assertActive:noop});
    assert.equal(data.versions[0].version,data.head);
    assert.equal(data.canUndo,true);
    assert.match(data.versions[0].compare().detail,/联动处理记录/);
    assert.equal((await w.service.inspect([S],noop)).receipts.get(S).size,1);
    assert.ok(await data.apply('undo'));
    const restored=await w.reopen();
    await restored.check(1,2);
    assert.equal((await restored.service.inspect([S],noop)).receipts.get(S).size,2);
});

test('自动保存上限跨重开，缩减、关闭与重启不回填，命名和撤销仍可用', async () => {
    const w = await room();
    await w.save(1);
    await w.run('pin', { title: '起点' });
    for (let i = 2; i <= 13; i++) await w.run('edit', { value: money(i) });
    const v = await w.view();
    assert.deepEqual(v.read().autoPoints, [12,11,10,9,8,7,6,5,4,3]);
    w.decisions.allow = () => false;
    assert.equal(await v.protect('retention', { limit: 5 }), '');
    assert.equal(v.read().autoPoints.length, 10);
    w.decisions.allow = () => true;
    await v.protect('retention', { limit: 5 });
    assert.deepEqual(v.read().autoPoints, [12,11,10,9,8]);
    await v.protect('retention', { limit: 0 });
    await w.save(14);
    const re = await w.reopen();
    await re.protect('retention', { limit: 20 });
    await re.save(15);
    const state = (await re.view()).read();
    assert.deepEqual(state.autoPoints, [14]);
    assert.equal(state.versions.length, 15);
    await re.run('load', { pin: state.pins[0].id });
    await re.check(1);
    await re.run('undo');
    await re.check(15);
});

test('清空先核验备份，取消保留当前剧情，确认后从空库完整恢复双候选与命名档', async () => {
    const w = await room();
    await w.save(11); await w.run('pin', { title: '候选甲' });
    w.swipe(1); await w.save(22);
    const raw = await w.raw();
    w.decisions.allow = () => false;
    assert.equal(await w.protect('reset'), '');
    assert.equal(w.service.backups().length, 0);
    w.decisions.allow = p => !p.dangerous;
    await w.protect('reset');
    assert.equal(await w.raw(), raw);
    const [backup] = w.service.backups();
    assert.equal(backup.pins, 1);
    assert.equal((await w.protect('export', backup)).progress.raw, raw);
    w.decisions.allow = () => true;
    const view = await w.view();
    await view.protect('reset');
    assert.equal(view.read().head, -1);
    assert.equal(await w.raw(), undefined);
    const re = await w.reopen();
    assert.equal(re.service.backups().length, 1);
    await re.protect('restore', backup);
    assert.equal(await re.raw(), raw);
    await re.check(11);
    re.swipe(1); await re.check(22);
    const other = await room('乙', w.disk);
    await assert.rejects(other.protect('restore', backup), { code: 'BACKUP_MISSING' });
    await other.check(null);
});

test('近期备份与手选文件均可单独导回状态，保留其他应用内容和去重记录，可撤销', async () => {
    const w = await room();
    await w.save(1); await w.protect('create');
    const [backup] = w.service.backups();
    const file = new Blob([JSON.stringify(await w.protect('export', backup))]);
    await w.save(2);
    for (const options of [backup, { file }]) {
        await w.protect('status', options);
        await w.check(1, 2);
        const frame = await w.service.inspect([S,C], noop);
        assert.equal(frame.receipts.get(S).size, 1);
        assert.equal(frame.receipts.get(C).size, 2);
        await w.run('undo'); await w.check(2);
    }
    const peer = await room('乙', w.disk);
    await assert.rejects(peer.protect('status', { file }), { code: 'PROGRESS_CORRUPT' });
    await peer.check(null);
});

test('清空后仍能彻底清除备份中的单应用，其他参与者可找回且不复活已删副本', async () => {
    const w = await room();
    await w.save(9); await w.protect('reset');
    await w.service.clear(C, noop);
    const [backup] = w.service.backups();
    assert.deepEqual(backup.owners, [S]);
    assert.doesNotMatch((await w.protect('export', backup)).progress.raw, /专属副本/);
    await w.protect('restore', backup);
    await w.check(9, null);
    await w.service.clear(S, noop);
    assert.equal(w.service.backups().length, 0);
    assert.equal(await w.raw(), undefined);
});

test('备份满额、拒绝删除、写入超额不丢主数据；手动删除仅限选定记录', async () => {
    const w = await room();
    for (let n = 1; n <= 3; n++) { await w.save(n); await w.protect('create'); }
    await w.save(4);
    const raw = await w.raw(), backups = w.service.backups();
    await assert.rejects(w.protect('reset'), { code: 'BACKUP_FULL' });
    w.decisions.allow = () => false;
    await w.protect('delete', backups[1]);
    assert.deepEqual(w.service.backups(), backups);
    w.decisions.allow = () => true;
    await w.protect('delete', backups[1]);
    assert.deepEqual(w.service.backups(), [backups[0],backups[2]]);
    w.disk.hooks.quota = true;
    await assert.rejects(w.protect('reset'), { code: 'QUOTA' });
    assert.equal(await w.raw(), raw);
    assert.deepEqual((await w.reopen()).service.backups(), [backups[0],backups[2]]);
});

test('切候选、换聊天、未保存、备份读回异常和确认后损坏均阻止清空', async () => {
    for (const kind of ['swipe','leave','draft','readback','corrupt','missing','late-write']) {
        const w = await room();
        await w.save(5);
        const raw = await w.raw();
        const vault = JSON.stringify(['progress-backups', w.key]);
        if (kind === 'readback') w.disk.hooks.afterWrite = data => { data.get(vault)[0].raw = 'broken'; };
        w.decisions.allow = async prompt => {
            if (!prompt.dangerous) return true;
            if (kind === 'swipe') w.swipe(1);
            if (kind === 'leave') w.life.abort();
            if (kind === 'draft') w.drafts.set(S,{ memory: { draft: { entries: { old: {} } } } });
            if (kind === 'corrupt') w.disk.data.get(vault)[0].raw = 'broken';
            if (kind === 'missing') w.disk.data.delete(vault);
            if (kind === 'late-write') await (await w.reopen()).save(99);
            return true;
        };
        await assert.rejects(w.protect('reset'), err =>
            ['CONFLICT','EXPIRED','DIRTY','UNCONFIRMED'].includes(err.code), kind);
        if (kind === 'late-write') await (await w.reopen()).check(99);
        else assert.equal(await w.raw(), raw, kind);
    }
});

test('重读使用真实存储并保留草稿，陈旧窗口不以旧状态覆盖新保存', async () => {
    const w = await room();
    await w.save(4);
    const v = await w.view();
    v.keep({ ref: v.read().ref, value: money(8) });
    assert.deepEqual((await v.reload()).draft, money(8));
    assert.equal((await w.service.verify()).owners, 2);
    await (await w.reopen()).save(9);
    await assert.rejects(v.reload(), { code: 'CONFLICT' });
    await assert.rejects(w.service.verify(), { code: 'CONFLICT' });
    await (await w.reopen()).check(9);
});

test('写作和正文共用场景时钟，到期后从写作选择中移除，正文只保留历史', async () => {
    const w = await room();
    const skill = { ...definition('bird', { title:'听懂鸟语', source:'手册', text:'听见鸟叫' }),
        mode:'direct', duration:'10', rule:'使用者能听懂鸟语。', scope:'岸边', condition:'离开' };
    const value = effects.launch({ ...effects.empty(), clock:0 }, skill, {
        ...effects.activation(skill), user:'旅人', notify:true,
    }, 'bird');
    const active = await w.service.inspect([E,T], noop);
    await active.submit({ values:{ [E]:value, [T]:{ ...scene.empty(), clock:0 } }, label:'出发' });
    const prefs = () => ({ enabled:true, skills:[skill] }), matches = () => true;
    const material = () => w.service.material({ owners:[E], active:noop, prefs, matches, clock:T });
    const pick = () => w.service.pick({ owners:[E,T], receiver:'写作', check:noop, matches, prefs });
    w.decisions.allow = prompt => prompt.choices ? [0] : true;
    assert.equal((await pick()).items[0].owner, E);
    assert.equal((await material()).reminders.length, 1);
    const time = await w.view(T);
    await time.run({ type:'edit', head:time.read().head, value:{ ...scene.empty(),clock:11 } });
    const expired = (await material()).reminders;
    assert.equal(expired.length, 1);
    assert.match(expired[0].text, /已到期 · 仅历史[\s\S]*听懂鸟语/);
    w.decisions.allow = prompt => {
        assert.ok(prompt.choices.every(row => row.owner !== E));
        return false;
    };
    try { assert.equal(await pick(), null); }
    catch (error) { assert.equal(error.code, 'EMPTY'); }
    assert.equal((await w.view(E)).read().saved.clock, 0);
});

test('同文异聊草稿标识分开，引用返回当前路径修订且不受调用方改写', async () => {
    const a = await room('甲'), b = await room('乙');
    assert.notEqual((await a.view()).read().draftScope.key, (await b.view()).read().draftScope.key);
    a.scope.context().chat.unshift({ is_user:true, mes:'启程' }, { is_system:true, mes:'系统行' });
    const frame = await a.service.inspect([S], noop);
    const { floor, candidate, revision } = timeline(a.scope).at(-1);
    const cited = frame.cite(0, '登船');
    cited.floor = 0;
    assert.deepEqual(frame.cite(0, '登船'), { floor, candidate, revision });
    Object.assign(a.scope.context().chat.at(-1), { swipe_id:1, mes:'离岸' });
    assert.throws(() => frame.cite(0, '登船'), { code:'EXPIRED' });
});

test('真实会话和存储 · 在回执丢失后核对备份实体，清空后仍可按应用彻底清除', async () => {
    const w = await room();
    await w.save(8);
    const real = w.storage.commit;
    w.storage.commit = async (...args) => {
        await real(...args);
        if (args[4]?.backups) throw Error('模拟事务回执丢失');
    };
    const session = await openSession({ scope:w.scope, storage:w.storage, directory:createDirectory(catalog, contracts),
        signal:w.life.signal, contracts, drafts:w.drafts, confirm:async () => true, report:noop,changed:noop,committed:noop });
    await session.protect('reset');
    assert.equal(await w.raw(), undefined);
    assert.ok(session.snapshot().apps.find(app=>app.id===C).hasData);
    await session.manage(C, 'clear');
    assert.equal(session.snapshot().apps.find(app=>app.id===C).hasData, false);
    assert.equal(session.backups().length, 1);
    await session.protect('restore', session.backups()[0]);
    await (await w.reopen()).check(8, null);
});

test('丢回执且本机备份损坏时，不将索引写入当作核验成功', async () => {
    const w = await room();
    await w.save(8);
    const original = await w.raw();
    const real = w.storage.commit;
    w.storage.commit = async (...args) => {
        await real(...args);
        w.disk.data.get(JSON.stringify(['progress-backups',w.key]))[0].raw = '伪造';
        throw Error('未收到写入回执');
    };
    const session = await openSession({ scope:w.scope, storage:w.storage, directory:createDirectory(catalog, contracts),
        signal:w.life.signal, contracts, drafts:w.drafts, confirm:async () => true, report:noop,changed:noop,committed:noop });
    await assert.rejects(session.protect('reset'), /未收到写入回执/);
    assert.equal(await w.raw(), original);
});
