import assert from 'node:assert/strict';
import test from 'node:test';
import * as model from '../apps/map/model.js';
import { selectLocation } from '../services/progress/locations.js';

function setup() {
    const a = model.sheet('a', '北城'), b = model.sheet('b', '南城'), c = model.sheet('c', '隐藏地图');
    a.nodes.push({ ...model.point('a1', '酒馆', 0, 0), description: '不分享说明' },
        { ...model.point('gate', '隐藏入口', 1, 1), found: false });
    b.nodes.push(model.point('b1', '酒馆', 0, 0));
    c.parent = 'a';
    c.gate = 'gate';
    c.nodes.push(model.point('c1', '隐藏地点', 1, 1));
    const value = { ...model.empty(), maps: [a, b, c], current: 'b1' };
    model.validate(value);
    const life = new AbortController();
    const ctx = { chat: [{ mes: '出发' }] };
    const frame = {
        entries: new Map([['map', { model, value }]]),
        check() {}, verify() { h.verifications++; }, submit() { assert.fail(); },
    };
    const h = {
        ctx, value, frame, life, requests: [], verifications: 0,
        answer: () => [1],
        pick: () => selectLocation({
            receiver: '场景', source: 'map', signal: life.signal,
            scope: { label: '本聊天', context: () => ctx, assertActive() {} },
            inspect: ticket => { h.ticket = ticket; return frame; },
            confirm: req => { h.requests.push(req); return h.answer(req); },
            dirty: ticket => ticket.key === h.dirtyKey,
        }),
    };
    return h;
}

test('选地点 · 只列可见已发现地点，路径区分同名，当前位置置顶，返回所选引用且不写地图', async () => {
    const h = setup(), before = structuredClone(h.value);
    const result = await h.pick();
    const [req] = h.requests;
    assert.equal(req.single, true);
    assert.match(req.description, /场景/);
    assert.match(req.description, /第 1 楼/);
    assert.deepEqual(req.choices, [
        { title: '酒馆', text: '当前位置 · 南城 / 酒馆' },
        { title: '酒馆', text: '北城 / 酒馆' },
    ]);
    assert.deepEqual(Object.keys(result).sort(), ['id', 'mapId', 'name', 'verify']);
    assert.equal(result.mapId, 'a');
    assert.equal(result.id, 'a1');
    assert.equal(result.name, '酒馆');
    assert.equal(result.verify(), true);
    assert.equal(h.verifications, 2);
    assert.deepEqual(h.value, before);
});

test('选地点 · 完全相同的路径也分行，不能按同名猜测另一张图', async () => {
    const h = setup();
    h.value.current = '';
    h.value.maps[1].name = '北城';
    assert.equal((await h.pick()).id, 'b1');
    const [a, b] = h.requests[0].choices;
    assert.notDeepEqual(a, b);
    assert.match(b.text, /同名/);
});

test('选地点 · 取消不返回资料，拒绝多选、空选和无效下标', async () => {
    const h = setup();
    h.answer = () => false;
    assert.equal(await h.pick(), null);
    for (const input of [true, [], [0, 1], [-1], [2], ['0'], Array(1)]) {
        h.answer = () => input;
        await assert.rejects(h.pick(), { code: 'DECLINED' });
    }
});

test('选地点 · 没有可见节点、地图损坏、候选切换均不展示其他资料', async () => {
    const h = setup();
    h.value.maps = [];
    h.value.current = '';
    await assert.rejects(h.pick(), { code: 'EMPTY' });
    h.frame.verify = () => { throw Error('隐藏说明'); };
    await assert.rejects(h.pick(), error => error.code === 'UNAVAILABLE' && !error.message.includes('隐藏说明'));
    const task = h.pick();
    h.ctx.chat[0].mes = '新候选';
    await assert.rejects(task, { code: 'EXPIRED' });
    assert.equal(h.requests.length, 0);
});

test('选地点 · 弹窗时或返回后节点删除、改名、隐藏、切聊天或候选、撤销权限均失效', async () => {
    for (const change of [
        h => h.value.maps[0].nodes.shift(),
        h => { h.value.maps[0].nodes[0].name = '客栈'; },
        h => { h.value.maps[0].nodes[0].found = false; },
        h => { h.ctx.chat = structuredClone(h.ctx.chat); },
        h => { h.ctx.chat[0].mes = '别的候选'; },
        h => h.life.abort(),
        h => { h.frame.check = () => { throw Object.assign(Error(), { code: 'EXPIRED' }); }; },
    ]) {
        const h = setup();
        h.answer = () => { change(h); return [1]; };
        await assert.rejects(h.pick(), { code: 'EXPIRED' });
        const after = setup();
        const result = await after.pick();
        change(after);
        assert.throws(result.verify, { code: 'EXPIRED' });
    }
});

test('选地点 · 仅本候选未保存的地图草稿阻止引用，核验期间也不能忽略新草稿', async () => {
    const h = setup();
    h.dirtyKey = '其他候选';
    const result = await h.pick();
    h.dirtyKey = h.ticket.key;
    assert.throws(result.verify, { code: 'DIRTY' });
    await assert.rejects(h.pick(), { code: 'DIRTY' });
    assert.equal(h.requests.length, 1);
    h.dirtyKey = null;
    h.answer = () => { h.dirtyKey = h.ticket.key; return [1]; };
    await assert.rejects(h.pick(), { code: 'DIRTY' });
});

test('选地点 · 相同正文切换到另一条候选仍须重新授权，无法区分的候选不读旧地图', async () => {
    const h = setup();
    Object.assign(h.ctx.chat[0], { swipes: ['出发', '出发'], swipe_id: 0,
        swipe_info: [{ send_date: 1 }, { send_date: 2 }] });
    h.answer = () => { h.ctx.chat[0].swipe_id = 1; return [0]; };
    await assert.rejects(h.pick(), { code: 'EXPIRED' });
    h.ctx.chat[0].swipe_info[1].send_date = 1;
    await assert.rejects(h.pick(), { code: 'AMBIGUOUS' });
    assert.equal(h.requests.length, 1);
});
