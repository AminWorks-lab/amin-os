import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { hydrate, identify, marker, noteVisibleCollisions, selection } from '../host/selection.js';
import { watchTavern } from '../host/tavern.js';

function fixture(words = ['第一条', '第二条']) {
    const controller = new AbortController();
    const row = {
        mes: words[0], name: '旅人', swipe_id: 0, swipes: words.slice(),
        send_date: 'original', extra: { other: true },
        swipe_info: words.map(() => ({ send_date: 'original', extra: { other: true } })),
    };
    let saved, writes = 0, active = true;
    const ctx = {
        chat: [{ is_user: true, mes: '出发' }, row], chatMetadata: { integrity: 'A-1' },
        user: { handle: 'tester' }, characterId: 0, characters: [{ name: '旅人', avatar: 'a.png' }],
        getCurrentChatId: () => 'Station', getRequestHeaders: () => ({ 'X-CSRF-Token': 'demo' }),
        eventSource: new EventEmitter(),
        async saveChat() {
            writes++;
            saved = structuredClone([{ chat_metadata: ctx.chatMetadata }, ...ctx.chat]);
        },
    };
    const scope = { assertActive() { if (!active) throw Object.assign(Error(), { code: 'EXPIRED' }); }, context: () => ctx };
    const h = {
        ctx, scope, row, controller, get saved() { return saved; }, get writes() { return writes; },
        select() { return selection(scope); },
        leave() { active = false; },
        switch(index) {
            row.mes = row.swipes[index];
            row.swipe_id = index;
            Object.assign(row, structuredClone(row.swipe_info[index]));
        },
        mark(options = {}) {
            return identify(scope, 1, { signal: controller.signal, confirm: async () => true,
                verify: async () => structuredClone(saved), ...options });
        },
    };
    return h;
}

test('相同正文用原时间区分，删除其他候选导致下标变化后仍然找到原进度', async () => {
    const h = fixture(['相同', '相同']);
    h.row.swipe_info[1].send_date = 'other';
    const a = h.select();
    h.switch(1);
    const b = h.select();
    assert.notEqual(a.key, b.key);
    assert.throws(a.assertActive, { code: 'EXPIRED' });
    h.row.swipes.shift();
    h.row.swipe_info.shift();
    h.switch(0);
    assert.equal(h.select().key, b.key);
    await assert.rejects(h.mark(), { code: 'NO_MARKERS' });
    assert.equal(h.writes, 0);
});

test('同文同时间被阻断，拒绝编号不改变原消息或关联任意候选', async () => {
    const h = fixture(['重复', '重复', '另一条']);
    const original = structuredClone(h.row);
    assert.throws(h.select, { code: 'AMBIGUOUS', index: 1 });
    assert.equal(await h.mark({ confirm: () => false }), false);
    assert.deepEqual(h.row, original);
    assert.equal(h.writes, 0);
    h.switch(2);
    assert.equal(h.select().label, '第 2 楼 · 候选 3/3');
    await assert.rejects(h.mark(), { code: 'NO_MARKERS' });
});

test('只给冲突组编号，读回后切换往返，完全复制了编号的新生成仍能由生成时间区分', async () => {
    const h = fixture(['甲', '其他', '甲', '甲']);
    const { row } = h;
    assert.equal(await h.mark({ verify: async () => {
        assert.throws(h.select, { code: 'UNCONFIRMED' });
        return structuredClone(h.saved);
    } }), true);
    assert.equal(h.writes, 1);
    assert.equal(row.extra.other, true);
    assert.equal(row.swipe_info[1].extra[marker], undefined);
    const keys = new Set();
    const start = h.select().key;
    for (const i of [0, 2, 3]) {
        h.switch(i);
        keys.add(h.select().key);
    }
    assert.equal(keys.size, 3);
    h.switch(0);
    assert.equal(h.select().key, start);
    row.swipes.push('甲');
    row.swipe_info.push({ ...structuredClone(row.swipe_info[0]), gen_started: 'new' });
    h.switch(4);
    assert.equal(row.extra[marker], row.swipe_info[0].extra[marker]);
    assert.ok(!keys.has(h.select().key));
});

test('保存接口无返回值时以真实聊天读回为准，个人和群聊请求分别限定当前会话', async t => {
    for (const group of [false, true]) {
        const h = fixture(['同文','同文']);
        if (group) h.ctx.groupId = 0;
        let request;
        const mock = t.mock.method(globalThis, 'fetch', async (route, options) => {
            request = { route, ...options };
            return { ok: true, json: async () => structuredClone(h.saved) };
        });
        assert.ok(await h.mark({ verify: undefined }));
        assert.equal(request.method, 'POST');
        assert.deepEqual(request.headers, h.ctx.getRequestHeaders());
        assert.equal(request.redirect, 'error');
        assert.equal(request.mode, 'same-origin');
        assert.equal(request.cache, 'no-store');
        assert.equal(request.route, group ? '/api/chats/group/get' : '/api/chats/get');
        assert.deepEqual(JSON.parse(request.body), group ? { id: 'Station' } :
            { avatar_url: 'a.png', ch_name: '旅人', file_name: 'Station' });
        assert.equal(mock.mock.callCount(), 1);
        mock.mock.restore();
    }
});

test('服务端失败、旧正文、其他聊天或只保存部分标记时回退，只保留原有附加信息', async t => {
    for (const scenario of ['503','stale','room','partial','reject']) {
        const h = fixture(['同文', '同文']);
        const before = structuredClone(h.row);
        const mock = t.mock.method(globalThis, 'fetch', async () => {
            const actual = structuredClone(h.saved);
            if (scenario === 'room') actual[0].chat_metadata.integrity = 'other';
            if (scenario === 'stale') actual[2].mes = 'changed';
            if (scenario === 'partial') delete actual[2].swipe_info[1].extra[marker];
            if (scenario === 'reject') throw Error('丢失回执');
            return { ok: scenario !== '503', json: async () => actual };
        });
        await assert.rejects(h.mark({ verify: undefined }), { code: 'UNCONFIRMED' });
        assert.deepEqual(h.row, before);
        assert.throws(h.select, { code: 'AMBIGUOUS' });
        mock.mock.restore();
    }
});

test('等待编号确认时聊天、候选、来源或生成状态发生变化，不调用宿主保存', async () => {
    for (const op of ['room','cancel','candidate','metadata','start']) {
        const h = fixture(['同文', '同文']);
        await assert.rejects(h.mark({ confirm() {
            if (op === 'room') h.leave();
            if (op === 'cancel') h.controller.abort();
            if (op === 'candidate') h.switch(1);
            if (op === 'metadata') h.row.send_date = 'late';
            if (op === 'start') h.scope.generating = true;
            return true;
        } }), { code: 'EXPIRED' });
        assert.equal(h.writes, 0);
        assert.equal(h.row.extra[marker], undefined);
    }
});

test('读回期间离开聊天会撤销自己的临时字段，保留宿主的较新改动', async () => {
    const h = fixture(['同文', '同文']);
    await assert.rejects(h.mark({ verify: async () => {
        h.row.extra[marker] = 'newer-id';
        h.row.swipe_info[1].extra.newer = 2;
        h.leave();
        return structuredClone(h.saved);
    } }), { code: 'EXPIRED' });
    assert.equal(h.row.extra[marker], 'newer-id');
    assert.deepEqual(h.row.swipe_info[1].extra, { other: true, newer: 2 });
    assert.deepEqual(h.row.swipe_info[0].extra, { other: true });
});

test('宿主只载入当前候选、编号越界、候选与正文尚未同步时不能附着资料', async () => {
    const h = fixture();
    h.row.tt_swipe_cold = true;
    assert.throws(h.select, { code: 'COLD', index: 1 });
    delete h.row.tt_swipe_cold;
    for (const key of [-1, 0.25, 1, 2, 13, undefined]) {
        h.row.swipe_id = key;
        assert.throws(h.select, { code: 'UNSETTLED' });
    }
    h.row.swipe_id = 0;
    h.row.swipe_info[0].extra[marker] = 'b'.repeat(32);
    assert.throws(h.select, { code: 'UNSETTLED' });
    h.row.swipe_info = [];
    await assert.rejects(h.mark(), { code: 'NO_MARKERS' });
});

test('原版多开场白可保留未展开的宏，展开后同文的不同来源不会合并', () => {
    const h = fixture(['你好 {{user}}', '你好 <USER>']);
    h.ctx.chat.shift();
    h.row.mes = '你好 我';
    const first = h.select();
    h.row.swipe_id = 1;
    assert.notEqual(h.select().key, first.key);
    assert.throws(first.assertActive, { code: 'EXPIRED' });
    h.row.swipes[1] = '尚未同步';
    assert.throws(h.select, { code: 'UNSETTLED' });
});

test('静默重排会使原选择失效，只有打开相关窗口才触发重载', () => {
    const h = fixture();
    const scopes = [];
    const listener = watchTavern(() => h.ctx, s => scopes.push(s), { interval: 0 });
    listener.start();
    const a = scopes.at(-1);
    const before = selection(a);
    const stop = a.observeSelection(before.assertActive);
    h.ctx.chat.reverse();
    listener.check();
    const after = scopes.at(-1);
    assert.equal(after.reason, 'message');
    assert.notEqual(selection(after).key, before.key);
    assert.throws(before.assertActive, { code: 'EXPIRED' });
    stop();
    h.ctx.chat.reverse();
    listener.check();
    assert.equal(scopes.length, 2);
    listener.dispose();
});

test('生成开始阻断进度，停止后重新绑定，编辑完成和删除候选通知均使过时的选择失效', () => {
    const h = fixture();
    const types = ['GENERATION_STARTED','GENERATION_STOPPED','GENERATION_ENDED','MESSAGE_SWIPE_DELETED','MESSAGE_UPDATED'];
    h.ctx.eventTypes = Object.fromEntries(types.map(event => [event,event]));
    const scopes = [];
    const listener = watchTavern(() => h.ctx, s => scopes.push(s), { interval: 0 });
    listener.start();
    const emit = (...args) => h.ctx.eventSource.emit(...args);
    emit('GENERATION_STARTED', 'quiet');
    emit('GENERATION_STARTED', 'normal', {}, true);
    assert.equal(scopes.length, 1);
    for (const stop of ['GENERATION_STOPPED','GENERATION_ENDED']) {
        const before = selection(scopes.at(-1));
        emit('GENERATION_STARTED', 'swipe');
        assert.throws(before.assertActive, { code: 'EXPIRED' });
        assert.throws(() => selection(scopes.at(-1)), { code: 'GENERATING' });
        emit(stop);
        const now = selection(scopes.at(-1));
        assert.equal(now.key, before.key);
    }
    for (const changed of ['MESSAGE_SWIPE_DELETED', 'MESSAGE_UPDATED']) {
        const prior = selection(scopes.at(-1));
        emit(changed, 1);
        assert.throws(prior.assertActive, { code: 'EXPIRED' });
    }
    listener.dispose();
    for (const event of types) assert.equal(h.ctx.eventSource.listenerCount(event), 0);
});

test('同文冲突即使拒绝后删除一条也不会把存档交给剩下那条，单条可重新编号', async () => {
    const h = fixture(['收到']);
    const original = h.select().key;
    h.row.swipes.push('收到');
    h.row.swipe_info.push(structuredClone(h.row.swipe_info[0]));
    assert.throws(h.select, { code: 'AMBIGUOUS' });
    assert.equal(await h.mark({ confirm: () => false }), false);
    h.row.swipes.shift();
    h.row.swipe_info.shift();
    assert.throws(h.select, { code: 'AMBIGUOUS' });
    assert.equal(await h.mark(), true);
    assert.notEqual(h.select().key, original);
    assert.equal(h.writes, 1);
});

test('第三条候选打开时仍能发现前两条的冲突，标记不影响其他候选或聊天', () => {
    const h = fixture(['重复','重复','其他']);
    h.switch(2);
    const original = h.select().key;
    noteVisibleCollisions(h.scope);
    assert.equal(h.select().key, original);
    h.row.swipes.shift();
    h.row.swipe_info.shift();
    h.switch(0);
    assert.throws(h.select, { code: 'AMBIGUOUS' });
    assert.ok(fixture(['重复','其他']).select().key);
});

test('模拟 TT 冷候选按顺序只补齐到指定楼层，普通消息不会加载接口', async () => {
    const h = fixture();
    let loads = 0;
    const calls = [], chat = h.ctx.chat;
    const load = async () => {
        loads++;
        return { async hydrateChatMessageSwipes(index) {
            calls.push(index);
            delete chat[index].tt_swipe_cold;
            return true;
        } };
    };
    await hydrate(h.scope, Infinity, h.controller.signal, load);
    assert.equal(loads, 0);
    chat[0].tt_swipe_cold = chat[1].tt_swipe_cold = true;
    await hydrate(h.scope, 0, h.controller.signal, load);
    assert.deepEqual(calls, [0]);
    assert.throws(h.select, { code: 'COLD', index: 1 });
    await hydrate(h.scope, Infinity, h.controller.signal, load);
    assert.deepEqual(calls, [0,1]);
    assert.ok(h.select().key);
});

test('TT 补齐前后重排、窗口关闭、宿主失败和没有真正解冻时均不接纳旧结果', async () => {
    for (const why of ['move','during','leave','aborted','frozen','false','missing']) {
        const h = fixture();
        h.row.tt_swipe_cold = true;
        let calls = 0;
        const load = async () => {
            if (why === 'move') h.ctx.chat.reverse();
            if (why === 'missing') return {};
            return { async hydrateChatMessageSwipes() {
                calls++;
                if (why === 'during') h.ctx.chat.reverse();
                if (why === 'leave') h.leave();
                if (why === 'aborted') h.controller.abort();
                if (why !== 'frozen') delete h.row.tt_swipe_cold;
                return why !== 'false';
            } };
        };
        const code = ['frozen','false','missing'].includes(why) ? 'COLD' : 'EXPIRED';
        await assert.rejects(hydrate(h.scope, Infinity, h.controller.signal, load), { code });
        assert.equal(calls, ['move','missing'].includes(why) ? 0 : 1);
    }
});
