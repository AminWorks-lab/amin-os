import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../apps/writing/index.js';
import { buildPrompt, parseCandidates, sources } from '../apps/writing/candidates.js';
import { readDraft, speechText, settingsOf, fillInput } from '../apps/writing/draft.js';

test('草稿兼容无文风记录，拒绝用空值覆盖未知格式', () => {
    assert.deepEqual(readDraft(null), { text: '', style: '', settings: settingsOf() });
    assert.deepEqual(readDraft({ text: '正文' }), { text: '正文', style: '', settings: settingsOf() });
    assert.throws(() => readDraft({ text: [] }), /无法读取/);
});

test('单次朗读仅取所选内容，空白选区不回退为全文', () => {
    const value = '前文😀 后文';
    assert.equal(speechText({ value, selectionStart: 2, selectionEnd: 4 }), '😀');
    assert.equal(speechText({ value, selectionStart: 2, selectionEnd: 2 }), value);
    assert.throws(() => speechText({ value, selectionStart: 4, selectionEnd: 5 }), /空白/);
});

test('自动朗读只发送已保存的正文，过期、取消和空白不外送', async () => {
    const handler = activate({store: {read: () => ({version: 2})}}).events['self.saved@1'];
    const task = new AbortController();
    const sent = [];
    const event = { version: 2, signal: task.signal, send: data => sent.push(data),
        value: { text: '正文', style: '不要朗读的文风' } };
    await handler({...event, version: 1});
    await handler({...event, value: {text: ' '}});
    await handler(event);
    task.abort();
    await handler(event);
    assert.deepEqual(sent, [{text: '正文'}]);
});

test('按请求构造写作素材，限制摘录字段，空草稿不能扩写', () => {
    const empty = buildPrompt({style: ''});
    assert.ok(empty.endsWith('{}'));
    const request = buildPrompt({ style: '简洁', draft: '出发', recent: [
        {name: '甲', text: '去哪里', isUser: false, extra: '隐私'},
    ]});
    assert.match(request, /出发/);
    assert.match(request, /去哪里/);
    assert.match(request, /简洁/);
    assert.doesNotMatch(request, /隐私/);
    assert.throws(() => buildPrompt({style: '', draft: ' '}), /扩写/);
});

test('模型文本只解析为候选列表，过滤重复、异常、超长项', () => {
    assert.deepEqual(parseCandidates('```json\n["甲"," 甲 ","乙","丙","丁"]\n```'), ['甲', '乙', '丙']);
    assert.deepEqual(parseCandidates('{"options":[{"text":"猫"},"狗",1,null]}'), ['猫', '狗']);
    assert.throws(() => parseCandidates('["仅一条","仅一条"]'));
    assert.throws(() => parseCandidates('{"text":"备注"}'));
    assert.throws(() => parseCandidates('x'.repeat(60001)));
});

test('旧方向迁入作者模式，数量与长度生效，角色主体和人称不会串入', () => {
    const settings = settingsOf({mode:'author', count:1, length:'short', perspective:'third',
        directions:'离开\n重逢', subject:'小李', recent:false, depth:4, fill:'append'});
    const saved = readDraft({text:'内容', style:'短句', settings});
    assert.deepEqual(saved.settings, settings);
    const prompt = buildPrompt({...saved, draft:'草稿', recent:[{text:'别附上这条'}]});
    assert.match(prompt, /作者视角/);
    assert.match(prompt, /1 条候选/);
    assert.match(prompt, /40 字/);
    assert.match(prompt, /离开|重逢/);
    assert.doesNotMatch(prompt, /第三人称|小李/);
    const reply = buildPrompt({ settings: { ...settings, mode: 'reply' } });
    assert.match(reply, /第三人称/);
    assert.match(reply, /小李/);
    assert.doesNotMatch(prompt, /别附上这条/);
    assert.deepEqual(parseCandidates('["甲","乙"]', 1), ['甲']);
    assert.deepEqual(settingsOf({count:500, depth:500}), settingsOf());
});

test('默认只读最近 8 条，楼层截止序号 0 也生效，取消勾选不读消息', () => {
    const calls = [];
    const host = {recent(...args) { calls.push(args); return [{name:'乙',text:'早',other:'不外送'}]; }};
    const floor = {index:0, assertActive() {}};
    assert.deepEqual(sources(host, floor, settingsOf()), [{name:'乙',text:'早',isUser:false}]);
    assert.deepEqual(sources(host, floor, settingsOf({recent:false})), []);
    sources(host, undefined, settingsOf({depth:4}));
    floor.assertActive = () => {throw new Error('楼层已变化');};
    assert.throws(() => sources(host, floor, settingsOf()), /楼层已变化/);
    assert.deepEqual(calls, [[8,0],[4,undefined]]);
});

test('连续改选以原输入为准，撤销受令牌保护，手改后先确认再重新建立撤销点', () => {
    let value = '已有内容', token = 0;
    const host = {
        input() { return {value, token}; },
        setInput(next, expected) {
            if (token !== expected) throw new Error('已修改');
            value = next;
            token++;
            return this.input();
        },
    };
    let undo = fillInput(host, '甲', 'append', null, assert.fail);
    undo = fillInput(host, '乙', 'append', undo, assert.fail);
    assert.equal(value, '已有内容\n乙');
    undo = fillInput(host, '丙', 'replace', undo, assert.fail);
    assert.equal(value, '丙');
    assert.equal(undo.original, '已有内容');
    host.setInput('手动输入', token);
    assert.throws(() => host.setInput(undo.original, undo.token), /已修改/);
    assert.equal(fillInput(host, '丁', 'replace', undo, () => false), undo);
    assert.equal(value, '手动输入');
    undo = fillInput(host, '丁', 'replace', undo, () => true);
    assert.equal(value, '丁');
    host.setInput(undo.original, undo.token);
    assert.equal(value, '手动输入');
});
