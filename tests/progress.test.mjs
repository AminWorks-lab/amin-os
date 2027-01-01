import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyGraph, locate, content, encode, decode, apply, erase, restorePoint } from '../services/progress/model.js';
import { sha256HexSync } from '../services/progress/digest.js';
import { createProgress } from '../services/progress/index.js';
import { createDirectory } from '../core/directory.js';
import { catalog, contracts } from '../catalog.js';
import * as status from '../apps/status/model.js';
import * as copies from '../apps/copies/model.js';

const S = 'amin.status', C = 'amin.copies', key = '甲';
const models = new Map([[S, { ...status, schema: 1 }], [C, { ...copies, schema: 1 }]]);
const tokens = (...labels) => labels.map(sha256HexSync);
const parent = tokens('来信'), A = tokens('来信', '买票'), B = tokens('来信', '停运');
const statusOf = money => ({ groups: [{ id: 'bank', title: '随手记',
    fields: [{ id: 'balance', type: 'number', name: '余额', value: String(money) }] }] });
const profiles = (who, where) => ({ items: [
    { id: 'c', kind: 'character', title: '林岚', text: who, origin: { id: 'avatar', source: '原卡' },
        baseline: { title: '林岚', text: '初识' } },
    { id: 'w', kind: 'world', title: '车站', text: where, origin: { id: 'station', source: '原书' },
        baseline: { title: '车站', text: '未发车' } },
] });
const read = (g, path, owner) => content(g, locate(g, path).head, owner, models.get(owner));
const write = (g, path, id, value) => apply(g, path, id, models, { type: 'edit', value, head: locate(g, path).head });
const action = (g, path, type, options) => apply(g, path, S, models, { type, head: locate(g, path).head, ...options });
const reload = g => {
    const { meta, raw } = encode(g, key, models);
    return decode(key, meta, raw, models);
};

function fixture() {
    let g = write(emptyGraph(key), parent, S, statusOf(100));
    g = write(g, parent, C, profiles('初识', '未发车'));
    g = action(g, parent, 'pin', { title: '出发前' });
    g = write(g, A, S, statusOf(70));
    g = write(g, A, C, profiles('同行', '已发车'));
    g = write(g, B, C, profiles('道别', '停运'));
    return g;
}

test('100 次重开与 A/B 往返，余额和两种副本分别继承，切换不创建任何新版本', () => {
    let g = fixture();
    const initial = JSON.stringify(g);
    for (let i = 0; i < 100; i++) {
        g = reload(g);
        const b = i % 2, path = b ? B : A;
        assert.deepEqual(read(g, path, S), statusOf(b ? 100 : 70));
        assert.deepEqual(read(g, path, C), b ? profiles('道别', '停运') : profiles('同行', '已发车'));
        assert.deepEqual(read(g, parent, C), profiles('初识', '未发车'));
    }
    assert.equal(JSON.stringify(g), initial);
    assert.equal(g.changes.length, 5);
    assert.equal(g.values.length, 5);
    assert.ok(!initial.includes('买票'));
});

test('读档一起恢复三类内容并追加版本，可撤销读档，不触及另一候选、导入基线和旧版本', () => {
    const old = fixture(), original = JSON.stringify(old);
    const g = reload(action(old, A, 'load', { pin: old.pins[0].id }));
    assert.equal(JSON.stringify(old), original);
    assert.deepEqual(read(g, A, S), statusOf(100));
    assert.deepEqual(read(g, A, C), profiles('初识', '未发车'));
    assert.deepEqual(read(g, B, C), profiles('道别', '停运'));
    assert.equal(g.values.length, old.values.length);
    assert.equal(g.changes.length, old.changes.length + 1);
    const undone = reload(action(g, A, 'undo'));
    assert.deepEqual(read(undone, A, S), statusOf(70));
    assert.deepEqual(read(undone, A, C), profiles('同行', '已发车'));
    assert.deepEqual(read(undone, B, S), statusOf(100));
    const value = read(undone, A, C);
    value.items[0].baseline.text = '误写';
    assert.equal(read(undone, A, C).items[0].baseline.text, '初识');
});

test('新候选和正文编辑从共同起点开始，删末楼退回父版本，重排或改变父版本均不重用旧后续', () => {
    let g = fixture();
    const deeper = tokens('来信','买票','车厢');
    g = write(g, deeper, S, statusOf(55));
    assert.deepEqual(read(g, deeper, S), statusOf(55));
    assert.deepEqual(read(g, A, S), statusOf(70));
    assert.deepEqual(read(g, tokens('来信','改为打车'), S), statusOf(100));
    assert.deepEqual(read(g, tokens('来信','停运','车厢'), S), statusOf(100));
    assert.deepEqual(read(g, tokens('车厢','来信','买票'), S), status.empty());
    const oldVersion = locate(g, A).head;
    g = write(g, parent, S, statusOf(98));
    assert.deepEqual(read(g, A, S), statusOf(98));
    assert.deepEqual(read(g, deeper, S), statusOf(98));
    assert.equal(locate(g, A).own, false);
    assert.throws(() => action(g, A, 'undo'), { code: 'PROGRESS_UNDO' });
    g = reload(action(g, A, 'recover', { version: oldVersion }));
    assert.deepEqual(read(g, A, S), statusOf(70));
    assert.deepEqual(read(g, A, C), profiles('同行','已发车'));
    assert.deepEqual(read(g, deeper, S), statusOf(70));
    assert.deepEqual(read(g, B, S), statusOf(98));
});

test('空起点能命名并完整还原，删除名称不删活跃进度，不存在的名称不能误作空值', () => {
    let g = action(emptyGraph(key), [], 'pin', { title: '空白' });
    const pin = g.pins[0].id;
    assert.throws(() => action(g, [], 'pin', { title: ' 空白 ' }), { code: 'PROGRESS_TITLE' });
    g = write(g, A, S, statusOf(100));
    g = write(g, A, C, profiles('初识','未发车'));
    g = reload(action(g, A, 'load', { pin }));
    assert.deepEqual(read(g, A, S), status.empty());
    assert.deepEqual(read(g, A, C), copies.empty());
    g = reload(action(g, A, 'unpin', { pin }));
    assert.throws(() => action(g, A, 'load', { pin }), { code: 'PROGRESS_PIN' });
    assert.deepEqual(read(action(g, A, 'undo'), A, S), statusOf(100));
});

test('跨聊天、缺失进度、同版本不同内容、无效引用、缺少校验器或原值损坏都不能直接恢复', () => {
    const g = fixture(), { meta, raw } = encode(g, key, models);
    for (const [k, m, data] of [['乙',meta,raw], [key,undefined,raw], [key,meta,undefined],
        [key,meta,raw.replace('已发车', '内容已变')],[key,{ ...meta, revision: 99 },raw],[key,meta,'null']]) {
        assert.throws(() => decode(k, m, data, models), { code: 'PROGRESS_CORRUPT' });
    }
    assert.throws(() => decode(key, meta, raw, new Map([[S, models.get(S)]])), { code: 'PROGRESS_SCHEMA' });
    for (const damage of [
        v => { v.nodes[1].parent = 1; },
        v => { v.nodes[1].head = 2; },
        v => { v.changes[1].refs[S] = 999; },
        v => { v.changes[2].before = -1; },
        v => { v.values[1].value.items[0].baseline = null; },
        v => { v.values[0].value.groups[0].fields[0].value = '无数字'; },
        v => { v.pins[0].version = 4; },
        v => { v.changes[2].refs[C] = 3; },
    ]) {
        const damaged = structuredClone(g);
        damage(damaged);
        assert.throws(() => encode(damaged, key, models));
    }
    assert.throws(() => apply(g, A, S, models, { type: 'undo', head: 0 }), { code: 'CONFLICT' });
    assert.equal(encode(g, key, models).raw, raw);
});

test('清除一种进度会擦除全部历史与原文基线，保留另一应用。重装和读档不能复活已清除资料', () => {
    let g = fixture();
    g = action(g, A, 'load', { pin: g.pins[0].id });
    g = reload(erase(g, C));
    assert.ok(!JSON.stringify(g).includes('林岚'));
    assert.deepEqual(read(g, A, S), statusOf(100));
    assert.deepEqual(read(g, B, C), copies.empty());
    g = reload(write(g, A, C, profiles('重建', '重建')));
    g = reload(action(g, A, 'load', { pin: g.pins[0].id }));
    assert.deepEqual(read(g, A, C), copies.empty());
    assert.equal(erase(erase(g, C), S), null);
});

test('连续长聊天共用上游节点和相同片段，正文没有被复制入索引', () => {
    const path = Array.from({length: 2000}, (_, n) => sha256HexSync('第' + n + '条完整消息'));
    let g = write(emptyGraph(key), path, S, statusOf(99));
    for (let i = 0; i < 16; i++) g = write(g, path.concat(sha256HexSync('分支' + i)), S, statusOf(70));
    g = reload(g);
    assert.equal(g.nodes.length, 2017);
    assert.equal(g.values.length, 2);
    assert.ok(!JSON.stringify(g).includes('完整消息'));
    assert.ok(encode(g, key, models).meta.bytes < 300000);
});

function sandbox() {
    const ctrl = new AbortController();
    const message = { mes: '正文', name: '甲' }, ctx = { chat: [message] };
    const h = {
        confirm: async () => true,
        raw: undefined, meta: undefined, active: true, drafts: new Map(), ctx,
        scope: { key, context: () => ctx, assertActive() {
            if (!h.active) throw Object.assign(new Error(), { code: 'EXPIRED' });
        } },
    };
    const service = createProgress({
        scope: h.scope, directory: createDirectory(catalog, contracts), signal: ctrl.signal, drafts: h.drafts,
        storage: { async rawProgress() { return h.raw; } },
        current: () => h.meta, confirm: prompt => h.confirm(prompt),
        async commit(change, verify, after) {
            verify();
            await h.gate?.();
            verify();
            assert.equal(change.previous, h.raw);
            h.raw = change.raw;
            h.meta = change.meta;
            after();
        },
    });
    h.open = (owner = S, options = {}) => {
        if (!h.drafts.has(owner)) h.drafts.set(owner, { memory: {} });
        return service.open(owner, { assertActive: h.scope.assertActive, scratch: h.drafts.get(owner).memory, signal: ctrl.signal }, options);
    };
    h.clear = owner => service.clear(owner, h.scope.assertActive);
    return h;
}

test('确认读档期间出现同一聊天的新编辑，整批拒绝，不只恢复其中一项', async () => {
    const h = sandbox(), s = await h.open();
    await s.run({ type: 'edit', value: statusOf(100), head: -1 });
    await s.run({ type: 'pin', title: '出发前', head: 0 });
    const pin = s.read().pins[0].id;
    const c = await h.open(C);
    await c.run({ type: 'edit', value: profiles('同行','已发车'), head: 0 });
    await assert.rejects(s.run({ type: 'load', pin, head: 0 }), { code: 'CONFLICT' });
    const next = await h.open();
    const dialog = Promise.withResolvers();
    h.confirm = () => dialog.promise;
    const pending = next.run({ type: 'load', pin, head: 1 });
    await c.run({ type: 'edit', value: profiles('道别','停运'), head: 1 });
    dialog.resolve(true);
    await assert.rejects(pending, { code: 'CONFLICT' });
    assert.equal((await h.open(C)).read().saved.items[0].text, '道别');
});

test('保存等待时换正文、换聊天和关视图，旧操作全部失效，不承诺保存成功', async () => {
    for (const action of ['edit','leave','close']) {
        const h = sandbox(), view = new AbortController(), s = await h.open(S, { viewSignal: view.signal });
        const gate = Promise.withResolvers();
        h.gate = () => gate.promise;
        const saving = s.run({ type: 'edit', value: statusOf(100), head: -1 });
        if (action === 'edit') h.ctx.chat[0].mes = '新正文';
        if (action === 'leave') h.active = false;
        if (action === 'close') view.abort();
        gate.resolve();
        await assert.rejects(saving, { code: 'EXPIRED' });
        assert.equal(h.raw, undefined);
    }
});

test('楼内进度 · 跳过尾部系统消息，最新候选分别可写，保存中追加新楼后只读，撤回后重开可写', async () => {
    const h=sandbox();
    const row={mes:'A',name:'旅人',swipes:['A','B'],swipe_id:0};
    h.ctx.chat.push(row,{mes:'提示',is_system:true});
    const floor={index:1,assertActive(){}};
    const open=()=>h.open(S,{floor});
    const edit=(view,n)=>view.run({type:'edit',value:statusOf(n),head:view.read().head});
    const amount=view=>view.read().saved.groups[0].fields[0].value;
    const first=await open();
    assert.equal(first.read().readOnly,false);
    await edit(first,70);
    assert.equal(amount(await h.open()),'70');
    row.mes='B';row.swipe_id=1;
    assert.throws(first.read,{code:'EXPIRED'});
    await edit(await open(),100);
    row.mes='A';row.swipe_id=0;
    const current=await open();
    assert.equal(amount(current),'70');
    const previous=h.raw;
    h.gate=()=>{h.ctx.chat.push({mes:'新楼'});};
    await assert.rejects(edit(current,55),{code:'EXPIRED'});
    h.gate=null;
    assert.equal(h.raw,previous);
    const historical=await open();
    assert.equal(historical.read().readOnly,true);
    await assert.rejects(edit(historical,77),{code:'READ_ONLY'});
    assert.equal(h.raw,previous);
    h.ctx.chat.pop();
    const promoted=await open();
    assert.equal(promoted.read().readOnly,false);
    await edit(promoted,71);
    assert.equal(amount(await h.open()),'71');
    row.mes='B';row.swipe_id=1;
    assert.equal(amount(await open()),'100');
});

test('旧楼只读，跨应用有未存编辑时禁止覆盖，未保存的草稿按候选分别保留', async () => {
    const h = sandbox();
    h.ctx.chat.push({ mes: 'A', name: '乙', swipes: ['A','B'], swipe_id: 0 });
    const history = await h.open(S, { floor: { index: 0, assertActive() {} } });
    assert.equal(history.read().readOnly, true);
    await assert.rejects(history.run({ type: 'edit', value: statusOf(11), head: -1 }), { code: 'READ_ONLY' });
    const a = await h.open(), sibling = await h.open(C);
    sibling.keep({ ref: null, value: profiles('甲草稿', '天气') });
    await assert.rejects(a.run({ type: 'pin', title: '未保存', head: -1 }), { code: 'DIRTY' });
    h.ctx.chat[1].mes = 'B';
    h.ctx.chat[1].swipe_id = 1;
    const b = await h.open(C);
    assert.equal(b.read().draft, null);
    b.keep({ ref: null, value: profiles('乙草稿', '天气') });
    h.ctx.chat[1].mes = 'A';
    h.ctx.chat[1].swipe_id = 0;
    assert.equal((await h.open(C)).read().draft.items[0].text, '甲草稿');
});

test('父楼重读完全相同的资料不创建新版本，不会使下游余额从 70 退回 100', () => {
    const g = fixture(), before = JSON.stringify(g);
    assert.throws(() => action(g, parent, 'load', { pin: g.pins[0].id }), { code: 'UNCHANGED' });
    assert.throws(() => action(g, parent, 'recover', { version: 1 }), { code: 'UNCHANGED' });
    assert.equal(JSON.stringify(g), before);
    assert.deepEqual(read(g, A, S), statusOf(70));
    assert.deepEqual(read(g, B, C), profiles('道别', '停运'));
});

test('5000 楼、25 份不同长资料的单处修改只增加少量索引，导入基线和其他条目无损', () => {
    const path = tokens(...Array.from({ length: 5000 }, (_, i) => '楼层' + i));
    const items = Array.from({ length: 25 }, (_, i) => {
        const title = '书' + i, text = String(i) + '，' + '资料'.repeat(10000);
        return { id: 'item' + i, kind: 'world', title, text, origin: { id: 'source' + i, source: title },
            baseline: { title, text } };
    });
    const g = write(emptyGraph(key), path, C, { items });
    const original = items[0].text;
    items[0].text = '小修改';
    const modified = write(g, path, C, { items });
    const old = encode(g, key, models), next = encode(modified, key, models);
    assert.ok(old.meta.bytes < 2200000);
    assert.ok(next.meta.bytes - old.meta.bytes < 6000);
    assert.equal(modified.texts.length, 25);
    const restored = decode(key, next.meta, next.raw, models);
    assert.deepEqual(read(restored, path, C).items, items);
    assert.equal(read(restored, path, C).items[0].baseline.text, original);
    assert.equal(read(g, path, C).items[0].text, original);
});

test('长文本复用仅限同一应用，彻底清除时另一个应用仍能打开同样的文本', () => {
    const common = '同一段资料'.repeat(120), privateText = '只在副本'.repeat(150);
    const statusData = { groups: [{ title: '文字', id: 'g', fields: [
        { id: 'a', type: 'text', name: '公告', value: common },
        { id: 'b', type: 'list', name: '条目', value: ['一',common] },
    ] }] };
    let g = write(emptyGraph(key), A, S, statusData);
    g = reload(write(g, A, C, profiles(common, privateText)));
    assert.equal(g.texts.length, 3);
    const other = structuredClone(g);
    other.values[0].value.groups[0].fields[0].value = 1;
    assert.throws(() => encode(other, key, models), { code: 'PROGRESS_CORRUPT' });
    const remaining = reload(erase(g, C));
    assert.ok(!JSON.stringify(remaining).includes(privateText));
    assert.equal(remaining.texts.filter(Boolean).length, 1);
    assert.deepEqual(read(remaining, A, S), statusData);
    assert.deepEqual(read(remaining, A, C), copies.empty());
});

test('从另一份备份恢复时重新定位长文本，不复用外部文件的数字下标', () => {
    const source = profiles('甲'.repeat(600),'乙'.repeat(450));
    const dest = profiles('丙'.repeat(440),'丁'.repeat(260));
    const g = write(emptyGraph(key), A, C, source), old = write(emptyGraph(key), A, C, dest);
    const combined = reload(restorePoint(old, A, g, 0, encode(g, key, models).meta.digest, models));
    assert.deepEqual(read(combined, A, C), source);
    assert.deepEqual(read(reload(action(combined, A, 'undo')), A, C), dest);
});

test('严守 12 MiB 进度上限，超额保留原始版本', () => {
    const original = fixture();
    const large = write(original, A, C, profiles('大'.repeat(4500000), '普通'));
    assert.throws(() => encode(large, key, models), { code: 'PROGRESS_LIMIT' });
    assert.deepEqual(read(reload(original), A, C), profiles('同行', '已发车'));
});
