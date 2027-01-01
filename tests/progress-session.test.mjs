import assert from 'node:assert/strict';
import test from 'node:test';
import { openSession } from '../core/session.js';
import { createDirectory } from '../core/directory.js';
import { checkCommit, emptyRecord } from '../core/storage.js';
import { catalog, contracts } from '../catalog.js';
import { bindServices } from '../host/tavern.js';
import { selection } from '../host/selection.js';
import { emptyGraph, apply, encode, decode, locate, content } from '../services/progress/model.js';
import * as status from '../apps/status/model.js';
import * as copies from '../apps/copies/model.js';
import { withRule, defaults } from '../apps/copies/rules.js';

const S = 'amin.status', C = 'amin.copies', W = 'amin.writing', R = 'amin.reading';
const models = new Map([[S, { ...status, schema: 1 }], [C, { ...copies, schema: 1 }]]);
const card = { items: [{ id: 'source-id', kind: 'character', title: '林岚', text: '同行',
    origin: { id: 'host-private-id', source: 'private-file.png' }, baseline: { title: '原名', text: '隐藏的旧原文' } }] };
const budget = { groups: [{ id: 'account', title: '旅行', fields: [
    { id: 'balance', type: 'number', name: '余额', value: '70' },
    { id: 'todo', type: 'text', name: '待办', value: '不分享的其他状态' },
] }] };

async function harness({ installed = [W,R,S,C], ack, initial } = {}) {
    const life = new AbortController(), chat = [{ mes: '车站' }], key = 'chat-A';
    const calls = [], reports = [], events = [];
    const ctx = { chat, mainApi: 'offline', async generateRaw(body) { calls.push(body); return '["好","可以"]'; } };
    const scope = { key, label: '甲', assertActive() { life.signal.throwIfAborted(); }, context: () => ctx };
    const { tokens } = selection(scope);
    let graph = apply(emptyGraph(key), tokens, S, models, { head: -1, type: 'edit', value: budget });
    graph = apply(graph, tokens, C, models, { head: 0, type: 'edit', value: card });
    const { raw, meta } = encode(graph, key, models);
    const state = { ...emptyRecord(key), revision: 1, token: 'original', progress: meta };
    for (const id of installed) state.apps[id] = { instance: 'initial-' + id, enabled: true };
    const memory = { record: state, raw, ack, confirm: async () => [0], attempts: 0, reads: 0 };
    initial?.(memory);
    const storage = {
        async load() { return structuredClone(memory.record); },
        async raw() { return structuredClone(memory.record); },
        async rawProgress() { memory.reads++; return memory.raw; },
        async commit(old, next, check, signal, attachment) {
            memory.attempts++;
            checkCommit(old, next, memory.record);
            check();
            if (attachment) {
                assert.equal(attachment.previous, memory.raw);
                memory.raw = attachment.raw;
            }
            memory.record = structuredClone(next);
            await memory.ack?.(memory);
        },
    };
    const directory = createDirectory(catalog.map(pkg => [W, R].includes(pkg.manifest.id) ?
        { ...pkg, load: async () => ({ activate: sdk => ({ mount(root) { root.sdk = sdk; } }) }) } : pkg), contracts);
    const session = await openSession({ scope, directory, contracts, signal: life.signal, storage,
        drafts: new Map(), confirm: options => memory.confirm(options), report: item => reports.push(item),
        changed() {}, bindServices, committed: (key, token) => events.push([key, token]) });
    const app = async (id = W) => {
        const root = {};
        await session.mount(id, root);
        return root.sdk;
    };
    return { session, storage, memory, life, ctx, app, calls, reports, events, tokens };
}

test('联动页只预览已选和已授权字段，开启、取消、切候选和撤销均不调用模型', async () => {
    const h = await harness({ initial({record}) {
        record.preferences = { [S]: { version: 1, value: { remind: ['balance'] } } };
    } });
    const { session, memory } = h;
    assert.deepEqual((await session.materials({review:true})).reminders, []);
    await assert.rejects(session.enablePrompt(W), {code:'DENIED'});
    let preview;
    memory.confirm = async p => { preview=p.preview; return false; };
    assert.equal(await session.enablePrompt(S),false);
    assert.match(preview,/余额.*70/);
    assert.doesNotMatch(preview,/不分享|隐藏的旧原文/);
    assert.equal(memory.attempts,0);
    memory.confirm=async () => { h.ctx.chat[0].mes='更换候选'; return true; };
    await assert.rejects(session.enablePrompt(S),{code:'EXPIRED'});
    assert.equal(memory.attempts,0);
    h.ctx.chat[0].mes='车站';
    memory.confirm=async () => true;
    assert.equal(await session.enablePrompt(S),true);
    const shown=await session.materials({review:true});
    assert.equal(shown.reminders.length,1);
    assert.match(shown.reminders[0].text,/余额.*70/);
    assert.equal(shown.replacements.length,0);
    assert.equal(memory.attempts,1);
    assert.equal(h.calls.length,0);
    await session.revoke(S,'prompt');
    assert.throws(shown.check,{code:'EXPIRED'});
    assert.deepEqual((await session.materials({review:true})).reminders,[]);
    h.life.abort();
});

test('成组开启正文来源先复核当前内容，取消或换候选零写入，同意一次提交且能单独撤销', async () => {
    const h = await harness({ initial({ record }) {
        record.preferences = {
            [S]: { version: 1, value: { remind: ['balance'] } },
            [C]: { version: 1, value: withRule(null,
                { ...defaults(card.items[0]), send: true }, card.items[0]) },
        };
    } });
    const { session, memory } = h;
    const review = [C, S];
    await assert.rejects(session.enablePrompts([S, S]), { code: 'DENIED' });
    await assert.rejects(session.enablePrompts([S, W]), { code: 'DENIED' });
    let shown = 0;
    memory.confirm = async p => {
        shown++;
        assert.match(p.preview, /林岚[\s\S]*同行[\s\S]*余额.*70/);
        assert.doesNotMatch(p.preview, /不分享|原名|隐藏|source-id|private/);
        return false;
    };
    assert.equal(await session.enablePrompts(review), false);
    assert.equal(shown, 1);
    memory.confirm = async () => { h.ctx.chat[0].mes = '另一回复'; return true; };
    await assert.rejects(session.enablePrompts(review), { code: 'EXPIRED' });
    h.ctx.chat[0].mes = '车站';
    assert.equal(memory.attempts, 0);
    memory.confirm = async () => true;
    assert.equal(await session.enablePrompts(review), true);
    assert.equal(memory.attempts, 1);
    for (const id of review) assert.equal(memory.record.apps[id].prompt, true);
    await assert.rejects(session.enablePrompts(review), { code: 'DENIED' });
    await session.revoke(S, 'prompt');
    assert.deepEqual((await session.materials({ review: true })).reminders, []);
    assert.equal(memory.record.apps[C].prompt, true);
    assert.equal(h.calls.length, 0);
    h.life.abort();
});

test('丢失提交回执后，两份记录与本次提案都完全一致才确认成功，绝不重复提交', async () => {
    const h = await harness({ installed: [W,S], ack: async () => { throw Error('ack lost'); } });
    await h.session.manage(C, 'clear');
    const { record, raw } = h.memory;
    assert.equal(record.revision, 2);
    assert.equal(h.session.snapshot().revision, 2);
    assert.equal(h.memory.attempts, 1);
    assert.equal(h.events.length, 1);
    assert.equal(h.reports.length, 1);
    assert.equal(decode(record.key, record.progress, raw, models).owners[C], undefined);
    assert.ok(!raw.includes('隐藏的旧原文'));
});

test('回执丢失后主记录或独立资料任一不符，不能提示成功或自动重试', async () => {
    for (const reason of ['payload','receipt','read']) {
        const h = await harness({ installed: [S], ack: async memory => {
            if (reason === 'payload') memory.raw += ' ';
            if (reason === 'receipt') memory.record.token = 'another-token';
            if (reason === 'read') h.storage.raw = async () => { throw Error('unavailable'); };
            throw Error('ack lost');
        } });
        await assert.rejects(h.session.manage(C, 'clear'), /ack lost/);
        assert.equal(h.session.snapshot().revision, 1);
        assert.equal(h.memory.attempts, 1);
        assert.deepEqual(h.events, []);
        assert.deepEqual(h.reports, []);
    }
});

test('启动写作不读取任何进度，朗读未获引用能力，选择时只交付明确勾选的保存值', async () => {
    const h = await harness(), writing = await h.app();
    assert.equal((await h.app(R)).references, undefined);
    assert.equal(writing.references.available(), true);
    assert.equal(h.memory.reads, 0);
    h.memory.confirm = async request => {
        assert.equal(request.choices.length, 3);
        assert.doesNotMatch(JSON.stringify(request.choices), /private|source-id|隐藏|原名/);
        assert.match(request.description, /第 1 楼/);
        return [0,2];
    };
    const picked = await writing.references.pick();
    assert.deepEqual(picked.items.map(r => r.text), ['70','同行']);
    assert.doesNotMatch(JSON.stringify(picked), /待办|不分享|private|source-id|隐藏/);
    assert.equal(h.memory.attempts, 0);
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.session.snapshot().apps.filter(a => a.running).map(a => a.id), [W,R]);
});

test('停供的副本不进入按次选择，其他应用仍可选取，同一条候选的旧引用也需重验来源偏好', async () => {
    const hidden = {version:1,value:{privateCopies:['source-id']}};
    const h = await harness({ initial(memory) { memory.record.preferences = { [C]:hidden }; } });
    const writing = await h.app();
    h.memory.confirm = async request => {
        assert.equal(request.choices.length,2);
        assert.ok(request.choices.every(row => row.owner === S));
        assert.doesNotMatch(JSON.stringify(request.choices),/同行|林岚|隐藏/);
        return [0];
    };
    const picked = await writing.references.pick();
    assert.equal(picked.items[0].text,'70');
    const second = await harness({installed:[W,C]});
    const receiver = await second.app();
    const ref = await receiver.references.pick();
    assert.equal(ref.items[0].text,'同行');
    second.memory.record.preferences = {[C]:hidden};
    await assert.rejects(ref.verify(),{code:'EXPIRED'});
    assert.deepEqual(second.calls,[]);
});

test('资料未启用或未安装时不提供，取消和非法选择不交付任何内容', async () => {
    const h = await harness({ installed: [W,C] });
    const writing = await h.app();
    h.memory.confirm = async ({ choices }) => {
        assert.equal(choices.length, 1);
        assert.equal(choices[0].text, '同行');
        return false;
    };
    assert.equal(await writing.references.pick(), null);
    for (const invalid of [true, [0,0], [1], [-1], [], ['0']]) {
        h.memory.confirm = async () => invalid;
        await assert.rejects(writing.references.pick(), { code: 'DECLINED' });
    }
    await h.session.manage(C, 'disable');
    assert.equal(writing.references.available(), false);
    await assert.rejects(writing.references.pick(), { code: 'UNAVAILABLE' });
});

test('选择期间换楼、停止、旧窗口卸载后重装或版本变化，未交付任何旧内容', async () => {
    for (const why of ['row','abort','instance','revision']) {
        const h = await harness(), writing = await h.app();
        const task = new AbortController();
        h.memory.confirm = async () => {
            if (why === 'row') h.ctx.chat[0].mes = '换楼';
            if (why === 'abort') task.abort();
            if (why === 'instance') h.memory.record.apps[S].instance = 'newer';
            if (why === 'revision') h.memory.record.progress.digest = 'f'.repeat(64);
            return [0];
        };
        await assert.rejects(writing.references.pick({ signal: task.signal }), { code: 'EXPIRED' });
        assert.equal(h.memory.attempts, 0);
        assert.equal(h.calls.length, 0);
    }
});

test('已勾选的资料在最后确认期间被另一窗口更新，阻止调用模型，单独写作仍可正常调用', async () => {
    for (const why of ['other','revoked','swipe']) {
        const h = await harness(), writing = await h.app();
        const ref = await writing.references.pick();
        h.memory.confirm = async () => {
            if (why === 'other') h.memory.record.progress.digest = 'd'.repeat(64);
            if (why === 'revoked') h.memory.record.apps[S].enabled = false;
            if (why === 'swipe') h.ctx.chat[0].mes = '另一个候选';
            return true;
        };
        await assert.rejects(writing.host.generate('带参考', { verify: ref.verify, assertActive: ref.assertActive }),
            { code: 'EXPIRED' });
        assert.deepEqual(h.calls, []);
        await writing.host.generate('独立使用');
        assert.equal(h.calls[0].prompt, '独立使用');
    }
});

test('模型返回之后重新核对参与者，失效后不接收旧结果', async () => {
    const h = await harness(), writing = await h.app();
    const ref = await writing.references.pick();
    h.memory.confirm = async () => true;
    h.ctx.generateRaw = async () => {
        delete h.memory.record.apps[C];
        return '["过期"]';
    };
    await assert.rejects(writing.host.generate('带参考', { verify: ref.verify, assertActive: ref.assertActive }),
        { code: 'EXPIRED' });
    assert.equal(h.memory.attempts, 0);
});

test('导出排除其他聊天或无法归属的原始记录，对校验不符的本聊文件显式警告', async () => {
    const h = await harness();
    const original = h.memory.raw;
    assert.equal((await h.session.exportAll()).progress.raw, original);
    for (const bad of [undefined, null, '{', '{"key":"chat-B","secret":"其他聊天"}']) {
        h.memory.raw = bad;
        const data = await h.session.exportAll();
        assert.equal(data.progress, undefined);
        assert.doesNotMatch(JSON.stringify(data), /其他聊天/);
        assert.ok(data.omitted.length);
    }
    h.memory.raw = original + ' ';
    const damaged = await h.session.exportAll();
    assert.match(damaged.warning, /核对/);
    assert.equal(damaged.progress.raw, original + ' ');
});

function fileOf(value) {
    const text = JSON.stringify(value);
    return { size: Buffer.byteLength(text), async text() { return text; } };
}

function blank(memory) {
    delete memory.record.progress;
    memory.raw = undefined;
}

function backupOf(h, options = {}) {
    const key = options.key ?? h.memory.record.key;
    const value = structuredClone(budget);
    value.groups[0].fields[0].value = '100';
    let graph = apply(emptyGraph(key), h.tokens, S, models, { type: 'edit', head: -1, value });
    if (!options.single) {
        const source = structuredClone(card);
        source.items[0].text = '初识';
        graph = apply(graph, h.tokens, C, models, { type: 'edit', head: 0, value: source });
    }
    const { head } = locate(graph, h.tokens);
    graph = apply(graph, h.tokens, S, models, { type: 'pin', head, title: '行程前' });
    const { raw, meta } = encode(graph, key, models);
    return { format: 'amin-app-content/1', chat: '可改的标题', data: { [W]: '不能带回的草稿' },
        grants: { fake: true }, apps: { [S]: { enabled: true } }, progress: { raw, index: meta } };
}

test('空库从同一聊天完整恢复，保留全部进度历史且不安装应用、不覆盖草稿、不恢复授权', async () => {
    const h = await harness({ initial: blank, installed: [W] });
    const before = structuredClone(h.memory.record), backup = backupOf(h);
    h.memory.confirm = async prompt => {
        assert.match(prompt.preview, /行程前/);
        assert.match(prompt.title, /历史/);
        return true;
    };
    await h.session.restoreProgress(fileOf(backup));
    const { record, raw } = h.memory;
    assert.deepEqual(record.apps, before.apps);
    assert.deepEqual(record.grants, before.grants);
    assert.deepEqual(record.data, before.data);
    assert.equal(raw, backup.progress.raw);
    assert.equal(h.memory.attempts, 1);
    assert.match(h.reports.at(-1).text, /已恢复并核对/);
    assert.equal((await h.session.exportAll()).progress.raw, backup.progress.raw);
    await h.session.restoreProgress(fileOf(backup));
    assert.match(h.reports.at(-1).text, /完全一致/);
    assert.equal(h.memory.attempts, 1);
});

test('从文件读一个存档只加一个本地版本，预览两款应用，读回后一次撤销全部更改', async () => {
    const h = await harness(), backup = backupOf(h);
    const prompts = [];
    h.memory.confirm = async prompt => { prompts.push(prompt); return prompt.single ? [0] : true; };
    await h.session.restoreProgress(fileOf(backup));
    assert.equal(prompts.length, 2);
    assert.equal(prompts[0].choices[0].title, '存档 · 行程前');
    for (const value of ['70','100','同行','初识']) assert.ok(prompts[1].preview.includes(value));
    const { record, raw } = h.memory;
    const g = decode(record.key, record.progress, raw, models);
    assert.equal(g.changes.length, 3);
    assert.equal(g.changes[2].action, 'restoreFile');
    assert.equal(g.pins.length, 0);
    assert.equal(content(g, 2, S, status).groups[0].fields[0].value, '100');
    assert.equal(content(g, 2, C, copies).items[0].text, '初识');
    assert.equal(h.memory.attempts, 1);
    await assert.rejects(h.session.restoreProgress(fileOf(backup)), { code: 'UNCHANGED' });
    assert.equal(h.memory.attempts, 1);
    const undo = apply(g, h.tokens, S, models, { type: 'undo', head: 2 });
    assert.deepEqual(content(undo, 3, S, status), budget);
    assert.deepEqual(content(undo, 3, C, copies), card);
    assert.doesNotThrow(() => encode(undo, record.key, models));
});

test('拒绝其他聊天、无进度、旧格式、校验不符和缺失参与应用的文件，不提示确认也不改变记录', async () => {
    const h = await harness();
    const corrupt = backupOf(h);
    corrupt.progress.raw = corrupt.progress.raw.replace('初识','被修改');
    const inputs = [{}, { format: 'legacy' }, backupOf(h, { key: 'chat-B' }),
        { ...backupOf(h), omitted: ['缺失'] }, corrupt, backupOf(h, { single: true })];
    let confirm = 0;
    const before = h.memory.raw;
    h.memory.confirm = async () => { confirm++; return true; };
    for (const data of inputs) await assert.rejects(h.session.restoreProgress(fileOf(data)));
    await assert.rejects(h.session.restoreProgress({ size: 34 * 1024 * 1024 }), { code: 'FILE_SIZE' });
    await assert.rejects(h.session.restoreProgress({ size: 1, text: async () => '{' }), { code: 'FILE' });
    assert.equal(confirm, 0);
    assert.equal(h.memory.raw, before);
    assert.equal(h.memory.attempts, 0);
});

test('失去独立资料时只接受索引完全一致的备份，已有损坏内容不会被覆盖', async () => {
    const h = await harness();
    const saved = await h.session.exportAll();
    h.memory.raw = undefined;
    h.memory.confirm = async () => true;
    await assert.rejects(h.session.restoreProgress(fileOf(backupOf(h))), { code: 'MISSING' });
    assert.equal(h.memory.attempts, 0);
    await h.session.restoreProgress(fileOf(saved));
    const { raw, record } = h.memory;
    const g = decode(record.key, record.progress, raw, models);
    assert.equal(g.revision, saved.progress.index.revision + 1);
    assert.deepEqual(g.changes, JSON.parse(saved.progress.raw).changes);
    h.memory.raw = 'foreign';
    await assert.rejects(h.session.restoreProgress(fileOf(saved)), { code: 'PROGRESS_CORRUPT' });
    assert.equal(h.memory.raw, 'foreign');
    assert.equal(h.memory.attempts, 1);
});

test('恢复中取消、换聊天、换候选或确认后别处先保存，绝不误报恢复成功', async () => {
    for (const why of ['cancel-first','cancel-last','leave','message','conflict']) {
        const h = await harness();
        const before = h.memory.raw;
        h.memory.confirm = async question => {
            if (question.single) return why === 'cancel-first' ? false : [0];
            if (why === 'message') h.ctx.chat[0].mes = '变更';
            if (why === 'leave') h.life.abort();
            if (why === 'conflict') h.memory.record.token = 'changed';
            return why !== 'cancel-last';
        };
        const done = h.session.restoreProgress(fileOf(backupOf(h)));
        if (why.startsWith('cancel')) await done;
        else await assert.rejects(done, { code: why === 'conflict' ? 'CONFLICT' : 'EXPIRED' });
        assert.equal(h.memory.raw, before);
        assert.deepEqual(h.reports, []);
        assert.deepEqual(h.events, []);
    }
});

test('恢复提交后另一个窗口改了独立资料，读回不符不显示成功', async () => {
    const h = await harness({ initial: blank, ack: async memory => { memory.raw += ' '; } });
    h.memory.confirm = async () => true;
    await assert.rejects(h.session.restoreProgress(fileOf(backupOf(h))), { code: 'UNCONFIRMED' });
    assert.equal(h.memory.attempts, 1);
    assert.deepEqual(h.reports, []);
});
