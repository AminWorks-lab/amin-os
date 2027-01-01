import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, content, decode, emptyGraph, encode, erase, locate, restorePoint } from '../services/progress/model.js';
import { collectPoint, exportPoint } from '../services/progress/history.js';
import * as dice from '../apps/dice/model.js';
import * as status from '../apps/status/model.js';

const D = 'amin.dice', S = 'amin.status', key = 'scale';
const models = new Map([[D, { ...dice, schema:1 }], [S, { ...status, schema:1 }]]);
const A = ['a'.repeat(64)], B = ['b'.repeat(64)];
function run(g, tokens, command, owner = D) {
    return apply(g, tokens, owner, models, { ...command, head:locate(g,tokens).head });
}
function value(g, tokens = A) {
    return content(g, locate(g,tokens).head, D, dice);
}
function roll(v, i, label = '') {
    const id = String(i).padStart(36,'0');
    v.rolls.push(dice.makeRoll(v, { formula:'d20', label }, id, () => 6, 1700000000000 + i));
}

test('固定历史 · 同一 d20 的 200 个历史点逐个回放，和完整数组格式对比实际编码字节', t => {
    let graph = emptyGraph(key);
    const v = dice.empty(), before = [];
    for (let i=1;i<=200;i++) {
        roll(v,i);
        graph = run(graph,A,{type:'edit',value:v});
        before.push({owner:D,value:structuredClone(v)});
        if (![50,100,200].includes(i)) continue;
        const full = { ...graph, values:before };
        delete full.historyBlocks;
        const original = encode(full,key,models), packed = encode(graph,key,models);
        t.diagnostic(i + ' 次，完整数组 ' + original.meta.bytes + ' B，分块 ' + packed.meta.bytes + ' B');
        assert.ok(packed.meta.bytes < original.meta.bytes * 0.25);
        graph = decode(key,packed.meta,packed.raw,models);
    }
    for (const [version, row] of before.entries()) {
        const restored = content(graph,version,D,dice);
        assert.deepEqual(restored,row.value);
        assert.equal(dice.replay(restored.rolls.at(-1)).text,dice.replay(row.value.rolls.at(-1)).text);
    }
});

function fork() {
    let g = emptyGraph(key);
    for (const path of [A,B]) {
        const v = dice.empty();
        for (let i=1;i<=16;i++) {
            const label = i <= 8 ? '公共' : path === A ? '甲专属' : '乙专属';
            roll(v,i,label);
            const id = v.rolls.at(-1).id;
            v.links.push({id,floor:i,candidate:'候选',revision:'修订'});
            v.actions.push({id:'settle'+i,rollId:id,createdAt:i,name:label,lines:[label+i]});
            g = run(g,path,{type:'edit',value:v});
        }
        g = run(g,path,{type:'pin',title:path===A?'甲档':'乙档'});
    }
    return g;
}

test('固定历史 · 同尾段的候选不串档、读档可撤销，单档不带出另一候选，擦除只影响所属应用', () => {
    let g = fork();
    const a = value(g), b = value(g,B);
    assert.notDeepEqual(a,b);
    const refs = path => g.values[g.changes[locate(g,path).head].refs[D]].blocks;
    assert.equal(refs(A).rolls[0],refs(B).rolls[0]);
    assert.notEqual(refs(A).rolls[1],refs(B).rolls[1]);
    assert.deepEqual(refs(A).links,refs(B).links);
    const detached = value(g);
    detached.rolls[0].faces[0] = 20;
    detached.actions[0].lines[0] = '篡改';
    assert.deepEqual(value(g),a); assert.deepEqual(value(g,B),b);
    g = run(g,B,{type:'load',pin:g.pins[0].id});
    assert.deepEqual(value(g,B),a);
    g = run(g,B,{type:'undo'});
    assert.deepEqual(value(g,B),b);
    const { raw, index } = exportPoint(g,g.pins[0].id,key,models).progress;
    assert.doesNotMatch(raw,/乙专属|乙档/);
    const point = decode(key,index,raw,models);
    assert.deepEqual(value(point,[]),a);
    const collected = collectPoint(emptyGraph(key),point,index.digest,models);
    assert.deepEqual(value(run(collected,B,{type:'load',pin:collected.pins[0].id}),B),a);
    const imported = restorePoint(g,B,point,point.pins[0].version,index.digest,models);
    assert.deepEqual(value(imported,B),a);
    assert.deepEqual(value(run(imported,B,{type:'undo'}),B),b);
    g = run(g,A,{type:'edit',value:{groups:[{id:'g',title:'金币',fields:[]}]}},S);
    const cleaned = erase(g,D);
    const file = encode(cleaned,key,models);
    assert.doesNotMatch(file.raw,/historyBlocks|专属|公共/);
    assert.deepEqual(content(decode(key,file.meta,file.raw,models),locate(cleaned,A).head,S,status),
        {groups:[{id:'g',title:'金币',fields:[]}]});
});

test('固定历史 · 旧二代完整数组只在保存时转为分块，历史、名称与检查点指向不变', () => {
    const source = fork(), legacy = structuredClone(source);
    for (const [version,change] of source.changes.entries()) {
        legacy.values[change.refs[D]] = {owner:D,value:content(source,version,D,dice)};
    }
    delete legacy.historyBlocks;
    delete legacy.autoPoints;
    const file = encode(legacy,key,models), prior = decode(key,file.meta,file.raw,models);
    assert.deepEqual(prior,legacy);
    const v = value(prior); roll(v,17);
    const next = run(prior,A,{type:'edit',value:v});
    assert.deepEqual(prior,legacy);
    assert.ok(next.historyBlocks.length);
    assert.deepEqual(next.pins,legacy.pins);
    for (const version of source.changes.keys()) {
        assert.deepEqual(content(next,version,D,dice),content(legacy,version,D,dice));
    }
    const current = encode(next,key,models);
    assert.deepEqual(value(decode(key,current.meta,current.raw,models)),v);
});

test('固定历史 · 拒绝畸形引用、跨字段、重复块、孤块、无效骰面、扩张包', () => {
    const graph = fork();
    const corrupt = [
        (g,item) => { item.blocks.rolls[0] = -1; },
        (g,item) => { item.blocks.rolls[0] = '0'; },
        (g,item) => { item.blocks.rolls[0] = 99999; },
        (g,item) => { item.blocks.rolls[0] = item.blocks.actions[0]; },
        (g,item) => { item.blocks.rolls.push(item.blocks.rolls[0]); },
        (g,item) => { item.blocks.constructor = [0]; },
        g => { g.historyBlocks[0].owner = S; },
        g => { g.historyBlocks[0].rows.pop(); },
        g => { g.historyBlocks.push(g.historyBlocks[0]); },
        g => { g.historyBlocks[0].rows[0].faces = [21]; },
    ];
    for (const mutate of corrupt) {
        const g = structuredClone(graph);
        mutate(g,g.values.find(v=>v.blocks));
        assert.throws(()=>encode(g,key,models));
    }
    const bomb = structuredClone(graph);
    bomb.historyBlocks[0].rows[0].id = '0'.repeat(1024 * 1024);
    for(let i=0;i<128;i++)bomb.values.push(bomb.values.find(v=>v.blocks));
    assert.throws(()=>encode(bomb,key,models),{code:'PROGRESS_LIMIT'});
});
