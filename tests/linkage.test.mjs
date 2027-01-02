import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { activate } from '../apps/linkage/index.js';
import { recoverEvents } from '../apps/linkage/recovery.js';
import { evaluate, requestFor, fieldsOf, sourceOf, selectedActions, literalStatus } from '../apps/linkage/analysis.js';
import { bindServices, watchTavern } from '../host/tavern.js';
import { selection } from '../host/selection.js';
import { openSession } from '../core/session.js';
import { checkCommit, emptyRecord } from '../core/storage.js';
import { createDirectory } from '../core/directory.js';
import { catalog, contracts } from '../catalog.js';
import { apply, emptyGraph, encode, decode, locate, content } from '../services/progress/model.js';
import { historyDetails } from '../services/progress/history.js';
import * as copies from '../apps/copies/model.js';
import { createSheet } from '../apps/copies/tree.js';
import { defaults, sections } from '../apps/copies/rules.js';
import * as status from '../apps/status/model.js';
import * as inventory from '../apps/inventory/model.js';

const S = 'amin.status', I = 'amin.inventory', L = 'amin.linkage', C = 'amin.copies';
const amount = '我花了30元买了一张车票。', reply = amount + '列车进站。';
const coin = { groups: [{ id: 'trip', title: '行程', fields: [
    { id: 'v', name: '人数', value: '2', type: 'number' }, { id: 'p', name: '站点', value: '旅店', type: 'text' },
] }] };
const wallet = inventory.transact(inventory.empty(), { type: 'account', id: 'w', amount: '100.00',
    data: { name: '钱包', owner: '我', unit: '元' } });
const models = new Map([[S, { ...status, schema: 1 }], [I, { ...inventory, schema: 1 }], [C, { ...copies, schema: 1 }]]);
const buy = { field: 'F1', purchase: { item: '车票', amount: '30.00', quantity: 1 } };
const event = (quote = amount, changes = [buy], extra = {}) => ({ quote, reason: '买票', changes, ...extra });
const output = (...events) => JSON.stringify({ events });

function environment(text = reply, panels = []) {
    const key = 'trial', chat = [{ is_user: true, mes: '别带入机密附件', name: '旅客' },
        { mes: text, name: '林岚', swipes: [text, '车站停运。'], swipe_id: 0 }];
    const data = { chat, aminPreview: true, mainApi: 'mock', generateRaw: async arg => { env.sent.push(arg); return env.response; } };
    const env = { key, data, chat, sent: [], requests: [], reports: [], response: output(), permit: true };
    const scope = { key, label: '甲', context: () => data, assertActive() {} };
    const tokens = selection(scope).tokens.slice(0, -1);
    let graph = emptyGraph(key);
    for (const [owner, value] of [[S, coin], [I, wallet]]) {
        graph = apply(graph, tokens, owner, models, { type: 'edit', value, head: locate(graph, tokens).head });
    }
    if (panels.length) graph = apply(graph, tokens, C, models,
        { type: 'edit', value: { items: panels }, head: locate(graph, tokens).head });
    const initial = encode(graph, key, models);
    env.raw = initial.raw;
    const record = emptyRecord(key);
    record.token = 'initial';
    record.revision++;
    record.progress = initial.meta;
    for (const id of [S, I, L]) record.apps[id] = { instance: 'instance-' + id, enabled: true };
    if (panels.length) {
        record.apps[C] = { instance: 'copies1', enabled: true };
        const grants = panels.map(item => {
            const { node } = sections(item)[0];
            return { ...defaults(item), propose: true, enabled: true, natural: false,
                editors: [{ name: '记录员', sections: [{ id: node.id, name: node.name }] }] };
        });
        record.preferences = { [C]: { version: 1, value: { panels: grants } } };
    }
    env.record = record;
    const storage = {
        async load() { return structuredClone(env.record); },
        async raw() { return structuredClone(env.record); },
        async rawProgress() { return env.raw; },
        async commit(old, next, verify, signal, attachment) {
            if (env.hold) await env.hold;
            checkCommit(old, next, env.record);
            verify();
            if (env.fail) throw Error('写盘失败');
            if (attachment) { assert.equal(attachment.previous, env.raw); env.raw = attachment.raw; }
            env.record = structuredClone(next);
            if (env.lost) throw Error('回执丢失');
        },
    };
    const directory = createDirectory(catalog.map(pkg => pkg.manifest.id !== L ? pkg : {
        ...pkg, load: async () => ({ activate(ctx) {
            env.ctx = ctx;
            return { ...activate(ctx), mount() {} };
        } }),
    }), contracts);
    env.open = async (completed = false) => {
        env.life?.abort();
        env.life = new AbortController();
        const session = env.session = await openSession({ scope: { ...scope, completed }, storage, directory, contracts,
            drafts: new Map(), signal: env.life.signal, changed() {}, report: entry => env.reports.push(entry),
            confirm: async options => { env.requests.push(options); return env.permit; }, bindServices });
        await session.mount(L, {});
        return session;
    };
    env.tx = () => env.ctx.batch.open();
    env.history = () => historyDetails(decode(key, env.record.progress, env.raw, models),
        id => id, env.record.progress, selection(scope).tokens, chat);
    env.read = owner => {
        const g = decode(key, env.record.progress, env.raw, models);
        return content(g, locate(g, selection(scope).tokens).head, owner, models.get(owner));
    };
    env.swipe = i => { chat[1].swipe_id = i; chat[1].mes = chat[1].swipes[i]; };
    return env;
}

async function purchaseContext(text = reply) {
    const env = environment(text);
    await env.open();
    const tx = await env.tx();
    const fields = fieldsOf(tx).filter(field => field.paid);
    const source = sourceOf(env.ctx.host.timeline());
    const parse = (...events) => evaluate(output(...events), source, fields, tx);
    return { env, tx, fields, source, parse };
}

test('联动取回 · 只限完整事件，截断或坏项不拆单，同句扣款须复核，取消和换候选不写账', async () => {
    const { env,tx,fields,source }=await purchaseContext();
    const valid=event(amount,[buy],{reason:'检查“车票”中的 ]}, {" 与 \\ 引号'});
    const mixed=event(amount,[buy,{field:'F99',after:'5'}]);
    const prefix=output(mixed,valid,event('不存在的付款。')).slice(0,-2);
    const raw=prefix+',{"reason":"截断在 \\" 中间';
    assert.throws(()=>evaluate(raw,source,fields,tx),/完整的 JSON/);
    const job=recoverEvents(raw,source,fields,tx);
    assert.deepEqual(job.events.map(row=>row.originalIndex),[2]);
    assert.equal(job.events[0].selected,false);
    assert.equal(job.notes.length,3);
    assert.match(job.notes.join(' '),/第 1 个事件.*第 2 项变化.*第 3 个事件.*末尾不完整/);
    assert.throws(()=>job.selected(),/没有选中/);
    job.events[0].selected=true;
    const { commands,balances }=job.selected();
    assert.deepEqual(balances,['70.00']);
    assert.equal(commands.length,1);
    assert.equal(commands[0].method,'purchase');
    const duplicate=recoverEvents(output(valid,valid),source,fields,tx);
    duplicate.events.forEach(event=>event.selected=true);
    assert.throws(()=>duplicate.selected(),/重复/);
    env.permit=false;
    assert.equal(await tx.commit(commands),false);
    assert.equal(env.read(I).accounts[0].balance,10000);
    env.permit=true;
    env.swipe(1);
    assert.throws(()=>job.selected(),{code:'EXPIRED'});
    env.swipe(0);
    assert.equal(env.read(I).accounts[0].balance,10000);
    assert.equal(env.sent.length,0);
});

test('联动取回 · 不从错误根、未闭合事件、夹杂指令和超限结果中猜测内容',async()=>{
    const {env,tx,fields,source}=await purchaseContext();
    const good=output(event());
    for(const raw of [good.slice(0,-3), '其他内容'+good,good+'{}',good.slice(0,-1)+',"commands":[]}',
        '{"events":['+JSON.stringify(event())+'}}',output(...Array(41).fill(event())),
        output(event(amount,[buy],{reason:'长'.repeat(401)})),output(event(amount,[buy],{reason:''})),
        good+' '.repeat(120000)]){
        assert.throws(()=>recoverEvents(raw,source,fields,tx));
    }
    assert.equal(env.read(I).accounts[0].balance,10000);
});

test('联动 · 请求只包括勾选字段和相邻输入，拒绝未完成正文，保留长回复全文', async () => {
    const { env, fields, source } = await purchaseContext();
    const prompt = requestFor(source, fields);
    assert.match(prompt, /100\.00/u);
    assert.doesNotMatch(prompt, /别带入机密附件|旅店|w\.balance|instance-/u);
    assert.match(requestFor(sourceOf(env.ctx.host.timeline(), true), fields), /机密附件/u);
    assert.throws(() => sourceOf([{ text: '只到用户输入', isUser: true }]));
    const long = '长'.repeat(100001)+'尾';
    assert.ok(requestFor(sourceOf([{text:long}]),fields).includes(long));
    assert.throws(() => requestFor(source, [{ ...fields[0], mode: 'read' }]));
    assert.equal(env.sent.length, 0);
});

test('联动 · 依据或理由超限不自动截断，修正后仍只预览，报错定位到具体事件', async () => {
    const full = '沿'.repeat(1601 - amount.length) + amount;
    const { env, parse } = await purchaseContext(full);
    const quote = full.slice(1);
    const reason = '理'.repeat(400);
    assert.throws(() => parse(event(full)), /第 1 个事件.*依据/u);
    assert.throws(() => parse(event(quote, [buy], { reason: reason + '由' })), /第 1 个事件.*理由/u);
    assert.throws(() => parse(event(quote, [buy], { reason: '分\n行' })), /第 1 个事件.*理由/u);
    const preview = parse(event(quote, [buy], { reason }));
    assert.equal(preview[0].quote, quote);
    assert.equal(preview[0].reason, reason);
    assert.equal(env.read(I).accounts[0].balance, 10000);
    assert.equal(env.sent.length, 0);
});

test('联动 · 购票收支与入库一起保存，只属于本候选，回执丢失和换个理由重试均不重复扣费', async () => {
    const { env, tx, parse } = await purchaseContext();
    const cmds = selectedActions(parse(event())).commands;
    env.permit = false;
    assert.equal(await tx.commit(cmds), false);
    assert.equal(env.read(I).accounts[0].balance, 10000);
    env.permit = true;
    env.fail = true;
    await assert.rejects(tx.commit(cmds), /写盘失败/u);
    env.fail = false;
    env.lost = true;
    assert.equal(await tx.commit(cmds), true);
    env.lost = false;
    assert.equal(env.read(I).accounts[0].balance, 7000);
    assert.equal(env.read(I).items[0].quantity, 1);
    assert.deepEqual(env.history().versions.at(-1).quotes, [amount]);
    assert.equal(env.raw.includes(amount), false);
    env.swipe(1);
    assert.deepEqual(env.read(I), wallet);
    assert.equal(env.history().versions.at(-1).quotes, undefined);
    env.swipe(0);
    await env.open();
    const next = await env.tx();
    const fields = fieldsOf(next).filter(f => f.paid);
    assert.throws(() => evaluate(output(event('花了30元买了一张车票', [buy], { reason: '改名补录' })),
        sourceOf(env.ctx.host.timeline()), fields, next), { code: 'REPLAY' });
    assert.equal(env.read(I).accounts[0].balance, 7000);
});

test('联动 · 跨句、重复、编造、意图和价格数量不符都不能把同一笔购入拆开执行', async () => {
    const { env, parse } = await purchaseContext('我到了车站。' + amount);
    assert.throws(() => parse(event('我到了车站。' + amount), event()));
    const english = await purchaseContext('到车站. 11点花30元买了一张车票。');
    assert.throws(() => english.parse(event('到车站. 11点花30元买了一张车票。'), event('11点花30元买了一张车票。')));
    assert.throws(() => parse(event(), event('花了30元买了一张车票')));
    assert.throws(() => parse(event('另外的车票')));
    for (const alt of [{ amount: '90' }, { amount: '-30' }, { quantity: 9 }, { item: '车轮' }, { quantity: '1' }]) {
        assert.throws(() => parse(event(amount, [{ field: 'F1', purchase: { ...buy.purchase, ...alt } }])));
    }
    assert.throws(() => parse(event(amount, [{ field: 'F1', after: '1' }])));
    for (const intent of ['打算', '如果', '计划', '并未', '没有']) {
        const context = await purchaseContext(intent + amount);
        assert.throws(() => context.parse(event()));
    }
    assert.equal(env.read(I).items.length, 0);
});

test('联动 · 正文明确记录两笔同额交易，需要逐句定位，可以一起核对并正确入账', async () => {
    const { env, tx, parse } = await purchaseContext(amount + amount);
    assert.throws(() => parse(event()), /第几次/u);
    const events = parse(event(amount, [buy], { occurrence: 2 }), event(amount, [buy], { occurrence: 1 }));
    const { commands, balances } = selectedActions(events);
    assert.deepEqual(balances, ['40.00']);
    events[0].selected = false;
    assert.deepEqual(selectedActions(events).balances, ['70.00']);
    await tx.commit(commands);
    assert.equal(env.read(I).accounts[0].balance, 4000);
    assert.equal(env.read(I).items[0].quantity, 2);
});

test('联动 · 报价单位、购买数量和核对引文必须匹配，否定付款和时间不能当支出', async () => {
    for (const text of ['我花了30分钟买了一张车票。', '我花30美元买了一张车票。', '我花30金币买了一张车票。',
        '我未花30元买车票。', '我没付30元买车票。', '不要花30元买车票。', '我花30元买了2车票。']) {
        const item = await purchaseContext(text);
        assert.throws(() => item.parse(event(text)), text);
        assert.equal(item.env.read(I).accounts[0].balance, 10000);
    }
    const context = await purchaseContext(amount);
    assert.throws(() => context.parse(event('买了一张车票')), /总价/u);
    assert.equal(context.parse(event('花了30元买了一张车票')).length, 1);
    const short = await purchaseContext('我花30买车票。');
    assert.equal(short.parse(event('我花30买车票。')).length, 1);
});

test('联动 · 人物与世界分区独立署名并与账本共用一次提交，任何一项失败都不记账', async () => {
    const panel = (id, kind, text) => ({ id, title: id, kind, text, origin: null, baseline: null,
        sheet: createSheet(text, () => crypto.randomUUID()) });
    const a = panel('林岚', 'character', '林岚=[\n偏好:[\n喜欢：海风\n]\n外貌:[\n衣服：风衣\n]\n]');
    const b = panel('东港', 'world', '东港=[\n航线:[\n状态：通行\n]\n]');
    const line = '记录员将林岚的喜好改为雪山，东港航线改为停航。';
    const env = environment(amount + line, [a, b]);
    await env.open();
    const tx = await env.tx(), list = fieldsOf(tx);
    const fields = [list.find(f => f.paid), ...list.filter(f => f.owner === C)];
    const source = sourceOf(env.ctx.host.timeline());
    const prompt = requestFor(source, fields, { references: [{ ref: 'private-source-id', title: '骰点', text: '3' }] });
    assert.equal(fields.length, 3);
    assert.match(prompt, /记录员/u);
    assert.match(prompt, /骰点/u);
    assert.doesNotMatch(prompt, /风衣|private-source-id/u);
    const proposal = by => evaluate(output(event(), event(line, [
        { field: 'F2', after: '雪山', by: '记录员' }, { field: 'F3', after: '停航', by },
    ])), source, fields, tx);
    assert.throws(() => proposal('林岚'), /授权|权限/u);
    assert.equal(env.read(I).accounts[0].balance, 10000);
    const { commands } = selectedActions(proposal('记录员'));
    await assert.rejects(tx.commit(commands, '共同调整', { verify: async () => { throw Error('来源已变'); } }), /来源已变/u);
    assert.deepEqual(env.read(C).items, [a, b]);
    assert.equal(env.read(I).accounts[0].balance, 10000);
    const before = env.record.revision;
    assert.equal(await tx.commit(commands), true);
    assert.equal(env.record.revision, before + 1);
    assert.match(env.read(C).items[0].text, /喜欢：雪山/u);
    assert.match(env.read(C).items[1].text, /状态：停航/u);
    assert.equal(env.read(I).accounts[0].balance, 7000);
    assert.deepEqual(env.history().versions.at(-1).quotes, [amount, line]);
    env.swipe(1);
    assert.deepEqual(env.read(C).items, [a, b]);
    assert.deepEqual(env.read(I), wallet);
    env.swipe(0);
    await env.open();
    assert.match(env.read(C).items[0].text, /喜欢：雪山/u);
    assert.match(env.read(C).items[1].text, /状态：停航/u);
    assert.equal(env.read(I).accounts[0].balance, 7000);
});

test('联动 · 非法结构、未知字段和只读字段不执行，提交等待中换候选则丢弃', async () => {
    const { env, tx, source, fields, parse } = await purchaseContext();
    for (const invalid of ['{}', 'null', '[]', '{"events":', '{"events":[],"script":"x"}']) {
        assert.throws(() => evaluate(invalid, source, fields, tx));
    }
    assert.throws(() => evaluate(output(event()), source, [{ ...fields[0], mode: 'read' }], tx));
    assert.throws(() => parse(event(amount, [{ ...buy, field: 'F7' }])));
    const commands = selectedActions(parse(event())).commands;
    const waiting = tx.commit(commands);
    env.swipe(1);
    await assert.rejects(waiting, { code: 'EXPIRED' });
    assert.deepEqual(env.read(I), wallet);
});

async function grant(env, mode = 'auto', includeUser = false) {
    await env.open();
    const tx = await env.tx();
    const count = fieldsOf(tx).find(f => f.id === 'v');
    const fields = [{ ...count, mode }];
    assert.equal(await env.ctx.analysis.enable({ fields, includeUser }, tx, env.life.signal), true);
    return fields;
}
const setCount = '行程 · 人数=3';
const countResult = output(event(setCount, [{ field: 'F1', after: '3' }], { reason: '第三人已到' }));
const people = env => env.read(S).groups[0].fields[0].value;

const floorAt = index => ({ index, assertActive() {} });

test('楼层变更 · 引文只从当前候选重取，收支与入库一起撤销，取消及旧页二次点击均不补写', async () => {
    const { env, tx, parse } = await purchaseContext();
    await tx.commit(selectedActions(parse(event())).commands, '支付和取票');
    const summary = await env.session.turnSummaries(), detail = summary.detail(floorAt(1));
    assert.match(summary.labels.get(1), /重生成沿用楼前/);
    assert.match(summary.reminder(), /背包与账本/);
    assert.equal(detail.latest, true);
    assert.equal(detail.canUndo, true);
    assert.deepEqual(detail.versions[0].quotes, [amount]);
    assert.equal(detail.versions[0].title, '支付和取票');
    assert.match(detail.versions[0].compare().detail, /车票/);
    assert.doesNotMatch(detail.versions[0].compare().detail, /行程|机密附件/);
    env.permit = false;
    const snapshot = env.raw;
    assert.equal(await detail.apply('undo'), false);
    assert.equal(env.raw, snapshot);
    env.permit = true;
    env.lost = true;
    assert.equal(await detail.apply('undo'), true);
    assert.deepEqual(env.read(I), wallet);
    await assert.rejects(detail.apply('undo'), { code: 'EXPIRED' });
    const undone = await env.session.turnSummaries();
    assert.equal(undone.reminder(), '');
    assert.equal(undone.detail(floorAt(1)).rewind, false);
    env.swipe(1);
    assert.throws(undone.reminder.bind(undone, null), { code: 'EXPIRED' });
    await env.open();
    const sibling = await env.session.turnSummaries();
    assert.equal(sibling.labels.get(1), undefined);
    assert.throws(() => sibling.detail(floorAt(1)), { code: 'EXPIRED' });
});

test('楼层变更 · 旧楼禁止直接撤销，编辑了前文、换候选、卸载或撤权时原变更失效', async () => {
    const { env, tx, parse } = await purchaseContext();
    await tx.commit(selectedActions(parse(event())).commands);
    const summary = await env.session.turnSummaries();
    const original = summary.detail(floorAt(1));
    const prior = summary.detail(floorAt(0));
    assert.equal(prior.latest, false);
    await assert.rejects(prior.apply('undo'), { code: 'READ_ONLY' });
    await assert.rejects(prior.apply('rewind'), { code: 'READ_ONLY' });
    env.chat[0].mes += '将原文改变';
    assert.throws(() => original.versions[0].compare(), { code: 'EXPIRED' });
    await assert.rejects(original.apply('rewind'), { code: 'EXPIRED' });
    const changed = await (await env.open()).turnSummaries();
    assert.equal(changed.labels.size, 0);
    env.chat[0].mes = '别带入机密附件';
    await env.open();
    const restored = await env.session.turnSummaries();
    await env.session.manage(I, 'disable');
    assert.throws(() => restored.detail(floorAt(1)), { code: 'EXPIRED' });
    assert.equal((await env.session.turnSummaries()).labels.has(1), false);
    assert.equal(env.read(I).accounts[0].balance, 7000);
});

test('楼层变更 · 明确允许审核时只给出待审项，撤权即失效，切回不重发', async () => {
    const env = environment(setCount);
    env.response = countResult;
    await grant(env, 'review');
    const session = await env.open(true);
    await session.afterReply();
    const summary = await session.turnSummaries();
    assert.match(summary.labels.get(1), /待核对/);
    const { review } = summary.detail(floorAt(1));
    assert.equal(review.id, L);
    assert.equal(review.events[0].quote, setCount);
    assert.equal(people(env), '2');
    assert.equal(env.sent.length, 1);
    await session.revoke(L, 'analysis');
    assert.throws(() => summary.detail(floorAt(1)), { code: 'EXPIRED' });
    assert.equal((await session.turnSummaries()).labels.has(1), false);
    await (await env.open()).afterReply();
    assert.equal(env.sent.length, 1);
});

test('楼层变更 · 自动分析被截断时完整单项只进入待核对，不能自动应用，即使已授权明文赋值',async()=>{
    const env=environment(setCount);
    env.response=countResult.slice(0,-2)+',{"quote":"';
    await grant(env);
    const session=await env.open(true);
    await session.afterReply();
    assert.equal(people(env),'2');
    const summary=await session.turnSummaries();
    assert.match(summary.labels.get(1),/待核对/);
    assert.equal(summary.detail(floorAt(1)).review.events[0].quote,setCount);
    await session.revoke(L,'analysis');
    assert.throws(()=>summary.detail(floorAt(1)),{code:'EXPIRED'});
    assert.equal(people(env),'2');
});

test('楼层变更 · 已授权的单字段自动保存留下楼层入口，确认期间换候选拒绝整轮撤回', async () => {
    const env = environment(setCount);
    env.response = countResult;
    await grant(env);
    const session = await env.open(true);
    await session.afterReply();
    assert.equal(people(env), '3');
    const detail = (await session.turnSummaries()).detail(floorAt(1));
    assert.match(detail.versions[0].title, /授权/);
    let resolve;
    env.permit = new Promise(done => { resolve = done; });
    const pending = detail.apply('rewind');
    await tick();
    assert.match(env.requests.at(-1).title, /撤销本楼全部变化/);
    env.swipe(1);
    resolve(true);
    await assert.rejects(pending, { code: 'EXPIRED' });
    assert.equal(people(env), '2');
    env.swipe(0);
    assert.equal(people(env), '3');
});

test('联动 · 完成事件与后台加载间静默切候选、换对象、改用户输入均不能分析其他内容', async () => {
    for (const change of [
        env => env.swipe(1),
        env => { env.chat[1] = { ...env.chat[1] }; },
        env => { env.chat[0].mes = '在后台出现的另一段输入'; },
        env => { env.chat[1].swipe_info = [{ gen_started: 'different' }, {}]; },
    ]) {
        const env = environment(setCount);
        await grant(env, 'auto', true);
        const session = await env.open(true);
        change(env);
        await assert.rejects(session.afterReply(), { code: 'EXPIRED' });
        assert.equal(env.sent.length, 0);
    }
});

test('联动 · 主库仍在写撤销操作时，分析与正文提示都已停止', async () => {
    const env = environment(setCount);
    await grant(env);
    env.record.apps[S].prompt = true;
    const session = await env.open(true);
    const before = await session.materials();
    let release;
    env.hold = new Promise(resolve => { release = resolve; });
    const pending = session.afterReply().catch(e => e.code);
    const revoke = session.revoke(L, 'analysis');
    const disable = session.revoke(S, 'prompt');
    await assert.rejects(before.assertActive(), { code: 'EXPIRED' });
    assert.deepEqual(await session.materials(), { reminders: [], replacements: [] });
    for (let n = 0; n < 5; n++) await tick();
    assert.equal(env.sent.length, 0);
    release();
    await Promise.all([pending, revoke, disable]);
    assert.equal(env.ctx.analysis.current(), null);
    assert.equal(env.sent.length, 0);
    assert.equal(session.hasPrompts(), false);
});

test('联动 · 默认关闭，重新打开或切到已有候选不调用，授权后的新完整回复仅一次并限单项明文赋值', async () => {
    const env = environment(setCount);
    env.response = countResult;
    await (await env.open(true)).afterReply();
    assert.equal(env.sent.length, 0);
    await grant(env);
    await (await env.open()).afterReply();
    assert.equal(env.sent.length, 0);
    const session = await env.open(true);
    await Promise.all([session.afterReply(), session.afterReply()]);
    assert.equal(env.sent.length, 1);
    assert.doesNotMatch(env.sent[0].prompt, /别带入机密附件|钱包|旅店/u);
    assert.equal(people(env), '3');
    assert.doesNotMatch(JSON.stringify(env.record.apps[L].analysis), /别带入机密附件|钱包|旅店/u);
    assert.equal(env.requests.length, 2);
    env.swipe(1);
    assert.equal(people(env), '2');
    env.swipe(0);
    await (await env.open()).afterReply();
    assert.equal(people(env), '3');
    assert.equal(env.sent.length, 1);
});

test('联动 · 模型建议即使自称已确认，非明文、账户及署名变化仍须手工确认', async () => {
    const env = environment('大家看着站台，' + setCount);
    env.response = countResult;
    const fields = await grant(env);
    await (await env.open(true)).afterReply();
    assert.equal(env.sent.length, 1);
    assert.equal(people(env), '2');
    assert.match(env.reports.at(-1).text, /待核对/u);
    const tx = await env.tx();
    const events = evaluate(countResult, sourceOf(env.ctx.host.timeline()), fields, tx);
    assert.equal(literalStatus(sourceOf(env.ctx.host.timeline()), fields, events), false);
    const paid = fieldsOf(tx).find(f => f.paid);
    await assert.rejects(env.ctx.analysis.enable({ fields: [{ ...paid, mode: 'auto' }], includeUser: false }, tx),
        { code: 'DENIED' });
    await env.ctx.analysis.disable();
    assert.equal(env.ctx.analysis.current(), null);
    await (await env.open(true)).afterReply();
    assert.equal(env.sent.length, 1);
});

test('联动 · 模型切换、应用停用再启用、回到原聊天都不复用旧授权或迟到建议', async () => {
    const env = environment(setCount);
    await grant(env);
    env.data.mainApi = 'changed';
    await assert.rejects((await env.open(true)).afterReply(), { code: 'EXPIRED' });
    assert.equal(env.sent.length, 0);
    env.data.mainApi = 'mock';
    let done;
    env.data.generateRaw = () => new Promise(resolve => { done = resolve; });
    const pending = (await env.open(true)).afterReply();
    for (let n = 0; n < 20 && !done; n++) await tick();
    assert.equal(typeof done, 'function');
    await env.ctx.analysis.disable();
    done(countResult);
    await pending;
    assert.equal(people(env), '2');
    await grant(env);
    await env.session.manage(S, 'disable');
    await env.session.manage(S, 'enable');
    assert.equal(env.ctx.analysis.current(), null);
    await (await env.open(true)).afterReply();
    assert.equal(people(env), '2');
});

test('宿主 · 完成一条已接收的新候选才触发，取消、静默、预演、切换、纯编辑均不触发', () => {
    const bus = new EventEmitter();
    const events = ['CHAT_CHANGED', 'MESSAGE_SWIPED', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED',
        'MESSAGE_RECEIVED', 'MESSAGE_EDITED', 'MESSAGE_SENT'];
    const data = { eventSource: bus, eventTypes: Object.fromEntries(events.map(k => [k, k])),
        user: { handle: 'local' }, chatId: 'test', characterId: 0, characters: [{ avatar: 'x' }],
        chatMetadata: { integrity: 'A' }, chat: [{ mes: '第一句' }] };
    const finished = [];
    const watcher = watchTavern(() => data, scope => { if (scope?.completed) finished.push(scope); }, { interval: 0 });
    watcher.start();
    function run(type, dry, stop, edit) {
        bus.emit('GENERATION_STARTED', type, {}, dry);
        const row = { mes: type + data.chat.length };
        data.chat.push(row);
        bus.emit('MESSAGE_RECEIVED', data.chat.length - 1);
        if (edit) bus.emit('MESSAGE_EDITED', data.chat.length - 1);
        bus.emit(stop ? 'GENERATION_STOPPED' : 'GENERATION_ENDED');
        bus.emit('GENERATION_ENDED');
    }
    run('normal', false, true);
    run('normal', true);
    run('quiet', false);
    run('normal', false, false, true);
    bus.emit('MESSAGE_SWIPED', 0);
    assert.equal(finished.length, 0);
    run('normal', false);
    assert.equal(finished.length, 1);
    function streaming(type, scenario) {
        const abortController = new AbortController();
        data.streamingProcessor = { isFinished: false, isStopped: false, abortController };
        bus.emit('GENERATION_STARTED', type, {}, false);
        const row = { mes: type + data.chat.length };
        data.chat.push(row);
        data.streamingProcessor.isFinished = true;
        if (scenario === 'fail') data.streamingProcessor.isStopped = true;
        if (scenario === 'abort') abortController.abort();
        bus.emit('GENERATION_ENDED', data.chat.length);
        if (scenario === 'stop') bus.emit('GENERATION_STOPPED');
        if (scenario === 'late') bus.emit('CHAT_CHANGED', data.chatId);
        if (scenario === 'edit') bus.emit('MESSAGE_EDITED', data.chat.length - 1);
        if (scenario === 'replace') data.chat[data.chat.length - 1] = { ...row };
        bus.emit('MESSAGE_RECEIVED', data.chat.length - 1, type);
        data.streamingProcessor = null;
    }
    for (const caseName of ['fail', 'abort', 'stop', 'late', 'edit', 'replace']) streaming('normal', caseName);
    assert.equal(finished.length, 1);
    for (const type of ['normal', 'swipe', 'regenerate']) streaming(type);
    assert.equal(finished.length, 4);
    watcher.dispose();
});
