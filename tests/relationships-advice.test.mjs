import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/relationships/index.js';
import { proposal } from '../apps/relationships/advice.js';
import * as model from '../apps/relationships/model.js';
import { fixture, prefs, deferred } from './characters-dom.mjs';

const answer = { after: '愿意再次合作', reason: '提到共同创作', quote: '提出合著' };
const raw = JSON.stringify(answer);

function setup(options = {}) {
    const value = { ...model.empty(), nodes: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }],
        edges: [model.edge('x', 'a', 'b', '协作', '犹豫'), model.edge('y', 'b', 'a', '协作', '私有反向内容')] };
    const sent = [], messages = [{ name: '甲', text: '甲提出合著。' }, { name: '乙', text: '未选原文' }];
    const host = {
        recent(n) { assert.equal(n, 20); return messages; },
        async generate(prompt, { signal, assertActive, verify }) {
            signal.throwIfAborted();
            assertActive();
            await verify();
            sent.push(prompt);
            return raw;
        },
    };
    return { ...fixture('relationships', mountEditor, value, { host, ...options }), sent, messages };
}

test('模型须返回有据可查的原文、理由和建议，不能以补充资料伪造所选消息', () => {
    const input = ['甲提出合著。'];
    assert.deepEqual(proposal(raw, input), answer);
    for (const bad of ['普通文本', '[]', '{}', 'null', '{"after":"x"}', ...[
        { quote: '补充原文' }, { quote: ' ' }, { reason: '' }, { reason: '长'.repeat(2001) },
        { after: 7 }, { after: '' }, { after: '过'.repeat(16001) },
    ].map(patch => JSON.stringify({ ...answer, ...patch }))]) assert.throws(() => proposal(bad, input));
});

test('只发送选定消息和当次参考，采纳后保留证据并限制再分享，手写修改清除旧依据', async () => {
    let count = 0;
    const ui = setup({ references: { async pick({ signal }) {
        return {
            items: [{ title: '人物', text: '补充原文' }],
            assertActive() { signal.throwIfAborted(); },
            async verify() { signal.throwIfAborted(); count++; },
        };
    } } });
    await ui.click('suggest');
    assert.equal(ui.sent.length, 0);
    await ui.click('recent');
    await ui.click('pick');
    ui.fill('message-0', true);
    await ui.click('suggest');
    assert.equal(ui.sent.length, 1);
    assert.match(ui.sent[0], /甲提出合著/u);
    assert.match(ui.sent[0], /补充原文/u);
    assert.doesNotMatch(ui.sent[0], /未选原文|私有反向内容/u);
    assert.equal(ui.value.edges[0].attitude, '犹豫');
    assert.equal(ui.get('quote').textContent, answer.quote);
    await ui.click('cancel');
    assert.equal(ui.changes.length, 0);
    await ui.click('suggest');
    assert.doesNotMatch(ui.sent[1], /补充原文/u);
    await ui.click('apply');
    assert.ok(count >= 3);
    assert.equal(ui.value.edges[0].attitude, answer.after);
    assert.equal(ui.value.edges[1].attitude, '私有反向内容');
    assert.deepEqual(ui.value.edges[0].evidence, { quote: answer.quote, reason: answer.reason, field: 'attitude' });
    assert.doesNotMatch(JSON.stringify(model.references(ui.value)), /提出合著|共同创作/u);
    assert.deepEqual(model.reminders(ui.value, {}), []);
    ui.fill('notes', '新备注');
    assert.ok(ui.value.edges[0].evidence);
    ui.fill('edit-attitude', '手动');
    assert.equal(ui.value.edges[0].evidence, null);
});

test('来源、楼层或改写权限变化使待采纳结果失效', async () => {
    for (const mode of ['message', 'source', 'preferences']) {
        let active = true;
        const preferences = prefs();
        const ui = setup({ preferences, references: { async pick() {
            return { items: [{ title: '摘录', text: '选中' }], async verify() { if (!active) throw Error('过期'); } };
        } } });
        await ui.click('recent');
        ui.fill('message-0', true);
        await ui.click('pick');
        await ui.click('suggest');
        if (mode === 'message') ui.messages[0].text = '新候选';
        if (mode === 'source') active = false;
        if (mode === 'preferences') await preferences.write({ rules: [] }, 0);
        await ui.click('apply');
        assert.equal(ui.notices.at(-1).error, true);
        assert.equal(ui.value.edges[0].attitude, '犹豫');
        assert.equal(ui.changes.length, 0);
    }
});

test('数值建议只在采用时记录穿越，读取后不会重复，锁定不阻止手写', async () => {
    const preferences = prefs();
    const ui = setup({ preferences, host: { generate: () => JSON.stringify({ ...answer, after: '5' }) } });
    ui.fill('edit-strength', '1');
    ui.fill('limit', '5');
    ui.fill('message', '到达');
    await ui.click('add-rule');
    ui.fill('target', 'strength');
    ui.fill('context', '甲提出合著。');
    await ui.click('suggest');
    assert.match(ui.get('proposal').textContent, /将提醒.*到达/u);
    assert.equal(ui.value.alerts.length, 0);
    await ui.click('apply');
    assert.equal(ui.value.alerts.length, 1);
    assert.equal(ui.value.edges[0].strength, '5');
    ui.fill('locked', true);
    ui.fill('remind', true);
    await ui.click('save-settings');
    assert.equal(ui.value.alerts.length, 1);
    assert.equal(ui.find('suggest'), undefined);
    ui.fill('edit-attitude', '手写仍可');
    assert.deepEqual(model.reminders(ui.value, preferences.read().value).map(r => r.text), ['手写仍可']);
    ui.fill('select', 'y');
    assert.ok(ui.find('suggest'));
});

test('停等、切向、卸载和中途修改均取消旧建议，即使模型忽略中断', async () => {
    for (const mode of ['stop', 'switch', 'abort', 'edit', 'detach']) {
        const started = deferred(), wait = deferred();
        const ui = setup({ host: { generate(prompt, { signal }) { started.resolve(signal); return wait.promise; } } });
        ui.fill('context', '甲提出合著。');
        const pending = ui.click('suggest');
        const signal = await started.promise;
        if (mode === 'stop') await ui.click('stop');
        if (mode === 'switch') ui.fill('select', 'y');
        if (mode === 'abort') ui.controller.abort();
        if (mode === 'edit') ui.fill('context', '已改');
        if (mode === 'detach') ui.root.replaceChildren();
        if (mode !== 'detach') assert.equal(signal.aborted, true);
        wait.resolve(raw);
        await pending;
        assert.equal(ui.find('apply'), undefined);
        assert.equal(ui.value.edges[0].attitude, '犹豫');
        assert.equal(ui.changes.length, 0);
    }
});
