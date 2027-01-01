import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBudget, composePrompt, watchPrompts } from '../host/prompts.js';

const reminder = { id: 'clock', title: '时间', text: '午后三点' };
const person = { id: 'c', title: '旅客', kind: 'character', original: '描述\n旅客的经历\n\n性格\n内向',
    sourceId: '["character","a.png"]', text: '新经历与性格' };
const world = { id: 'w', title: '列车', kind: 'world', original: '车站已封闭', text: '新通知 $&',
    fallback: true, sourceId: '["world","行程","id","7"]' };
function fixture() {
    const prompt = [
        { role: 'system', content: '旅客的经历' },
        { role: 'system', content: '内向' },
        { role: 'system', content: '告示\n车站已封闭\n请绕行' },
        { role: 'user', content: '还有车吗' },
        { role: 'assistant', content: '有', signature: 'unchanged' },
    ];
    const names = ['charDescription', 'charPersonality', 'worldInfoBefore', 'chatHistory', 'chatHistory'];
    const manager = { messages: { collection: prompt.map((m, i) => ({
        identifier: names[i], collection: [{ identifier: names[i], ...m }],
    })) } };
    const ctx = { chat: [{ mes: '还有车吗', is_user: true }, { mes: '有' }], characterId: 0,
        characters: [{ avatar: 'a.png', data: { description: '旅客的经历', personality: '内向' } }] };
    return { prompt, manager, ctx, activated: [{ world: '行程', uid: 7, content: world.original, position: 0 }],
        reminders: [reminder], replacements: [person, world] };
}

test('仅重建可证实的系统段，保留其他消息与原始对象，替换文字按字面保留', () => {
    const f = fixture(), before = structuredClone(f);
    const result = composePrompt(f);
    assert.deepEqual(f, before);
    assert.equal(result.replaced, 2);
    assert.equal(result.appended, 1);
    assert.deepEqual(result.prompt.map(m => m.content), [person.text, '告示\n新通知 $&\n请绕行', '【时间】\n午后三点', '还有车吗', '有']);
    assert.equal(result.prompt.at(-1), f.prompt.at(-1));
});

test('来源缺失、同文历史、错误分区、群聊、激活身份变化和签名均不被替换', () => {
    for (const modify of [
        f => { f.manager = null; },
        f => { f.ctx.chat.push({ mes: '旅客的经历', swipes: ['车站已封闭'] }); },
        f => { f.prompt.push({ role: 'user', content: '其他' }); },
        f => { f.ctx.groupId = 0; f.activated[0].world = '同文'; },
        f => { f.ctx.characters[0].avatar = 'b.png'; f.activated.push({ ...f.activated[0], uid: 8 }); },
        f => { f.prompt[0].signature = 'x'; f.prompt[2].signature = 'z'; },
        f => { f.manager.messages.collection.reverse(); },
        f => { f.ctx.characters[0].data.personality = '变化'; f.activated[0].position = 1; },
        f => { f.prompt[1].content = [{ type: 'text', text: '内向' }]; },
    ]) {
        const f = fixture();
        f.reminders = [];
        modify(f);
        const result = composePrompt(f);
        assert.equal(result.prompt, f.prompt);
        assert.equal(result.skipped, 2);
    }
});

test('同一世界书段中的两个独立条目按原文位置替换，不再扫描新值', () => {
    const f = fixture();
    f.replacements = [{ ...world, text: '通知里写着请绕行' }, { ...world, id: 'next', original: '请绕行',
        sourceId: '["world","行程","id","8"]', text: '走东门' }];
    f.activated.push({ ...f.activated[0], uid: 8, content: '请绕行' });
    const result = composePrompt(f);
    assert.equal(result.replaced, 2);
    assert.equal(result.prompt[2].content, '告示\n通知里写着请绕行\n走东门');
});

test('仅明确授权且未触发的世界条目可补发一次，重复提醒、相同正文与模糊来源不补', () => {
    const f = fixture();
    f.prompt = '本轮原提示';
    f.activated = [];
    f.reminders.push(reminder, { ...reminder, id: 'other' });
    const result = composePrompt(f);
    assert.equal(result.fallback, 1);
    assert.equal(result.appended, 2);
    assert.ok(result.prompt.endsWith('本轮原提示'));
    assert.ok(!result.prompt.includes(person.text));
    assert.equal(composePrompt({ ...f, activated: null }).fallback, 0);
    assert.equal(composePrompt({ ...f, prompt: world.original }).fallback, 0);
    assert.equal(composePrompt({ ...f, replacements: [{ ...world, fallback: false }] }).fallback, 0);
    assert.equal(composePrompt({ ...f, activated: [{ world: '行程', uid: 7, content: '变了' }] }).fallback, 0);
});

function room(api = 'textgenerationwebui', timeoutMs) {
    const subscriptions = new Map();
    const eventTypes = Object.fromEntries(['GENERATION_STARTED', 'GENERATION_AFTER_COMMANDS', 'GENERATE_AFTER_DATA',
        'GENERATION_STOPPED', 'GENERATION_ENDED', 'CHAT_CHANGED', 'WORLD_INFO_ACTIVATED'].map(key => [key, key]));
    const eventSource = {
        on(key, fn) { subscriptions.set(key, fn); },
        removeListener(key, fn) { if (subscriptions.get(key) === fn) subscriptions.delete(key); },
    };
    const f = fixture(), messages = [], requests = [];
    const ctx = { ...f.ctx, eventTypes, eventSource, mainApi: api, maxContext: 4096, amountGen: 1024 };
    const room = { ...f, ctx, requests, messages, scope: { key: 'a', assertActive() {} },
        provide: () => ({ reminders: [reminder] }),
        emit: (event, ...args) => subscriptions.get(event)?.(...args),
        count: () => subscriptions.size,
    };
    room.start = (type = 'normal', opts = {}, dry = false) => {
        room.emit('GENERATION_STARTED', type, opts, dry);
        room.emit('GENERATION_AFTER_COMMANDS', type, opts, dry);
    };
    room.watch = watchPrompts({ getContext: () => ctx, current: () => room.scope,
        provide: req => { requests.push(req); return room.provide(req); },
        report: msg => messages.push(msg), getManager: () => f.manager, timeoutMs });
    return room;
}

test('正式生成只改一次，静默原始请求、取消、试算和重复事件不处理，释放所有监听器', async () => {
    const r = room();
    assert.ok(r.watch.supported);
    const data = { prompt: '不变' };
    for (const args of [['quiet'], ['normal', {}, true], ['impersonate'], ['normal', { quiet_prompt: '模拟' }], ['unknown']]) {
        r.start(...args);
        await r.emit('GENERATE_AFTER_DATA', data, false);
    }
    r.start();
    r.emit('GENERATION_STOPPED');
    await r.emit('GENERATE_AFTER_DATA', data, false);
    assert.equal(r.requests.length, 0);
    r.start();
    await r.emit('CHAT_COMPLETION_PROMPT_READY', data);
    await r.emit('GENERATE_AFTER_COMBINE_PROMPTS', data);
    assert.equal(data.prompt, '不变');
    await r.emit('GENERATE_AFTER_DATA', data, false);
    await r.emit('GENERATE_AFTER_DATA', data, false);
    assert.equal(r.requests.length, 1);
    assert.equal(data.prompt, '【时间】\n午后三点\n\n不变');
    r.watch.dispose();
    assert.equal(r.count(), 0);
});

test('反复切换、授权中断、宿主改提示、并发和服务迟到不污染新请求', async () => {
    for (const change of [
        r => { r.emit('CHAT_CHANGED'); r.emit('CHAT_CHANGED'); },
        r => { r.scope = { ...r.scope }; },
        r => { r.ctx.chat = [...r.ctx.chat]; },
        r => { r.ctx.mainApi = 'openai'; },
        r => { r.watch.dispose(); },
        r => { r.start('quiet'); },
        (_, data) => { data.prompt = '手改'; },
    ]) {
        const r = room(), data = { prompt: '原文' };
        let release;
        r.provide = () => new Promise(resolve => { release = resolve; });
        r.start();
        const pending = r.emit('GENERATE_AFTER_DATA', data, false);
        change(r, data);
        const expected = data.prompt;
        release({ reminders: [reminder] });
        await pending;
        assert.equal(data.prompt, expected);
    }
    const r = room();
    r.start();
    r.start();
    await r.emit('GENERATE_AFTER_DATA', { prompt: '同时生成' }, false);
    assert.equal(r.requests.length, 0);
    for (const quiet of [false, true]) {
        const s = room();
        s.start(quiet ? 'quiet' : 'normal');
        s.emit('CHAT_CHANGED');
        s.scope = { ...s.scope, key: 'b' };
        s.start();
        await s.emit('GENERATE_AFTER_DATA', { prompt: '上一聊天迟到的生成' }, false);
        assert.equal(s.requests.length, 0);
    }
});

test('生成时的候选边界按尾楼对象核对，正常追加或重生成删除尾楼后不重复排除', async () => {
    for (const type of ['swipe', 'regenerate', 'normal', 'continue']) {
        const r = room();
        r.start(type);
        if (type === 'regenerate') r.ctx.chat.pop();
        if (type === 'normal') r.ctx.chat.push({ is_user: true, mes: '新的问题' });
        r.scope = { ...r.scope };
        await r.emit('GENERATE_AFTER_DATA', { prompt: '原文' }, false);
        assert.equal(r.requests[0].excludeLast, type === 'swipe');
    }
    const r = room();
    r.start('swipe');
    r.ctx.chat.pop();
    await r.emit('GENERATE_AFTER_DATA', { prompt: '原文' }, false);
    assert.equal(r.requests.length, 0);
});

test('宿主完整事件提供触发条目和来源，授权复核失败不改原文', async () => {
    const r = room('openai');
    const data = { prompt: r.prompt };
    r.provide = () => ({ replacements: [world, person] });
    r.start();
    r.emit('WORLD_INFO_ACTIVATED', r.activated);
    await r.emit('GENERATE_AFTER_DATA', data, false);
    assert.equal(data.prompt[0].content, person.text);
    assert.ok(data.prompt[1].content.includes(world.text));
    r.start();
    r.provide = () => ({ reminders: [reminder], assertActive() { throw Error('授权撤销'); } });
    const next = { prompt: r.prompt };
    await r.emit('GENERATE_AFTER_DATA', next, false);
    assert.equal(next.prompt, r.prompt);
    assert.equal(r.messages.at(-1).error, true);
});

test('4K 下按整份候选提示计数，超限不裁聊天、不部分注入，原始对象保持不变', async () => {
    const r = room(), original = '原文'.repeat(1400);
    const data = { prompt: original, max_new_tokens: 1024 };
    const counted = [];
    r.ctx.getTokenCountAsync = async text => { counted.push(text); return text.length; };
    r.provide = () => ({ reminders: [reminder, { id: 'other', title: '旅途', text: '甲'.repeat(400) }] });
    r.start();
    await r.emit('GENERATE_AFTER_DATA', data, false);
    assert.equal(counted.length, 1);
    assert.ok(counted[0].includes(original) && counted[0].includes('午后三点'));
    assert.equal(data.prompt, original);
    assert.match(r.messages.at(-1).text, /整组资料未加入/);
    const cc = room('openai');
    cc.ctx.chatCompletionSettings = { openai_max_context: 4096, openai_max_tokens: 1024 };
    cc.provide = () => ({ replacements: [person], reminders: [reminder] });
    cc.ctx.getTokenCountAsync = async () => 3072;
    cc.start();
    const messages = { prompt: cc.prompt };
    await cc.emit('GENERATE_AFTER_DATA', messages, false);
    assert.equal(messages.prompt, cc.prompt);
    assert.match(cc.messages.at(-1).text, /上下文/);
});

test('计数器悬挂、失败、无效值、缺配置和复合消息均有界，保守估计不冒充实际计数', async () => {
    const signal = new AbortController().signal;
    for (const counter of [undefined, () => new Promise(() => {}), async () => { throw Error(); }, async () => 0]) {
        const ctx = { maxContext: 4096, getTokenCountAsync: counter };
        const data = { max_new_tokens: 1024 };
        const over = await checkBudget(ctx, data, '甲'.repeat(12000), signal, 1);
        assert.equal(over.allowed, false);
        assert.match(over.reason, /字节保守估算/);
        assert.doesNotMatch(over.reason, /token/i);
        assert.equal((await checkBudget(ctx, data, '简短', signal, 1)).approximate, true);
    }
    assert.equal((await checkBudget({}, {}, '正文', signal)).allowed, false);
    assert.equal((await checkBudget({ maxContext: 4096, amountGen: 512 }, {},
        [{ role: 'user', content: [{ type: 'text', text: '正文' }] }], signal)).allowed, false);
});

test('计数期间撤销、切换聊天或降低预算不继续注入', async () => {
    for (const action of [r => r.emit('CHAT_CHANGED'), r => { r.ctx.maxContext = 2000; },
        r => { r.protected = true; }]) {
        const r = room(), data = { prompt: '聊天正文' };
        r.ctx.getTokenCountAsync = async () => { action(r); return 50; };
        r.provide = () => ({ reminders: [reminder], assertActive() { if (r.protected) throw Error(); } });
        r.start();
        await r.emit('GENERATE_AFTER_DATA', data, false);
        assert.equal(data.prompt, '聊天正文');
    }
});

test('等待存储打开或最后核对一直没有响应时，正文继续且迟到结果作废', async () => {
    for (const before of [true, false]) {
        const r = room('textgenerationwebui', 10);
        const delayed = Promise.withResolvers(), data = { prompt: '正文' };
        r.provide = () => before ? delayed.promise : { reminders: [reminder], assertActive: () => delayed.promise };
        r.start();
        await r.emit('GENERATE_AFTER_DATA', data, false);
        assert.match(r.messages.at(-1).text, /超时/);
        assert.equal(r.requests[0].signal.aborted, true);
        delayed.resolve({ reminders: [reminder] });
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(data.prompt, '正文');
    }
});
