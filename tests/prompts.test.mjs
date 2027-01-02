import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBudget, composePrompt, watchPrompts } from '../host/prompts.js';
import { selection } from '../host/selection.js';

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

function groupFixture(f) {
    f.ctx.groupId = 0;
    f.ctx.groups = [{id:'0',members:['a.png','b.png'],disabled_members:[]}];
    f.ctx.characters[0].name = '同名';
    f.ctx.characters.push({name:'同名',avatar:'b.png',data:{description:'其他经历',personality:'安静'}});
    f.reminders = [];
    f.replacements = [person, {...person,id:'b',sourceId:'["character","b.png"]',original:'描述\n其他经历\n\n性格\n安静',text:'其他改写'}];
    return f;
}

test('群聊以当前角色的唯一头像和成员身份定位，仅替换本轮独立字段，拒绝同名猜测、来源变化和合并段', () => {
    const f = groupFixture(fixture());
    const original = structuredClone(f);
    const result = composePrompt(f);
    assert.equal(result.prompt[0].content,person.text);
    assert.equal(result.replaced,1);
    assert.match(result.details.find(d => d.id === 'b').reason,/其他群成员/);
    assert.deepEqual(f,original);
    for (const modify of [
        f => { delete f.ctx.characterId; },
        f => { f.ctx.groups = []; },
        f => { f.ctx.groups[0].members = ['b.png']; },
        f => { f.ctx.groups[0].members.push('a.png'); },
        f => { f.ctx.groups[0].disabled_members.push('a.png'); },
        f => { f.ctx.characters.push({...f.ctx.characters[0]}); },
        f => { f.ctx.characters[1].data = {...f.ctx.characters[0].data}; },
        f => { f.ctx.characters[0].data.description = '已变更'; },
        f => { f.ctx.characterId = 1; },
        f => { f.prompt[0].content += '和其他成员的资料'; },
    ]) {
        const sample = groupFixture(fixture());
        modify(sample);
        const outcome = composePrompt(sample);
        assert.equal(outcome.prompt,sample.prompt);
        assert.equal(outcome.skipped,2);
        assert.ok(outcome.details.every(d => d.status === 'skipped' && d.reason));
    }
});

test('逐条诊断区分未触发、来源改变、同文、重复、补发及历史冲突，回执不带原文或副本内容', () => {
    const f = fixture();
    f.reminders.push({...reminder,id:'again'});
    f.activated = [];
    f.replacements = [{...world,fallback:false}];
    const first = composePrompt(f);
    assert.match(first.details[0].reason,/未触发/);
    assert.equal(first.details[1].status,'appended');
    assert.match(first.details[2].reason,/重复/);
    assert.doesNotMatch(JSON.stringify(first.details),/午后三点|车站已封闭|新通知/);
    f.activated = [{world:'行程',uid:7,content:'新正文',position:0}];
    assert.match(composePrompt(f).details[0].reason,/来源已变化/);
    f.activated[0].content = world.original;
    f.ctx.chat.push({mes:'其他',swipes:[world.original]});
    assert.match(composePrompt(f).details[0].reason,/历史/);
    f.activated[0].uid = 99;
    assert.match(composePrompt(f).details[0].reason,/同文/);
    const fallback = composePrompt({...f,ctx:{chat:[]},prompt:'开场',activated:[],replacements:[world]});
    assert.equal(fallback.details[0].status,'fallback');
});

test('异步等待期间群聊目标、成员、原卡或系统段变化都不注入，超出预算逐条标明跳过原因', async () => {
    for (const change of [
        f => { f.ctx.characterId = 1; },
        f => { f.ctx.groups[0].members.shift(); },
        f => { f.ctx.characters[0].data.description = '另一个原文'; },
        f => { f.manager.messages.collection.reverse(); },
    ]) {
        const r = groupFixture(room('openai'));
        r.provide = () => ({replacements:r.replacements});
        r.ctx.getTokenCountAsync = async () => { change(r); return 12; };
        r.start();
        const data = {prompt:r.prompt};
        await r.emit('GENERATE_AFTER_DATA',data,false);
        assert.equal(data.prompt,r.prompt);
        assert.ok(r.messages.at(-1).details.every(d => d.status === 'skipped'));
    }
    const r = groupFixture(room('openai'));
    r.provide = () => ({replacements:r.replacements,reminders:[reminder]});
    r.ctx.getTokenCountAsync = async () => 5000;
    r.start();
    const data = {prompt:r.prompt};
    await r.emit('GENERATE_AFTER_DATA',data,false);
    assert.equal(data.prompt,r.prompt);
    const details = r.messages.at(-1).details;
    assert.equal(details.length,3);
    assert.ok(details.every(d => d.status === 'skipped'));
    assert.match(details.find(d => d.id === 'clock').reason,/超出上下文/);
    assert.match(details.find(d => d.id === 'b').reason,/其他群成员/);
});

test('即使全部跳过，授权失效也不显示过期来源标题', async () => {
    const r = room();
    r.provide = () => ({replacements:[person],assertActive() { throw Error('撤销'); }});
    r.start();
    const data = {prompt:'开场'};
    await r.emit('GENERATE_AFTER_DATA',data,false);
    assert.equal(data.prompt,'开场');
    assert.doesNotMatch(JSON.stringify(r.messages),/旅客/);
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

function inlineRoom() {
    const r = room('openai');
    r.ctx.chatCompletionSettings = { openai_max_context: 100000, openai_max_tokens: 4096 };
    r.armed = [];
    r.scope.armInline = ticket => { r.armed.push(ticket); return true; };
    r.inline = { text: '核对本楼\n时间为午后三点', covered:[reminder.id], ticket:{ id:1 },
        async assertActive() {}, check() {} };
    r.provide = () => ({ reminders:[reminder, { id:'else', title:'天气', text:'雨' }], inline:r.inline });
    return r;
}

test('同次生成只加一个系统段，覆盖重复字段而保留其他提醒，不改写已有对话，重复回调不多发', async () => {
    const r = inlineRoom(), before = structuredClone(r.prompt), data = { prompt:r.prompt };
    r.start();
    await r.emit('GENERATE_AFTER_DATA',data,false);
    await r.emit('GENERATE_AFTER_DATA',data,false);
    assert.deepEqual(r.armed,[r.inline.ticket]);
    assert.deepEqual(r.prompt,before);
    assert.equal(data.prompt.filter(m=>m.content.includes('午后三点')).length,1);
    assert.deepEqual(data.prompt.at(-3),{ role:'system', content:r.inline.text });
    assert.equal(data.prompt.at(-4).content,'【天气】\n雨');
    assert.deepEqual(data.prompt.slice(-2),before.slice(-2));
    assert.equal(r.messages.at(-1).details.find(d=>d.id==='inline').status,'appended');
});

test('同次更新太长或无法绑定新回复时，恢复原来独立授权的正文提醒，不登记更新', async () => {
    for (const mode of ['large','continue','no events','no hook']) {
        const r = inlineRoom(), data = { prompt:r.prompt }, counted = [];
        r.ctx.getTokenCountAsync = async text => { counted.push(text); return text.includes('核对本楼') ? 100000 : 100; };
        if (mode === 'no events') r.scope.canInline = false;
        if (mode === 'no hook') delete r.scope.armInline;
        r.start(mode === 'continue' ? mode : 'normal');
        await r.emit('GENERATE_AFTER_DATA',data,false);
        assert.deepEqual(r.armed,[]);
        assert.equal(counted.length, mode==='large' ? 2 : 1, mode);
        const prompt = JSON.stringify(data.prompt);
        assert.doesNotMatch(prompt,/核对本楼/);
        assert.match(prompt,/【时间】.*午后三点/);
        assert.match(prompt,/【天气】.*雨/);
        assert.equal(r.messages.at(-1).details.find(d=>d.id==='inline').status,'skipped');
    }
});

test('同次提示复查授权、宿主连接和绑定结果，静默请求不能消费标记', async () => {
    for (const mode of ['quiet','changed','revoked','late','rejected']) {
        const r = inlineRoom(), data = { prompt:r.prompt };
        r.ctx.getTokenCountAsync = async () => {
            if (mode === 'changed') r.ctx.mainApi='kobold';
            if (mode === 'revoked') r.inline.assertActive=async()=>{throw Error('revoked');};
            if (mode === 'late') r.inline.check=()=>{throw Error('late');};
            return 10;
        };
        if (mode === 'rejected') r.scope.armInline=()=>false;
        r.start(mode === 'quiet' ? mode : 'normal');
        await r.emit('GENERATE_AFTER_DATA',data,false);
        assert.equal(data.prompt,r.prompt,mode);
        assert.deepEqual(r.armed,[]);
    }
});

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

test('重生成保留或移除旧回复，实际选取的进度都停在原回复之前，前一条也是助手回复时不再多退一楼', async () => {
    for (const removed of [false, true]) {
        const r = room();
        r.scope.context = () => r.ctx;
        r.ctx.chat.splice(1,0,{name:'同伴',mes:'前一条助手回复'});
        const old = r.ctx.chat.at(-1);
        Object.assign(old,{name:'车长',swipe_id:1,swipes:['别的候选',old.mes]});
        const expected = selection(r.scope).tokens.slice(0,-1);
        r.provide = ({scope,excludeLast}) => {
            const ticket = selection(scope,undefined,{preparing:true,excludeLast});
            assert.deepEqual(ticket.tokens,expected);
            return {reminders:[reminder],assertActive:ticket.assertActive};
        };
        r.start('regenerate');
        if (removed) r.ctx.chat.pop();
        const data = {type:'regenerate',prompt:'本轮提示'};
        await r.emit('GENERATE_AFTER_DATA',data,false);
        assert.equal(r.requests.length,1);
        assert.equal(r.requests[0].excludeLast,!removed);
        assert.match(data.prompt,/午后三点/);
        assert.equal(r.ctx.chat.length,removed ? 2 : 3);
    }
});

test('重生成遇到换人、原地改候选、同文替换、空消息、删除范围不明或没有可核实的前一楼，不读取资料', async () => {
    for (const mutate of [
        r => { r.ctx.chat[1] = {...r.ctx.chat[1]}; },
        r => { r.ctx.chat[1].name = '另一人'; },
        r => { r.ctx.chat[1].original_avatar = 'b.png'; },
        r => { r.ctx.chat[1].mes = '改过的回复'; },
        r => { r.ctx.chat[1].mes = ' '; },
        r => { r.ctx.chat[1].swipe_id = 1; },
        r => { r.ctx.chat[1].swipe_info = [{send_date:'换了另一条同文回复'}]; },
        r => { r.ctx.chat[1].is_user = true; },
        r => { r.ctx.chat[1].is_system = true; },
        r => { r.ctx.chat.push({mes:'临时占位'}); },
        r => { r.ctx.chat.shift(); },
        r => { r.ctx.chat.pop(); r.ctx.chat[0] = {...r.ctx.chat[0]}; },
        r => { r.ctx.chat.pop(); r.ctx.chat[0].mes = '新问题'; },
        r => { r.ctx.chat.length = 0; },
        r => { r.ctx.characterId = 1; },
    ]) {
        const r = room(), data = {prompt:'原提示'};
        r.start('regenerate');
        mutate(r);
        await r.emit('GENERATE_AFTER_DATA',data,false);
        assert.equal(r.requests.length,0);
        assert.equal(data.prompt,'原提示');
    }
    for (const rows of [[],[{mes:'仅有的一楼'}],[{mes:'问题',is_user:true}],[{mes:'问题'},{mes:''}],
        [{mes:'用户'}, {mes:'未完成',swipes:['旧正文'],swipe_id:0}]]) {
        const r = room();
        r.ctx.chat = rows;
        r.start('regenerate');
        if (rows.length === 1 && !rows[0].is_user) rows.pop();
        await r.emit('GENERATE_AFTER_DATA',{prompt:'原提示'},false);
        assert.equal(r.requests.length,0);
    }
});

test('取材或预算核对期间再次换回复、改变旧楼去留或替换前一楼，舍弃旧提示和回执', async () => {
    for (const stage of ['provide','budget','verify']) for (const removed of [false,true]) {
        const r = room(), data = {prompt:'原提示'};
        function change(when) {
            if (stage !== when) return;
            if (removed) r.ctx.chat[0] = {...r.ctx.chat[0]};
            else r.ctx.chat.pop();
        }
        r.provide = () => {
            change('provide');
            return {reminders:[reminder],assertActive() { change('verify'); }};
        };
        r.ctx.getTokenCountAsync = async () => { change('budget'); return 12; };
        r.start('regenerate');
        if (removed) r.ctx.chat.pop();
        await r.emit('GENERATE_AFTER_DATA',data,false);
        assert.equal(r.requests.length,1);
        assert.equal(data.prompt,'原提示');
        assert.deepEqual(r.messages,[]);
    }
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

test('10 万上下文按整段提示核算，资料超过 10 万字符也可完整加入，多一个 token 则原文不动', async () => {
    const note = { id: 'route', title: '行程', text: '甲'.repeat(100001) + '终点' };
    for (const chat of [false, true]) for (const excess of [0, 1]) {
        const r = room(chat ? 'openai' : 'textgenerationwebui');
        const data = { prompt: chat ? r.prompt : '已存在的正文', max_new_tokens: 4096 };
        const original = data.prompt, before = structuredClone(original);
        if (chat) r.ctx.chatCompletionSettings = { openai_max_context: 100000, openai_max_tokens: 4096 };
        else r.ctx.maxContext = 100000;
        const overhead = chat ? (original.length + 1) * 12 + 32 : 16;
        const counted = [];
        r.ctx.getTokenCountAsync = async text => {
            counted.push(text);
            return 100000 - 4096 - overhead + excess;
        };
        r.provide = () => ({ reminders: [reminder, note] });
        r.start();
        await r.emit('GENERATE_AFTER_DATA', data, false);
        assert.equal(counted.length, 1);
        assert.ok(counted[0].includes(note.text) && counted[0].includes(reminder.text));
        assert.ok(counted[0].includes(chat ? original.at(-1).content : original));
        assert.deepEqual(original, before);
        if (excess) {
            assert.equal(data.prompt, original);
            assert.match(r.messages.at(-1).text, /整组资料未加入/);
        } else {
            const complete = chat ? data.prompt.map(m => [m.role, m.name, m.content].filter(Boolean).join('\n')).join('\n\n')
                : data.prompt;
            assert.equal(complete, counted[0]);
            assert.match(r.messages.at(-1).text, /附加 2 项/);
        }
        r.watch.dispose();
    }
});

test('大段资料的计数失效时整组跳过，不截取、不部分附加、不绕过授权复核', async () => {
    for (const counter of [undefined, async () => { throw Error(); }, async () => NaN]) {
        const r = room(), data = { prompt: '保留这句正文' };
        let verified = 0;
        r.ctx.maxContext = 100000;
        r.ctx.getTokenCountAsync = counter;
        r.provide = () => ({
            reminders: [reminder, { id: 'trip', title: '行程', text: '长'.repeat(100001) }],
            assertActive() { verified++; },
        });
        r.start();
        await r.emit('GENERATE_AFTER_DATA', data, false);
        assert.equal(verified, 1);
        assert.equal(data.prompt, '保留这句正文');
        assert.match(r.messages.at(-1).text, /字节保守估算.*整组资料未加入/);
        r.watch.dispose();
    }
});

test('附加和替换仍合计限制 500 项，超过时拒绝整组', () => {
    const f = fixture();
    f.reminders = Array.from({ length: 498 }, (_, i) => ({ id: 'row-' + i, title: '字段', text: '字段内容-' + i }));
    assert.equal(composePrompt(f).appended, 498);
    f.reminders.push(reminder);
    assert.throws(() => composePrompt(f));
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
