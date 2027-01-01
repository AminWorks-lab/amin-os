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
    const analysis = path => copies.references(current(path),prefs,'analysis').map(row => row.text);
    assert.deepEqual(analysis(a),['欣喜','关闭']);
    assert.deepEqual(analysis(b),['平静','开放']);
    assert.deepEqual(analysis(a),['欣喜','关闭']);
    assert.ok(graph.texts.length);
    assert.ok(!JSON.stringify(graph).includes('"editors"'));
    for (const item of items) prefs = withRule(prefs,defaults(item),item);
    save(a,{type:'load',pin:graph.pins[0].id});
    assert.deepEqual(current(a),initial);
    assert.deepEqual(analysis(a),[]);
    assert.deepEqual(analysis(b),[]);
    for (const edit of edits) assert.throws(() => copies.applyTarget(current(a),edit,prefs));
    assert.deepEqual(copies.replacements(current(a),prefs),[]);
    save(a,{type:'undo'});
    assert.deepEqual(current(a),updated);
    assert.deepEqual(current(b),initial);
    assert.deepEqual(copies.targets(current(a),prefs),[]);
    assert.deepEqual(analysis(a),[]);
    assert.equal(copies.references(current(a),prefs,'tool').length,2);
    assert.deepEqual(content(emptyGraph('聊天乙'),-1,owner,copies),copies.empty());
});

test('保留结果随候选压缩和读档，不进入提示、可改字段、工具选材或其他候选', () => {
    const owner = 'amin.copies', models = new Map([[owner,{...copies,schema:1}]]);
    const key = '甲', a = [sha256HexSync('A')], b = [sha256HexSync('B')];
    const item = {id:'note',kind:'world',title:'车站',text:'站台：二号',origin:null,baseline:null};
    const rule = {...defaults(item),send:true};
    const pending = {key:sha256HexSync('A'),base:sha256HexSync('base'),version:0,by:'',external:false,
        result:{title:'新车站',text:'站台：'+'未采用'.repeat(600)}};
    const saved = {items:[{...item,pending}]};
    let graph = emptyGraph(key);
    function save(command) {
        graph = apply(graph,a,owner,models,{head:locate(graph,a).head,...command});
        const {raw,meta} = encode(graph,key,models);
        graph = decode(key,meta,raw,models);
    }
    save({type:'edit',value:saved});
    assert.ok(graph.texts.some(row => row.text === pending.result.text));
    save({type:'pin',title:'保留结果'});
    save({type:'edit',value:{items:[item]}});
    save({type:'load',pin:graph.pins[0].id});
    const restored = content(graph,locate(graph,a).head,owner,copies);
    assert.deepEqual(restored,saved);
    assert.deepEqual(content(graph,locate(graph,b).head,owner,copies),copies.empty());
    assert.equal(copies.reminders(restored,{panels:[rule]})[0].text,item.text);
    assert.equal(copies.references(restored)[0].text,item.text);
    assert.deepEqual(copies.references(restored,{privateCopies:null}),[]);
    assert.deepEqual(copies.targets(restored,{panels:[rule]}),[]);
});
