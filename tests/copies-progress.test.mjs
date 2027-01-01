import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as copies from '../apps/copies/model.js';
import { createSheet } from '../apps/copies/tree.js';
import { defaults, sections, withRule } from '../apps/copies/rules.js';
import { apply, content, decode, emptyGraph, encode, locate } from '../services/progress/model.js';
import { sha256HexSync } from '../services/progress/digest.js';

test('真实进度编解码和读档保留分区、长文本、来源和改动，切换候选和回退均不会带回撤掉的权限', () => {
    const owner = 'amin.copies', key = '聊天甲', models = new Map([[owner,{...copies,schema:1}]]);
    const path = (...rows) => rows.map(sha256HexSync);
    const root = path('出发'), a = path('出发','过桥'), b = path('出发','坐船');
    let graph = emptyGraph(key), sequence = 0;
    const newId = () => 'node-' + sequence++;
    function save(tokens, command) {
        graph = apply(graph,tokens,owner,models,{head:locate(graph,tokens).head,...command});
        const {raw,meta} = encode(graph,key,models);
        graph = decode(key,meta,raw,models);
    }
    const current = tokens => content(graph,locate(graph,tokens).head,owner,copies);
    const original = '记忆：' + '在海港等船。'.repeat(150);
    const items = ['character','world'].map((kind,i) => {
        const text = (i ? '通行:[\n状态：开放' : '心情:[\n状态：平静') + '\n]\n' + original;
        const item = copies.copyOf({kind,id:'原件' + i,source:'来源',text,title:'甲' + i},'id-'+i);
        return {...item,sheet:createSheet(text,newId),matching:text + '补充'};
    });
    const initial = {items};
    let prefs = null;
    for (const item of items) {
        const {id,name} = sections(item)[0].node;
        prefs = withRule(prefs,{...defaults(item),enabled:true,propose:true,send:true,
            editors:[{name:'记录员',sections:[{id,name}]}]},item);
    }
    save(root,{type:'edit',value:initial});
    save(root,{type:'pin',title:'出发前'});
    const edits = copies.targets(initial,prefs).map(({id,value},i) =>
        ({id,before:value,after:i ? '关闭' : '欣喜',by:'记录员'}));
    assert.equal(edits.length,2);
    const updated = edits.reduce((value,edit) => copies.applyTarget(value,edit,prefs),initial);
    save(a,{type:'edit',value:updated});
    assert.deepEqual(current(a),updated);
    assert.deepEqual(current(b),initial);
    assert.ok(graph.texts.length);
    assert.ok(!JSON.stringify(graph).includes('"editors"'));
    for (const item of items) prefs = withRule(prefs,defaults(item),item);
    save(a,{type:'load',pin:graph.pins[0].id});
    assert.deepEqual(current(a),initial);
    for (const edit of edits) assert.throws(() => copies.applyTarget(current(a),edit,prefs));
    assert.deepEqual(copies.replacements(current(a),prefs),[]);
    save(a,{type:'undo'});
    assert.deepEqual(current(a),updated);
    assert.deepEqual(current(b),initial);
    assert.deepEqual(copies.targets(current(a),prefs),[]);
    assert.deepEqual(content(emptyGraph('聊天乙'),-1,owner,copies),copies.empty());
});
