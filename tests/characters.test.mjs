import test from 'node:test';
import assert from 'node:assert/strict';
import * as cards from '../apps/characters/model.js';
import { mountEditor } from '../apps/characters/index.js';
import { deferred, fixture, prefs } from './characters-dom.mjs';

const sample = () => ({ people: [{ ...cards.person('a', '温岚'), status: '在家', identity: '乐手',
    traits: [{ id: 'z', name: '年资', kind: 'number', value: '2.50' }],
    excerpts: [{ id: 's', title: '旧摘录', origin: '', text: '仅供本地查看' }] }] });
const mount = (value = sample(), options) => fixture('characters', mountEditor, value, options);

test('人物年龄与性格可选手写、历史展示、生成、授权分享及单独建议', async () => {
    const v = sample();
    delete v.people[0].age;
    delete v.people[0].personality;
    assert.equal(cards.validate(v), true);
    assert.deepEqual(cards.mapText(v, s => s), v);
    assert.equal(cards.targets(v).find(t => t.id === 'age:a').value, '');
    const sent = [];
    const ui = mount(v, { host: { async generate(prompt) {
        sent.push(prompt);
        return JSON.stringify({ after: '沉稳', reason: '行为表现' });
    } } });
    ui.fill('age', '约二十岁');
    ui.fill('personality', '冷静');
    assert.match(cards.describe(ui.value), /年龄　约二十岁/u);
    assert.match(cards.references(ui.value)[0].text, /性格　冷静/u);
    ui.fill('target', 'personality');
    await ui.click('suggest');
    assert.match(sent[0], /性格.*冷静/u);
    assert.doesNotMatch(sent[0], /约二十岁/u);
    await ui.click('apply');
    const historical = mount(ui.changes.at(-1), { readOnly: true });
    assert.equal(historical.get('age').textContent, '约二十岁');
    assert.equal(historical.get('personality').textContent, '沉稳');
    const data = cards.generationSpec().example;
    const added = cards.applyGeneration(cards.empty(), data, { id: 'n' });
    assert.ok(data.age && data.personality);
    assert.equal(added.people[0].age, data.age);
    assert.equal(added.people[0].personality, data.personality);
    for (const patch of [{ age: 42 }, { age: '一\n二' }, { age: '长'.repeat(161) }, { personality: false }]) {
        assert.throws(() => cards.applyGeneration(cards.empty(), { ...data, ...patch }, { id: 'n' }));
    }
});

test('人物档案允许重名与零，拒绝冒充标识、类型混淆和非法数字', () => {
    const v = sample();
    v.people.push(cards.person('b', '温岚'));
    assert.equal(cards.validate(v), true);
    assert.match(cards.summary(v), /2 人/u);
    assert.match(cards.describe(v), /仅供本地查看/u);
    assert.doesNotMatch(JSON.stringify(cards.references(v)), /仅供本地查看/u);
    assert.deepEqual(cards.references(v).map(x => x.id), ['a', 'b']);
    const change = { id: 'trait:z', before: '2.50', after: '0' };
    const next = cards.applyTarget(v, change, {});
    assert.equal(next.people[0].traits[0].value, '0');
    assert.equal(v.people[0].traits[0].value, '2.50');
    for (const after of [false, 'NaN', '2e2', '', '0x12', '9'.repeat(81)]) {
        assert.throws(() => cards.applyTarget(v, { ...change, after }));
    }
    assert.throws(() => cards.applyTarget(next, change), /原值/u);
    assert.throws(() => cards.applyTarget(v, { id: 'name:a', before: '温岚', after: '同名' }));
    for (const patch of [{ id: 's' }, { lead: 0 }, { status: null }, { name: ' ' }, { links: null }, { owner: 'x' }]) {
        const invalid = structuredClone(v);
        Object.assign(invalid.people[1], patch);
        assert.throws(() => cards.validate(invalid));
    }
});

test('正文提醒单独授权，锁定和指定改写者独立于进度，生成不能新增权限或覆盖', () => {
    const v = sample();
    const p = { rules: [{ id: 'a', locked: false, remind: true, writer: '小许' }] };
    assert.deepEqual(cards.reminders(v, null), []);
    assert.deepEqual(cards.reminders(v, p), [{ id: 'a', title: '温岚', text: '在家' }]);
    assert.deepEqual(cards.targets(v, p).filter(t => t.kind === 'number').map(t => t.id), ['trait:z']);
    const edit = { id: 'status:a', before: '在家', after: '外出' };
    assert.throws(() => cards.applyTarget(v, edit, p), /改写者/u);
    assert.equal(cards.applyTarget(v, { ...edit, by: '小许' }, p).people[0].status, '外出');
    p.rules[0].locked = true;
    assert.deepEqual(cards.targets(v, p), []);
    assert.throws(() => cards.applyTarget(v, { ...edit, by: '小许' }, p), /锁定/u);
    assert.throws(() => cards.targets(v, { rules: [...p.rules, ...p.rules] }));
    const data = cards.generationSpec(v).example;
    const next = cards.applyGeneration(v, data, { id: 'new', source: [] });
    assert.deepEqual(next.people[0], v.people[0]);
    assert.equal(next.people[1].lead, false);
    assert.equal(v.people.length, 1);
    assert.throws(() => cards.applyGeneration(next, data, { id: 'again' }), /同名/u);
    for (const patch of [{ id: 'x' }, { links: [] }, { lead: true }, { status: 9 }, { remind: true }]) {
        assert.throws(() => cards.applyGeneration(v, { ...data, ...patch }, { id: 'other' }));
    }
    assert.throws(() => cards.applyGeneration(v, data, { id: 'q', mode: 'update' }));
});

test('手写档案、穿戴、经历、自定属性、同名切换、删除均独立工作', async () => {
    const ui = mount(cards.empty());
    await ui.click('add');
    ui.fill('name', '同名');
    ui.fill('lead', true);
    for (const field of Object.keys(cards.fields)) ui.fill(field, '填写 ' + field);
    await ui.click('add-traits');
    ui.fill('traits-0', '精力');
    ui.fill('kind-0', 'number');
    ui.fill('value-0', '0');
    await ui.click('add-experiences');
    ui.fill('when-0', '昨天');
    ui.fill('experiences-0', '雨中抵达');
    const first = structuredClone(ui.value.people[0]);
    assert.equal(cards.validate(ui.value), true);
    assert.match(cards.describe(ui.value), /昨天.*雨中抵达/u);
    assert.equal(first.lead, true);
    assert.equal(first.wear, '填写 wear');
    await ui.click('add');
    ui.fill('name', '同名');
    assert.notEqual(ui.value.people[1].id, first.id);
    ui.fill('select', first.id);
    assert.equal(ui.get('value-0').value, '0');
    await ui.click('remove-traits-0');
    await ui.click('delete');
    assert.equal(ui.value.people.length, 1);
    assert.deepEqual(ui.changes.at(-1), ui.value);
    assert.equal(ui.confirmations.length, 2);
    assert.equal(ui.find('suggest'), undefined);
    ui.dispose();
    assert.equal(ui.root.children.length, 0);
});

test('查看和跳转不复制内容，勾选后再次确认才落入草稿，同名不误合并', async () => {
    const opened = [];
    const references = { async pick({ signal }) {
        return { items: [{ owner: 'amin.inventory', title: '衣物', text: '<b>风衣</b>' }],
            assertActive: () => signal.throwIfAborted(), async verify() { signal.throwIfAborted(); },
            open(owner) { opened.push(owner); } };
    } };
    const ui = mount(sample(), { references });
    await ui.click('browse');
    assert.equal(ui.get('view-0').textContent, '<b>风衣</b>');
    await ui.click('source-0');
    assert.deepEqual(opened, ['amin.inventory']);
    assert.equal(ui.changes.length, 0);
    await ui.click('pick');
    await ui.click('pick');
    assert.equal(ui.confirmations.length, 2);
    assert.equal(ui.value.people[0].excerpts.length, 3);
    assert.equal(ui.get('excerpt-1').textContent, '<b>风衣</b>');
    await ui.click('remove-excerpt-2');
    assert.equal(ui.value.people[0].excerpts.length, 2);
    const canceled = mount(sample(), { references, confirm: () => false });
    await canceled.click('pick');
    assert.equal(canceled.changes.length, 0);
});

test('摘录等待期间切换、陈旧来源和迟到的删除确认均不写入', async () => {
    const items = [{ title: '资料', text: '临时' }];
    const check = deferred();
    const ui = mount(sample(), { references: { pick: async () => ({ items, verify: () => check.promise }) } });
    const pending = ui.click('pick');
    await Promise.resolve();
    ui.controller.abort();
    check.resolve();
    await pending;
    assert.deepEqual(ui.value, sample());
    const expired = mount(sample(), { references: { pick: async () => ({ items, verify() { throw Error('来源已变化'); } }) } });
    await expired.click('pick');
    assert.match(expired.last(), /来源已变化/u);
    assert.deepEqual(expired.value, sample());
    const answer = deferred();
    const other = mount(sample(), { confirm: () => answer.promise });
    const removing = other.click('delete');
    other.fill('name', '手写');
    answer.resolve(true);
    await removing;
    assert.equal(other.value.people[0].name, '手写');
});

test('单独 AI 最小参考、显式采纳、改写许可和临时上下文失效', async () => {
    const sent = [], preferences = prefs(), recent = [{ name: '甲', text: '演出' }];
    const host = { recent(n) { assert.equal(n, 4); return recent; },
        async generate(text, { assertActive }) {
            assertActive();
            sent.push(text);
            return JSON.stringify({ after: '上台', reason: '用户要求' });
        } };
    const ui = mount(sample(), { host, preferences });
    await ui.click('suggest');
    assert.doesNotMatch(sent[0], /演出|乐手|仅供本地查看/u);
    assert.equal(ui.get('suggestion').textContent, '上台');
    assert.deepEqual(ui.value, sample());
    await ui.click('cancel');
    ui.fill('recent', true);
    await ui.click('suggest');
    assert.match(sent[1], /演出/u);
    recent[0].text = '散场';
    await ui.click('apply');
    assert.deepEqual(ui.value, sample());
    await ui.click('suggest');
    await ui.click('apply');
    assert.equal(ui.value.people[0].status, '上台');
    ui.fill('remind', true);
    ui.fill('locked', true);
    await ui.click('save-settings');
    assert.equal(cards.reminders(ui.value, preferences.read().value).length, 1);
    assert.equal(ui.find('suggest'), undefined);
    assert.equal(ui.changes.length, 1);
    ui.fill('status', '仍可手写');
    assert.equal(ui.value.people[0].status, '仍可手写');
});

test('只读、中断、视图过期和未识别的返回值均不应用建议', async () => {
    for (const mode of ['stop', 'abort', 'edit', 'readonly', 'expire', 'malformed']) {
        let valid = true;
        const wait = deferred();
        const host = { generate: () => wait.promise };
        const ui = mount(sample(), { readOnly: mode === 'readonly', host, preferences: prefs(),
            assertActive() { if (!valid) throw Error('已切换'); } });
        if (mode === 'readonly') {
            for (const id of ['add', 'delete', 'pick', 'suggest', 'save-settings']) assert.equal(ui.find(id), undefined);
            assert.equal(ui.get('status').oninput, undefined);
            continue;
        }
        const pending = ui.click('suggest');
        if (mode === 'abort') ui.controller.abort();
        if (mode === 'stop') await ui.click('stop');
        if (mode === 'edit') ui.fill('status', '手动');
        if (mode === 'expire') valid = false;
        wait.resolve(mode === 'malformed' ? '{}' : JSON.stringify({ after: '覆盖', reason: '迟到' }));
        await pending;
        assert.equal(ui.find('apply'), undefined);
        assert.equal(ui.value.people[0].status, mode === 'edit' ? '手动' : '在家');
    }
});
