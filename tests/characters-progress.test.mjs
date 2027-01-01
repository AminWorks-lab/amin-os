import test from 'node:test';
import assert from 'node:assert/strict';
import * as cards from '../apps/characters/model.js';
import * as relations from '../apps/relationships/model.js';
import { emptyGraph, apply, locate, encode, decode, content } from '../services/progress/model.js';
import { sha256HexSync } from '../services/progress/digest.js';

const long = '字'.repeat(256);
const p = cards.person('person', '甲');
p.status = long;
p.identity = long.slice(1);
p.age = '约三十岁';
p.personality = long;
p.skills = long.repeat(2);
p.traits.push({ id: 'num', name: '数值', kind: 'number', value: '0' },
    { id: 'word', name: '档案', kind: 'text', value: long });
p.experiences.push({ id: 'event', when: '', text: long });
p.excerpts.push({ id: 'ref', title: '参考', text: long, origin: '' });
p.links = [{ target: 'source.current', name: '精力' }];
const group = relations.applyGeneration(relations.empty(), { ...relations.generationSpec().example, attitude: long }, { id: 'r' });
Object.assign(group.edges[0], { notes: long, strength: '0', evidence: { field: 'attitude', reason: long.repeat(2), quote: long } });
group.rules.push({ id: 'rule', edge: 'r', direction: 'up', limit: '1', message: '变化', enabled: true, repeat: true });

for (const [owner, model, value, slot, edit] of [
    ['amin.characters', cards, { people: [p] }, v => v.people[0].status, { id: 'status:person', before: long, after: long + '乙' }],
    ['amin.relationships', relations, group, v => v.edges[0].attitude, { id: 'strength:r', before: '0', after: '1' }],
]) test(owner + ' · 256 字首槽、去重、候选切换、提醒、撤回和其他聊天', () => {
    const models = new Map([[owner, { ...model, schema: 1 }]]);
    let graph = emptyGraph('chat');
    const base = [sha256HexSync('base')], a = [...base, sha256HexSync('a')], b = [...base, sha256HexSync('b')];
    function write(path, command) {
        graph = apply(graph, path, owner, models, { ...command, head: locate(graph, path).head });
        const { raw, meta } = encode(graph, 'chat', models);
        graph = decode('chat', meta, raw, models);
    }
    const read = path => content(graph, locate(graph, path).head, owner, model);
    write(base, { type: 'edit', value });
    assert.equal(slot(graph.values[0].value), 0);
    assert.deepEqual(graph.texts.map(t => t.text), [long, long.repeat(2)]);
    assert.deepEqual(read(base), value);
    const next = model.applyTarget(value, edit);
    write(a, { type: 'edit', value: next });
    assert.deepEqual(read(a), next);
    if (next.alerts) assert.equal(read(a).alerts.length, 1);
    assert.deepEqual(read(b), value);
    write(a, { type: 'undo' });
    assert.deepEqual(read(a), value);
    assert.deepEqual(read(b), value);
    assert.deepEqual(content(emptyGraph('other'), -1, owner, model), model.empty());
});
