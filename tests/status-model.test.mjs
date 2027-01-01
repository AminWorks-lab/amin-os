import assert from 'node:assert/strict';
import test from 'node:test';
import { targets, applyTarget, difference, references, reminders } from '../apps/status/model.js';
import { composePrompt } from '../host/prompts.js';
import { applyTemplate, importTemplate, exportTemplate, preferencesOf } from '../apps/status/templates.js';
import { buildPrompt, parseSuggestion, applySuggestions, resolveRules, selectedFields } from '../apps/status/suggestions.js';

test('正文许可默认关闭且只按字段 ID，联动写锁与手动引用相互独立', () => {
    const value = sample();
    for (const prefs of [undefined, null, {}, { remind: true }, { remind: 'a' },
        { remind: ['a', false] }, { remind: ['group', 'missing'] }, { locked: ['a'] }]) {
        assert.deepEqual(reminders(value, prefs), []);
    }
    const prefs = { remind: ['b', 'b', 'e', 'missing'], locked: ['b', 'e'] };
    const rows = reminders(value, prefs);
    assert.deepEqual(rows.map(row => row.id), ['b', 'e']);
    assert.match(rows[0].text, /行程.*已购票.*未勾选/u);
    assert.match(rows[1].text, /里程.*12.30 \/ 20/u);
    assert.doesNotMatch(JSON.stringify(rows), /车站|背包|余额/u);
    assert.deepEqual(targets(value, prefs).map(row => row.id), ['a', 'c', 'd']);
    assert.equal(references(value).length, 5);
    const restored = structuredClone(value);
    restored.groups[0].fields[1].id = 'other';
    assert.deepEqual(reminders(restored, prefs).map(row => row.id), ['e']);
    assert.deepEqual(reminders(value, { remind: [] }), []);
});

test('两项相同数字与正文中已有的数字仍能分开提供，未授权字段不进入真实提示合成器', () => {
    const value = sample();
    value.groups[0].fields.push({ id: 'x', type: 'number', name: '车费', value: '0' });
    const rows = reminders(value, { remind: ['x', 'c'] });
    const result = composePrompt({ prompt: '现在是 10 点。', ctx: { chat: [] }, reminders: rows });
    assert.equal(result.appended, 2);
    assert.match(result.prompt, /余额.*0.*车费.*0/su);
    assert.doesNotMatch(result.prompt, /背包|车站|已购票|里程/u);
});

function sample() {
    return { groups: [{ title: '行程', id: 'group', fields: [
        { id: 'a', type: 'text', name: '地点', value: '车站' },
        { id: 'b', type: 'boolean', name: '已购票', value: false },
        { id: 'c', type: 'number', name: '余额', value: '0' },
        { id: 'd', type: 'list', name: '物品', value: ['背包', ''] },
        { id: 'e', type: 'progress', name: '里程', value: { current: '12.30', max: '20' } },
    ] }] };
}

test('状态提议按稳定标识逐项改值，五种类型可读可改，写作仅取可读字段', () => {
    const value = sample();
    assert.deepEqual(targets(value).map(({ id, kind }) => [id, kind]), [
        ['a', 'text'], ['b', 'boolean'], ['c', 'number'], ['d', 'text'], ['e.current', 'number'], ['e.max', 'number'],
    ]);
    let next = value;
    const changes = ['月台', 'true', '-10.50', '["雨伞"]', '15', '16.00'];
    for (const [index, target] of targets(value).entries()) {
        const edit = { id: target.id, before: target.value, after: changes[index], by: 'assistant' };
        next = applyTarget(next, edit);
        assert.throws(() => applyTarget(next, edit), /原值/u);
    }
    assert.deepEqual(targets(next).map(t => t.value), changes);
    assert.deepEqual(references(next).map(t => t.text), ['月台', '已勾选', '-10.50', '雨伞', '15 / 16.00']);
    assert.deepEqual(value, sample());
});

test('锁定、伪造对象、越界、超精度、非法数组和过期提议不会更改原始数据', () => {
    const value = sample(), locked = { locked: ['b', 'e'] };
    assert.deepEqual(targets(value, locked).map(t => t.id), ['a', 'c', 'd']);
    for (const t of targets(value)) {
        const edit = { id: t.id, before: t.value, after: t.value };
        assert.throws(() => applyTarget(value, { ...edit, by: '\n' }), /改写者/u);
        assert.throws(() => applyTarget(value, { ...edit, after: false }), /字符串/u);
        assert.throws(() => applyTarget(value, { ...edit, id: '__proto__' }), /锁定/u);
        assert.throws(() => applyTarget(value, edit, { locked: [t.id.split('.')[0]] }), /锁定/u);
    }
    assert.throws(() => targets(value, { locked: 'bad' }), /锁定/u);
    const ambiguous = sample();
    ambiguous.groups[0].fields[2].id = 'e.current';
    assert.throws(() => targets(ambiguous, locked), /歧义/u);
    for (const [id, after] of [['b', '1'], ['c', '1e4'], ['d', 'abc'], ['d', '[5]'],
        ['e.max', '12.299999999999999999'], ['e.current', '-1'], ['e.max', '0']]) {
        assert.throws(() => applyTarget(value, { id, before: targets(value).find(t => t.id === id).value, after }));
    }
    assert.deepEqual(value, sample());
});

test('差值标示不经浮点转换，小数相减与大整数不丢失', () => {
    const field = value => ({ type: 'number', value });
    assert.equal(difference(field('9007199254740993.1'), field('9007199254740993.11')), '+0.01');
    assert.equal(difference(field('0.300'), field('-2')), '−2.3');
    assert.equal(difference(field('00'), field('0')), '格式已改');
    assert.equal(difference(field('1'), field('1')), '');
});

test('模板复制进另一聊天重建标识，补缺不动零值、关闭、已有引用，歧义须人工消解', () => {
    const current = sample(), source = sample();
    const fields = source.groups[0].fields;
    fields[1].value = true;
    fields[2].value = '100';
    fields.push({ id: 'new', name: '天气', type: 'text', value: '雨' });
    const template = importTemplate(exportTemplate({ name: '出行', data: source }));
    let i = 0;
    const id = () => 'id' + ++i;
    const filled = applyTemplate(current, template.data, 'fill', id);
    assert.deepEqual(filled.groups[0].fields.slice(0, 5), current.groups[0].fields);
    assert.deepEqual(filled.groups[0].fields.at(-1), { ...fields.at(-1), id: 'id1' });
    const replaced = applyTemplate(current, template.data, 'replace', id);
    assert.ok(replaced.groups[0].fields.every(item => item.id.startsWith('id')));
    fields[3].value.push('药品');
    assert.deepEqual(replaced.groups[0].fields[3].value, ['背包', '']);
    fields[0].name = fields[1].name;
    assert.throws(() => applyTemplate(current, source, 'fill', id), /重名/u);
    assert.throws(() => importTemplate('{"name":"旧版"}'), /二代/u);
    assert.throws(() => importTemplate('not json'), /JSON/u);
    assert.deepEqual(current, sample());
});

test('偏好快速更改按版本依次保存，冲突后不重写其他窗口的数据', async () => {
    const writes = [];
    const { save } = preferencesOf({
        read: () => ({ version: 8, value: { other: true } }),
        async write(snapshot, version) {
            writes.push({ snapshot, version });
            if (version === 9) throw Error('版本冲突');
            return { version: version + 1 };
        },
    });
    const one = save({ layout: 'compact' }), two = save({ folded: ['a'] });
    await one;
    await assert.rejects(two, /版本冲突/u);
    await assert.rejects(save({ folded: [] }), /重新打开/u);
    assert.deepEqual(writes.map(item => item.version), [8, 9]);
    assert.equal(writes[0].snapshot.folded.length, 0);
    assert.equal(writes[1].snapshot.other, true);
});

test('通用规则优先列出、角色专属按名称和模式匹配，仅选中内容进入提示词', () => {
    const base = { enabled: true, title: '规则', role: '阿甲', body: '{{user}}与{{char}}', mode: 'both' };
    const rules = [base, { ...base, role: '', body: '通用' }, { ...base, role: '其他' },
        { ...base, mode: 'create' }, { ...base, enabled: false }];
    assert.deepEqual(resolveRules(rules, 'update', '阿甲', '小乙').map(r => r.要求), ['通用', '小乙与阿甲']);
    const rows = selectedFields(sample(), new Set(['a', 'b']), ['b']);
    const prompt = buildPrompt({ rows, mode: 'update', role: '阿甲', user: '小乙', rules, instructions: '记录地点', sources: [] });
    assert.match(prompt, /车站/u);
    assert.doesNotMatch(prompt, /已购票|余额|背包/u);
    assert.throws(() => buildPrompt({ mode: 'update', rows: [] }), /勾选/u);
});

test('模型仅能提议已选字段，拒绝重复、非法类型、无理由变更和新增未知项', () => {
    const sampleValue = sample();
    const rows = selectedFields(sampleValue, new Set(['a']), []);
    const edit = { index: 1, value: '12', reason: '已买票', type: 'number' };
    const parse = (edits, allowType = true) => parseSuggestion(JSON.stringify({ edits }), { rows, mode: 'update', allowType });
    assert.throws(() => parse([edit], false), /改/u);
    for (const bad of [{ index: 2 }, { reason: '' }, { value: '1E+7' }, { type: 'unknown' }, { id: 'b' }]) {
        assert.throws(() => parse([{ ...edit, ...bad }]));
    }
    assert.throws(() => parse([edit, edit]), /重复/u);
    const plan = parse([edit]);
    assert.throws(() => applySuggestions(sampleValue, plan, ['a']), /锁定/u);
    const next = applySuggestions(sampleValue, plan, []);
    assert.equal(next.groups[0].fields[0].type, 'number');
    assert.deepEqual(next.groups[0].fields.slice(1), sampleValue.groups[0].fields.slice(1));
    assert.deepEqual(sampleValue, sample());
});
