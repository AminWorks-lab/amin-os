import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, parseFormula, percentile } from '../apps/dice/engine.js';
import { empty, validate, makeRoll, replay, blocks, describe, summary, mapText, references, loadPresets,
    savePreset, receipt } from '../apps/dice/model.js';
import { exact, append, undoAppend, checkMessage } from '../apps/dice/draft.js';
import { createInputAccess } from '../host/tavern.js';
import { emptyGraph, apply, content, locate, encode, decode } from '../services/progress/model.js';
import * as dice from '../apps/dice/model.js';

function sample() {
    const value = empty();
    value.rolls.push(makeRoll(value, { label: '出发', formula: '2d6kh1+3', batch: 2 }, 'sample', () => 4, 12));
    return value;
}

test('骰子模型直接拒绝歧义数字、模板内容与超限输入，错误配置不消耗随机数', () => {
    let calls = 0;
    for (const config of [{ mode: 'coc', skill: true }, { mode: 'dnd', modifier: ' ' },
        { mode: 'dnd', dc: '1e3' }, { batch: 30 }, { formula: '1 2d6' }, { label: '<% code %>' },
        { label: '{{roll::123}}' }, { formula: Array(17).fill('d1000000').join('+') }]) {
        assert.throws(() => makeRoll(empty(), config, 'id', () => ++calls));
    }
    assert.equal(calls, 0);
    assert.equal(parseFormula('d6 + d6').formula, '1d6+1d6');
    assert.equal(percentile('0','0'), 100);
    assert.equal(percentile('1','2'), 12);
});

test('固定记录只保留规则和真实骰面，回放、导出、详情与引用均不请求新骰点', () => {
    const value = empty();
    let count = 0;
    for (const config of [{ formula:'4d6kh3+1d6-1', batch: 2 }, { mode:'dnd', advantage:'disadvantage' },
        { mode:'coc', bonus:2 }]) {
        value.rolls.push(makeRoll(value, config, 'roll-' + count, n => { count++; return n; }, 1));
    }
    const before = structuredClone(value);
    for (let i = 0; i < 10; i++) {
        assert.ok(validate(value));
        assert.deepEqual(blocks(value), blocks(JSON.parse(JSON.stringify(value))));
        assert.equal(replay(value.rolls[0]).results[0].total, 23);
        assert.equal(replay(value.rolls[2]).results[0].total, 99);
        assert.match(summary(value), /3 批/);
        assert.match(describe(value), /舍弃.*D20.*D100/s);
        assert.deepEqual(mapText(value, () => '伪造'), value);
        assert.deepEqual(references(value).map(v => v.text), blocks(value).map(v => v.text));
    }
    assert.deepEqual(value, before);
    assert.equal(count, 16);
});

test('拒绝被删改的字段、多余骰面、编号冲突、越界骰点与无来源的行动', () => {
    for (const mutate of [
        v => v.rolls[0].faces.push(4), v => v.rolls[0].faces.pop(), v => v.rolls[0].faces[0] = 7,
        v => v.rolls[0].faces[0] = '2', v => v.rolls[0].settings.mode = 'unknown',
        v => delete v.rolls[0].settings.batch, v => v.rolls[0].unregistered = 1,
        v => v.rolls.push(v.rolls[0]), v => v.links.push({ id:'missing', floor:1, candidate:'1', revision:'A' }),
        v => v.actions.push({ id:'action', name:'购买', lines:['-1'], createdAt:1, rollId:'unknown' }),
    ]) {
        const value = sample();
        mutate(value);
        assert.throws(() => validate(value));
    }
    assert.throws(() => makeRoll(sample(), {}, 'sample', () => assert.fail('不应重掷')), /重复/);
});

test('预设与进度分离，装载只填设置，重名、不完整与未知版本不能覆盖原设置', () => {
    const state = sample();
    const prefs = savePreset([], '搭车', { mode:'dnd', modifier:2, dc:8 }, () => 'train');
    assert.deepEqual(prefs[0].settings, normalizeConfig({ mode:'dnd', modifier:2, dc:8 }));
    const copied = loadPresets({ presets:prefs });
    copied[0].settings.dc = 5;
    assert.equal(prefs[0].settings.dc, 8);
    assert.throws(() => savePreset(prefs, ' 搭车 ', {}, () => 'other'), /重名|同名/);
    assert.throws(() => loadPresets({ presets:prefs, old:true }));
    assert.throws(() => loadPresets({ presets:[{...prefs[0], settings:{}}] }));
    assert.deepEqual(loadPresets(null), []);
    assert.deepEqual(state, sample());
});

test('只追加登记的整块结果，保留原文与时序，撤销校验输入框实例、归属和人工编辑', () => {
    let active = true;
    let node = { value:'正文', isConnected:true, ownerDocument:{ defaultView:{ Event } }, dispatchEvent(){} };
    const host = createInputAccess({ getNode: () => node, assertActive: () => { if (!active) throw Error('已离开'); } });
    const a = blocks(sample())[0].text;
    const b = a.replace('sample','other');
    const edit = append(host,[a,b]);
    assert.equal(node.value, '正文\n' + a + '\n\n' + b);
    assert.throws(() => append(host,[a]), /已有/);
    assert.throws(() => append(host,['【已结算 · 出发】\n' + a + '\n请勿重复结算。'], [a]), /已有/);
    undoAppend(host,edit);
    assert.equal(node.value, '正文');
    const manual = append(host,[a]);
    node.value = '手改';
    assert.throws(() => undoAppend(host,manual), /已改动/);
    assert.equal(node.value, '手改');
    const replaced = append(host,[b]);
    node = { ...node };
    assert.throws(() => undoAppend(host,replaced), { code:'INPUT_CHANGED' });
    active = false;
    assert.throws(() => append(host,[a]), /已离开/);
    assert.throws(() => undoAppend(host,replaced), /已离开/);
    assert.throws(() => append(host,['{{run::text}}']), /模板/);
});

test('楼层关联必须匹配本人、完整正文、原候选、楼号和版本，多个相同来源不猜', () => {
    const roll = sample().rolls[0], text = replay(roll).text;
    const row = { floor:2, candidate:'0', revision:'ABC', isUser:true, text:'正文\n' + text };
    const match = checkMessage(roll, text, [row]);
    assert.equal(match.state,'available');
    assert.equal(checkMessage(roll,text,[row,row]).state,'ambiguous');
    assert.equal(checkMessage(roll,text,[row],match.link).state,'linked');
    assert.ok(exact(row.text.replaceAll('\n','\r\n'),text));
    for (const changed of [{ floor:3 }, { candidate:'1' }, { revision:'D' }, { isUser:false },
        { text:'改' + text }, { text:text + '0' }, { text:text.slice(0,-1) }]) {
        assert.equal(checkMessage(roll,text,[{ ...row,...changed }],match.link).state, 'mismatch');
    }
    assert.equal(checkMessage(roll,text,[],match.link).state,'mismatch');
    assert.doesNotMatch(JSON.stringify(match.link), /正文/);
});

test('行动与骰点一起按候选保存，多次切换、读档、撤销均不改点，不补领旧奖励', () => {
    const id = 'amin.dice', key = 'A';
    const models = new Map([[id, { ...dice, schema:1 }]]);
    const a = ['a'.repeat(64)], b = ['b'.repeat(64)];
    let graph = emptyGraph(key);
    const change = (path, command) => {
        graph = apply(graph,path,id,models,{ ...command,head:locate(graph,path).head });
        const { meta,raw } = encode(graph,key,models);
        graph = decode(key,meta,raw,models);
    };
    const read = path => content(graph,locate(graph,path).head,id,dice);
    change(a,{type:'edit',value:sample()});
    change(a,{type:'pin',title:'未结算'});
    const row = {id:'trade',name:'买票',lines:['余额 100 → 70'],rollId:'sample',createdAt:2};
    const next = receipt(read(a), row);
    change(a,{type:'edit',value:next});
    assert.throws(() => receipt(next,row), /已结算/);
    assert.throws(() => receipt(next,{...row,id:'again'}), /已结算/);
    for (let i = 0; i < 100; i++) {
        assert.deepEqual(read(a), next);
        assert.deepEqual(read(b), empty());
    }
    change(a,{type:'load',pin:graph.pins[0].id});
    assert.deepEqual(read(a),sample());
    change(a,{type:'undo'});
    assert.deepEqual(read(a),next);
    assert.deepEqual(blocks(read(a)),blocks(sample()));
    assert.equal(references(read(a)).length, 2);
});
