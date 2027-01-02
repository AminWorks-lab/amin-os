import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as settle } from 'node:timers/promises';
import { bindServices, createInputAccess, describeChat, recentMessages, watchTavern } from '../host/tavern.js';

function fixture() {
    const ctx = {
        chatId: '同名聊天', user: { handle: 'account' }, extensionSettings: {}, characterId: 0,
        chat: [{ name: '甲', mes: '第一条' }], chatMetadata: { integrity: 'room-id' },
        characters: [{ name: '甲', avatar: 'a.png' }, { name: '甲', avatar: 'b.png' }],
        groups: [{ id: 0, name: '甲' }], groupId: null, eventSource: new EventEmitter(),
        mainApi: 'synthetic',
    };
    const events = ['CHAT_CHANGED', 'APP_READY', 'MESSAGE_SWIPED', 'MESSAGE_SWIPE_DELETED',
        'MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_SENT', 'MESSAGE_RECEIVED'];
    ctx.eventTypes = Object.fromEntries(events.map(name => [name, name]));
    const history = [];
    const watch = watchTavern(() => ctx, scope => history.push(scope), { interval: 0 });
    return { ctx, watch, current: () => history.at(-1), history, emit: (name, value) => ctx.eventSource.emit(name, value) };
}

test('TT 可原地重装同名聊天，重载与应用数据刷新、单楼事件使用不同的行身份范围', () => {
    const { ctx, watch, current, emit } = fixture();
    watch.start();
    const first = current();
    assert.equal(typeof first.chatLoad,'object');
    emit('MESSAGE_EDITED',0);
    assert.equal(current().chatLoad,first.chatLoad);
    watch.reload();
    assert.equal(current().chatLoad,first.chatLoad);
    ctx.chat.splice(0,ctx.chat.length,...structuredClone(ctx.chat));
    emit('CHAT_CHANGED',ctx.chatId);
    assert.equal(current().key,first.key);
    assert.notEqual(current().chatLoad,first.chatLoad);
    watch.dispose();
});

test('同名角色、账号、群聊、聊天文件和宿主标识分别隔离，能识别编号 0', () => {
    const { ctx } = fixture();
    const key = change => describeChat({ ...ctx, ...change }).key;
    assert.equal(new Set([key(), key({ characterId: 1 }), key({ groupId: 0 }),
        key({ user: { handle: 'else' } }), key({ chatId: 0 }), key({ chatMetadata: { integrity: 'copy' } })]).size, 6);
    assert.equal(key(), key({ user: null, userAccount: ctx.user }));
    assert.equal(key({ groupId: 0 }), key({ groupId: 0, characterId: 1 }));
    for (const change of [{ chatMetadata: null }, { chatMetadata: {} }, { chatId: '' }, { chat: null },
        { characterId: null }, { user: null, extensionSettings: null }]) {
        assert.equal(describeChat({ ...ctx, ...change }), null);
    }
    assert.equal(describeChat(ctx, '旧聊天'), null);
    assert.equal(describeChat({ ...ctx, getCurrentChatId: () => undefined }), null);
});

test('欢迎页、加载途中的身份变化、重复的同名事件和 A → B → A 均不能复用原凭据', () => {
    const { ctx, watch, current, emit } = fixture();
    const aMeta = ctx.chatMetadata;
    ctx.chatMetadata = {};
    watch.start();
    assert.equal(current(), null);
    ctx.chatMetadata = aMeta;
    emit('APP_READY');
    const a = current();
    ctx.chatId = '乙';
    assert.throws(a.assertActive, { code: 'EXPIRED' });
    assert.equal(current(), null);
    emit('CHAT_CHANGED', '同名聊天');
    assert.equal(current(), null);
    ctx.chatMetadata = { integrity: '乙' };
    emit('CHAT_CHANGED', '乙');
    const b = current();
    assert.notEqual(a.key, b.key);
    ctx.chatId = '同名聊天';
    ctx.chatMetadata = aMeta;
    emit('CHAT_CHANGED', ctx.chatId);
    assert.equal(a.key, current().key);
    assert.throws(a.context, { code: 'EXPIRED' });
    assert.throws(b.context, { code: 'EXPIRED' });
    const back = current();
    ctx.chat = structuredClone(ctx.chat);
    watch.check();
    assert.throws(back.assertActive, { code: 'EXPIRED' });
    emit('CHAT_CHANGED', ctx.chatId);
    const last = current();
    emit('CHAT_CHANGED', ctx.chatId);
    assert.throws(last.assertActive, { code: 'EXPIRED' });
    const final = current();
    watch.dispose();
    assert.equal(ctx.eventSource.eventNames().length, 0);
    assert.throws(final.context, { code: 'EXPIRED' });
    assert.deepEqual(ctx.extensionSettings, {});
});

test('更新聊天设置及迟到的旧事件不关闭当前工具，真正更换聊天身份仍会失效', () => {
    const { ctx, watch, current, emit } = fixture();
    watch.start();
    const first = current();
    ctx.chatMetadata = { ...ctx.chatMetadata, ordinarySetting: true };
    watch.check();
    emit('CHAT_CHANGED', '已经离开的聊天');
    first.assertActive();
    assert.equal(current(), first);
    ctx.chatMetadata = { ...ctx.chatMetadata, integrity: 'new-identity' };
    assert.throws(first.context, { code: 'EXPIRED' });
    assert.equal(current(), null);
    emit('CHAT_CHANGED', ctx.chatId);
    assert.notEqual(current().key, first.key);
    watch.dispose();
});

test('切候选、删除候选、撤回、编辑、发送和收到消息均使旧任务失效，存储归属不变', () => {
    const { watch, current, emit } = fixture();
    watch.start();
    for (const name of ['MESSAGE_SWIPED','MESSAGE_SWIPE_DELETED','MESSAGE_DELETED','MESSAGE_EDITED',
        'MESSAGE_SENT','MESSAGE_RECEIVED']) {
        const prior = current();
        emit(name, 0);
        assert.throws(prior.assertActive, { code: 'EXPIRED' });
        assert.equal(current().key, prior.key);
        assert.equal(current().reason, 'message');
    }
    watch.dispose();
});

test('无账号句柄时并发初次登记只有一处可写，另一窗口重载后使用宿主持久化身份', async t => {
    let held=false;
    const locks = { async request(key, opts, fn) {
        assert.ok(opts.ifAvailable);
        assert.equal(key,'amin-platform/first-profile');
        if (held) return fn(null);
        held=true;
        try { return await fn({}); } finally { held=false; }
    } };
    function tab() {
        const {ctx}=fixture();
        ctx.user = null;
        let scope, saves=0;
        ctx.saveSettingsDebounced = async () => { saves++; await settle(); };
        const watch = watchTavern(()=>ctx, next=>{scope=next;},{interval:0,profileLocks:locks});
        t.after(()=>watch.dispose());
        watch.start();
        return {ctx,watch,get scope(){return scope;},get saves(){return saves;}};
    }
    const a=tab(), b=tab();
    assert.notEqual(a.scope.key,b.scope.key);
    const first=a.scope.ensureProfile(), same=a.scope.ensureProfile();
    await assert.rejects(b.scope.ensureProfile(),{code:'PROFILE'});
    await Promise.all([first,same]);
    assert.equal(a.saves,1);
    assert.equal(b.saves,0);
    assert.deepEqual(b.ctx.extensionSettings,{});
    b.ctx.extensionSettings=structuredClone(a.ctx.extensionSettings);
    b.watch.reload();
    b.watch.start();
    await b.scope.ensureProfile();
    assert.equal(a.scope.key,b.scope.key);
    assert.equal(b.saves,0);
    a.watch.dispose();
    await settle();
    assert.equal(held,false);
});

test('无账号句柄时只在首次写入登记标识，保存报错可重试，切换用户后立即失效', async () => {
    const { ctx, watch, current } = fixture();
    ctx.user = null;
    watch.start();
    const room = current(), originalKey = room.key;
    assert.deepEqual(ctx.extensionSettings, {});
    await assert.rejects(room.ensureProfile(), { code: 'PROFILE' });
    let attempts = 0;
    ctx.saveSettingsDebounced = async () => { if (++attempts === 1) throw Error('fail'); };
    await assert.rejects(room.ensureProfile(), { code: 'PROFILE' });
    assert.deepEqual(ctx.extensionSettings, {});
    await room.ensureProfile();
    await room.ensureProfile();
    assert.equal(attempts, 2);
    assert.deepEqual(Object.keys(ctx.extensionSettings), ['aminPlatformProfileV1']);
    assert.equal(describeChat({ ...ctx, extensionSettings: { ...ctx.extensionSettings } }).key, originalKey);
    ctx.extensionSettings = {};
    assert.throws(room.assertActive, { code: 'EXPIRED' });
    assert.notEqual(describeChat(ctx).key, originalKey);
    assert.deepEqual(ctx.chatMetadata, { integrity: 'room-id' });
    watch.dispose();
});

test('输入框替换、断开、禁用、用户改动和过期令牌都会阻止写入，仅触发 input 事件', () => {
    const events = [];
    const host = { value: '原输入', isConnected: true, ownerDocument: { defaultView: { Event } },
        dispatchEvent: e => events.push([e.type, e.bubbles]) };
    let node = host;
    const access = createInputAccess({ getNode: () => node, assertActive() {} });
    const stale = access.input().token;
    node = { ...host };
    assert.throws(() => access.setInput('x', stale), { code: 'INPUT_CHANGED' });
    node = host;
    node.disabled = true;
    assert.throws(() => access.setInput('x', stale), { code: 'INPUT_DISABLED' });
    node.disabled = false;
    const undo = access.setInput('新输入', stale).token;
    assert.throws(() => access.setInput('x', stale), { code: 'INPUT_CHANGED' });
    node.value = '我改过';
    assert.throws(() => access.setInput('原输入', undo), { code: 'INPUT_CHANGED' });
    node.isConnected = false;
    assert.throws(access.input, { code: 'NO_INPUT' });
    assert.deepEqual(events, [['input', true]]);
    assert.equal(node.value, '我改过');
});

test('按截止楼层截取最近有效消息，排除系统、空行和未选择的候选', () => {
    const chat = [{ name: '甲', is_user: true, mes: '开头', swipes: ['开头', '隐藏'] },
        { is_system: true, mes: '系统' }, { mes: '  ' }, { name: '乙', mes: '正文' }, { mes: '后文' }];
    assert.deepEqual(recentMessages(chat, 2, 3), [
        { name: '甲', text: '开头', isUser: true }, { name: '乙', text: '正文', isUser: false }]);
    assert.deepEqual(recentMessages([], 1), []);
    assert.equal(recentMessages(chat, 40, 3).length, 2);
    for (const [count, end] of [[41, 3],[1,5],[0,0],[1.5,3]]) {
        assert.throws(() => recentMessages(chat, count, end), { code: 'RANGE' });
    }
});

test('宿主能力按声明提供，模型提交前核对允许、连接和原聊天，迟到的结果丢弃', async () => {
    const { ctx, watch, current, emit } = fixture();
    watch.start();
    const source = current();
    const calls = [], prompts = [], remote = Promise.withResolvers();
    let approve = () => false;
    ctx.generateRaw = value => { calls.push(value); return remote.promise; };
    const setup = {
        signal: new AbortController().signal,
        assertActive: source.assertActive, confirm: input => { prompts.push(input.preview); return approve(); },
    };
    const plain = await bindServices({ permissions: [] }, source, setup);
    assert.deepEqual(Object.keys(plain.host), []);
    const { host } = await bindServices({ permissions: ['generate'] }, source, setup);
    assert.ok(!host.input && !host.recent && !host.extensionSettings);
    await assert.rejects(host.generate('不允许'), { code: 'DECLINED' });
    await assert.rejects(host.generate('   '), { code: 'PROMPT_SIZE' });
    const long = 'a'.repeat(120000) + '保留结尾';
    await assert.rejects(host.generate(long), { code: 'DECLINED' });
    assert.equal(prompts.pop(), long);
    approve = () => { ctx.mainApi = 'other'; return true; };
    await assert.rejects(host.generate('连接变更'), { code: 'MODEL_CHANGED' });
    const caller = new AbortController();
    caller.abort();
    await assert.rejects(host.generate('已取消', { signal: caller.signal }), { code: 'EXPIRED' });
    assert.deepEqual(calls, []);
    approve = () => true;
    const waiting = assert.rejects(host.generate('本次正文'), { code: 'EXPIRED' });
    await settle();
    assert.deepEqual(calls, [{ prompt: '本次正文', responseLength: 1400 }]);
    emit('MESSAGE_EDITED', 0);
    remote.resolve('旧回复');
    await waiting;
    assert.deepEqual(prompts, ['不允许','连接变更','本次正文']);
    watch.dispose();
});
