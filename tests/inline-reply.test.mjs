import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { watchTavern } from '../host/tavern.js';

const nonce = '0123456789abcdef'.repeat(2);
const ticket = { nonce, rule: 'rule', stamp: 'stamp', base: 'base', fingerprint: 'fingerprint', parent: 'turn' };
const body = '   原文\r\n【不改】\n  ';
const output = '{ "events" : [\n  {"quote":"【不改】"}\n] }';
const marker = '<!--AMINOS:' + nonce;
const full = body + '\n' + marker + '\n' + output + '\n-->';
const answer = mes => ({ mes, swipes: [mes], swipe_id: 0, name: '角色', extra: { keep: true } });

function room(t, chat = [{ mes: '用户发言', is_user: true }]) {
    const bus = new EventEmitter(), finished = [];
    const events = ['GENERATION_STARTED', 'GENERATION_STOPPED', 'GENERATION_ENDED', 'CHAT_CHANGED',
        'MESSAGE_RECEIVED', 'MESSAGE_SWIPED', 'MESSAGE_EDITED', 'MESSAGE_UPDATED', 'MESSAGE_SENT',
        'MESSAGE_SWIPE_DELETED', 'MESSAGE_DELETED'];
    const ctx = { eventSource: bus, eventTypes: Object.fromEntries(events.map(e => [e, e])), chat,
        user: { handle: 'sim' }, chatId: 'chat', characterId: 0, characters: [{ avatar: 'synthetic' }],
        chatMetadata: { integrity: 'session' }, saveChat() { assert.fail('不得自行保存'); } };
    let scope;
    const watcher = watchTavern(() => ctx, next => {
        scope = next;
        if (scope?.completed) finished.push(scope);
        else assert.equal(scope?.inlineResult, undefined);
    }, { interval: 0 });
    t.after(() => watcher.dispose());
    watcher.start();
    return { ctx, chat, finished, get scope() { return scope; },
        emit: (...args) => bus.emit(...args),
        start(type = 'normal', opts = {}, dry = false) { bus.emit('GENERATION_STARTED', type, opts, dry); },
        arm(value = ticket) { assert.equal(scope.armInline(value), true); },
        receive(type, index = chat.length - 1) { bus.emit('MESSAGE_RECEIVED', index, type); },
        end() { bus.emit('GENERATION_ENDED', chat.length); },
        result(expected = output) {
            assert.equal(finished.length, 1);
            assert.deepEqual(finished[0].inlineResult, { ticket, output: expected });
            finished[0].assertCompleted();
        } };
}

test('同次联动 · 仅当前作用域可登记一次，末楼正文、当前槽和元数据按原样保留', t => {
    const h = room(t), initial = h.scope;
    assert.equal(initial.armInline(ticket), false);
    h.start();
    const earlier = h.scope;
    h.chat.push({ is_user: true, mes: '本轮' });
    h.emit('MESSAGE_SENT', 1);
    assert.equal(earlier.armInline(ticket), false);
    const copy = { ...ticket };
    h.arm(copy);
    copy.nonce = 'b'.repeat(32);
    assert.equal(h.scope.armInline(copy), false);
    const row = answer(full);
    row.swipes.push('另一个候选');
    row.swipe_info = [{ extra: { keep: 1 } }, { extra: { keep: 2 } }];
    const expected = structuredClone(row);
    expected.mes = expected.swipes[0] = body;
    h.chat.push(row);
    h.receive(); // Preview does not pass a generation type.
    assert.deepEqual(row, expected);
    assert.equal(h.finished.length, 0);
    assert.equal(h.scope.armInline(ticket), false);
    h.end();
    h.end();
    h.result();
    row.swipe_id = 1;
    assert.throws(h.finished[0].assertCompleted, { code: 'EXPIRED' });
});

test('同次联动 · 单行标记或 CRLF 多行标记，保留 JSON 内部原有格式', t => {
    for (const [line, space, trailing] of [['\n', ' ', ''], ['\r\n', '\r\n', ''], ['\n', '\n', '\n'], ['\r\n', ' ', ' \t\r\n']]) {
        const h = room(t);
        h.start();
        h.arm();
        const json = '{ "events": [] }';
        const row = { mes: body + line + marker + space + json + space + '-->' + trailing };
        h.chat.push(row);
        h.receive('normal');
        assert.deepEqual(row, { mes: body });
        row.swipes = [row.mes];
        row.swipe_id = 0;
        h.end();
        h.result(json);
    }
});

test('同次联动 · 缺失、错位、重复、错码、非完整事件对象和只有标记的文本一字不改，完成回执阻止再次请求', t => {
    for (const mes of ['普通回复', full + '\n还有一行', full + '正文', full + full,
        full.replace(nonce, 'b'.repeat(32)), full.replace(nonce, nonce.toUpperCase()),
        full.replace(body + '\n', ''), full.replace(body, '  '), full.slice(0, -1), full.replace('\n<!--', '<!--'),
        full.replace(output, '{broken}'), full.replace(output, '{"events":{}}'), full.replace(output, '{"events":[],"x":1}'),
        full.replace(output, '{"events":[],"events":[]}'),
        full.replace(output, '{"events":["-->"]}'), full.replace(marker + '\n', marker)]) {
        const h = room(t);
        h.start();
        h.arm();
        h.chat.push(answer(mes));
        h.receive('normal');
        h.end();
        h.result(null);
        assert.deepEqual(h.chat.at(-1), answer(mes));
    }
});

test('同次联动 · 收件与结束之间更换上文、旧候选、身份、内容或中止时不发布结果', t => {
    for (const change of ['parent', 'slot', 'swipe', 'role', 'text', 'stop', 'duplicate']) {
        const h = room(t);
        h.start();
        h.arm();
        const row = answer(full);
        h.chat.push(row);
        h.receive();
        assert.equal(row.mes, body);
        if (change === 'parent') h.chat[0].mes = '不同前文';
        if (change === 'slot') row.swipes[0] = '不同候选';
        if (change === 'swipe') row.swipe_id = 1;
        if (change === 'role') row.is_user = true;
        if (change === 'text') row.mes = '新消息';
        if (change === 'stop') h.emit('GENERATION_STOPPED');
        if (change === 'duplicate') h.receive();
        h.end();
        assert.equal(h.finished.length, 0, change);
    }
});

test('同次联动 · 新 swipe 支持宿主预留空槽、延后同步或已填槽，不改已有候选', t => {
    for (const phase of ['before', 'after', 'filled']) {
        const row = answer('第一条');
        row.swipes.push('第二条');
        row.swipe_id = 2;
        if (phase === 'before') row.swipes.length++;
        const h = room(t, [row]);
        h.start('swipe');
        h.arm();
        row.mes = full;
        if (phase === 'after') row.swipes.length++;
        if (phase === 'filled') row.swipes.push(full);
        h.emit('MESSAGE_SWIPED', 0);
        h.receive('swipe');
        assert.equal(row.mes, body);
        assert.deepEqual(row.swipes.slice(0, 2), ['第一条', '第二条']);
        if (phase !== 'filled') assert.equal(Object.hasOwn(row.swipes, 2), false);
        else assert.equal(row.swipes[2], body);
        row.swipes[2] = row.mes;
        h.end();
        h.result();
    }
});

test('同次联动 · 重新生成可能先删除原回复或稍后替换，非流式收到 normal 仍认原请求', t => {
    for (const early of [false, true]) {
        const old = answer('以前的回复');
        const h = room(t, [{ mes: '前文', is_user: true }, old]);
        h.start('regenerate');
        if (early) { h.chat.pop(); h.emit('MESSAGE_DELETED', 1); }
        h.arm();
        h.chat[1] = answer(full);
        h.receive(early ? 'normal' : 'regenerate');
        h.end();
        h.result();
        assert.deepEqual(old, answer('以前的回复'));
        assert.deepEqual(h.chat[1], answer(body));
    }
});

test('同次联动 · 不认旧候选、旧正文、新旧槽冲突、只读属性或错误的接收事件', t => {
    for (const scenario of ['old', 'overwrite', 'replay', 'different', 'frozen', 'type', 'history', 'user', 'system', 'moved']) {
        const old = answer('之前');
        old.swipes.push(full);
        const h = room(t, [old]);
        const swipe = ['old', 'overwrite', 'replay'].includes(scenario);
        h.start(swipe ? 'swipe' : 'normal');
        h.arm();
        const row = swipe ? old : answer(full);
        if (swipe) {
            row.swipe_id = scenario === 'old' ? 1 : scenario === 'overwrite' ? 0 : 2;
            row.mes = row.swipes[row.swipe_id] = scenario === 'old' ? full :
                full.replace(body, scenario === 'overwrite' ? '换掉旧槽' : '之前');
        } else {
            if (scenario === 'different') row.swipes[0] = '不一致';
            if (scenario === 'frozen') Object.freeze(row.swipes);
            if (scenario === 'user') row.is_user = true;
            if (scenario === 'system') row.is_system = true;
            if (scenario === 'moved') old.mes = '已经变化';
            h.chat.push(row);
            if (scenario === 'history') h.chat.push(answer('末楼'));
        }
        const original = structuredClone(h.chat);
        h.receive(swipe ? 'swipe' : scenario === 'type' ? 'continue' : 'normal', swipe ? 0 : 1);
        h.end();
        assert.deepEqual(h.chat, original, scenario);
        assert.ok(!h.finished.some(s => s.inlineResult?.output), scenario);
    }
});

test('同次联动 · 只认本次自然结束的流，结束与收件之间停止、出错、切聊、换行或过期都不清理', t => {
    for (const scenario of ['ok', 'abort', 'error', 'stop', 'chat', 'replace', 'processor', 'edit', 'late']) {
        const h = room(t);
        const stream = h.ctx.streamingProcessor = { isFinished: false, isStopped: false, abortController: new AbortController() };
        h.start();
        h.arm();
        h.chat.push(answer(full));
        stream.isFinished = true;
        if (scenario === 'error') stream.isStopped = true;
        h.end();
        if (scenario === 'abort') stream.abortController.abort();
        if (scenario === 'stop') h.emit('GENERATION_STOPPED');
        if (scenario === 'chat') h.emit('CHAT_CHANGED', h.ctx.chatId);
        if (scenario === 'replace') h.chat[1] = answer(full);
        if (scenario === 'processor') h.ctx.streamingProcessor = { ...stream };
        if (scenario === 'edit') h.emit('MESSAGE_EDITED', 1);
        const now = Date.now;
        try {
            if (scenario === 'late') Date.now = () => now() + 6000;
            h.receive('normal');
        } finally { Date.now = now; }
        assert.deepEqual(h.chat[1], answer(scenario === 'ok' ? body : full), scenario);
        if (scenario === 'ok') h.result();
        else assert.equal(h.finished.length, 0, scenario);
    }
});

test('同次联动 · 流式重生成和新增候选仅在当前槽同步后提取，五字段票据原样返回', t => {
    const { parent, ...short } = ticket;
    for (const type of ['regenerate', 'swipe']) {
        for (const synced of [true, false]) {
            const h = room(t, [{ mes: '用户', is_user: true }, answer('历史')]);
            h.start(type);
            h.arm(short);
            const row = type === 'swipe' ? h.chat[1] : (h.chat[1] = answer(full));
            row.mes = full;
            row.swipe_id = type === 'swipe' ? 1 : 0;
            row.swipes[row.swipe_id] = synced ? full : '';
            h.ctx.streamingProcessor = { isFinished: true, isStopped: false, abortController: new AbortController() };
            h.end();
            h.receive(type);
            assert.equal(row.mes, synced ? body : full);
            assert.deepEqual(h.finished[0].inlineResult, { ticket: short, output: synced ? output : null });
            if (type === 'swipe') assert.equal(row.swipes[0], '历史');
        }
    }
});

test('同次联动 · 未登记、无效票据、静默、预演、续写、取消和跨聊天不触碰正文', t => {
    for (const [type, options, dry] of [['quiet'], ['normal', {}, true], ['normal', { quiet_prompt: 'quiet' }],
        ['normal', { quietToLoud: true }], ['continue'], ['impersonate']]) {
        const h = room(t);
        h.start(type, options, dry);
        assert.equal(h.scope.armInline(ticket), false);
        h.chat.push(answer(full));
        h.receive(type);
        h.end();
        assert.deepEqual(h.chat[1], answer(full));
        assert.equal(h.finished.length, 0);
    }
    for (const mode of ['none', 'bad', 'aborted', 'stop', 'chat', 'silent', 'overlap', 'quiet']) {
        const h = room(t);
        const control = new AbortController();
        h.start('normal', { signal: control.signal });
        if (mode === 'bad') {
            for (const invalid of [null, { ...ticket, nonce: 'x' }, { ...ticket, nonce: nonce.toUpperCase() },
                { ...ticket, stamp: 2 }, { ...ticket, parent: false }, { get nonce() { throw Error(); } }]) {
                assert.equal(h.scope.armInline(invalid), false);
            }
        } else if (mode !== 'none') h.arm();
        if (mode === 'stop') h.emit('GENERATION_STOPPED');
        if (mode === 'aborted') control.abort();
        if (mode === 'chat' || mode === 'silent') h.ctx.chatId = 'other';
        if (mode === 'chat') h.emit('CHAT_CHANGED', 'other');
        if (mode === 'overlap') h.start();
        if (mode === 'quiet') h.start('quiet');
        h.chat.push(answer(full));
        h.receive();
        h.end();
        assert.deepEqual(h.chat[1], answer(full), mode);
        assert.ok(h.finished.every(scope => !scope.inlineResult), mode);
    }
});
