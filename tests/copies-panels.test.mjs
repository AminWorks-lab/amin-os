import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate, copyOf, references, targets, applyTarget, reminders, replacements, mapText } from '../apps/copies/model.js';
import { createSheet, entries, printTree, changes, restoreNode, sync } from '../apps/copies/tree.js';
import { defaults, sections, transfer, withRule } from '../apps/copies/rules.js';
import { parseEdits } from '../apps/copies/assistant.js';
import { composeRequest } from '../apps/linkage/analysis.js';

const character = '虞安=[\n性格:[\n喜好：海风\n]\n外貌:[\n眼睛：蓝\n]\n]';
const world = '城邦=[\n港口通行:[\n状态：开放\n]\n历法:[\n纪年：初年\n]\n]';
function panel(text = character, id = '甲', kind = 'character') {
    let n = 0;
    return { id, title: id, kind, text, origin: null, baseline: null, sheet: createSheet(text, () => 'n' + n++) };
}
function grant(item, index = 0, name = '记录员') {
    const {node} = sections(item)[index];
    return { ...defaults(item), propose: true, enabled: true, send: true,
        editors: [{name, sections: [{id:node.id, name:node.name}]}] };
}
const data = (...items) => ({items});

test('联动分析的参考列表与提议字段共用授权范围，不会经整份工具摘录绕过锁定', () => {
    const item = panel('旁白未授权\n虞安=[\n性格:[\n喜好：海风\n隐私：密信\n秘密组:[\n住处：古塔\n]\n]\n外貌:[\n眼睛：琥珀\n]\n]');
    const plain = {id:'备注',title:'纯文本',text:'其他资料',origin:null,baseline:null,kind:'world'};
    const value = data(item,plain);
    const rule = grant(item), prefs = {panels:[rule]};
    const rows = entries(item.sheet.tree);
    const id = name => rows.find(row => row.node.name === name).node.id;
    item.sheet.log.push('过去的改写');
    rule.locked = [id('隐私'),id('秘密组')];
    const analysis = () => references(value,prefs,'analysis');
    assert.deepEqual(references(value,undefined,'analysis'),[]);
    assert.deepEqual(references(value,prefs,'unknown'),[]);
    assert.equal(references(value,prefs,'tool')[0].text,item.text);
    assert.equal(references(value,prefs,'tool')[1].text,plain.text);
    assert.deepEqual(analysis(),targets(value,prefs).map(t => ({id:t.id,title:t.title,text:t.value})));
    assert.deepEqual(analysis().map(r => r.text),['海风']);
    const excerpt = analysis().map(r => ({owner:'amin.copies',ref:r.id,title:'资料副本 · '+r.title,text:r.text}));
    const {data:request} = composeRequest({floor:1,reply:'本轮发言'},[],{references:excerpt});
    assert.match(request,/海风/);
    assert.doesNotMatch(request,/旁白|记录员|秘密组|隐私|住处|外貌|琥珀|密信|古塔|过去的改写|其他资料/);
    rule.enabled = false;
    assert.deepEqual(analysis(),[]);
    rule.natural = true;
    assert.deepEqual(analysis().map(r => r.text),['海风','琥珀']);
    rule.propose = false;
    assert.deepEqual(analysis(),[]);
    assert.equal(references(value,prefs,'tool')[0].text,item.text);
    rule.propose = true;
    rule.locked.push(id('虞安'));
    assert.deepEqual(analysis(),[]);
    rule.locked = [];
    prefs.privateCopies = [item.id];
    assert.deepEqual(analysis(),[]);
    assert.equal(references(value,prefs,'tool').length,1);
    assert.equal(targets(value,prefs).length,4);
});

test('分区模板、重复键、星号、全半角、斜杠、原文、附加块和换行完整往返', () => {
    const source = '旁白：原样\r\n虞安＝［\r\n * 性格/一 : [\r\n ＊喜好：茶\r\n 喜好: 酒\r\n 备注\r\n]\r\n］\r\n物品=[\n钥匙: 2\n]\n尾：原样\n';
    const item = panel(source);
    assert.equal(printTree(item.sheet.tree), source);
    assert.equal(validate(data(item)), true);
    assert.deepEqual(sections(item).map(r => r.node.name), ['性格/一','物品']);
    const {sheet} = item;
    const fields = entries(sheet.tree).filter(r => r.node.type === 'field');
    assert.equal(fields.length, 3);
    assert.notEqual(fields[0].node.id, fields[1].node.id);
    fields[1].node.value = '水';
    sync(item);
    assert.equal(item.text, source.replace('酒','水'));
    assert.equal(changes(sheet).notes.size, 1);
    const second = sections(item)[1];
    second.nodes.splice(second.index, 1);
    assert.equal(changes(sheet).removed.length, 1);
    restoreNode(sheet, second.node.id);
    assert.equal(printTree(sheet.tree), item.text);
    restoreNode(sheet, fields[1].node.id);
    assert.equal(printTree(sheet.tree), source);
    assert.throws(() => panel('人=[\n性格:茶'), /缺少/);
    assert.throws(() => panel(']\n文本'), /多余/);
    assert.throws(() => panel('组:[\n'.repeat(33)), /嵌套/);
});

test('损坏树、正文不同步、控制字段、重复编号均不能保存，长文本打包可恢复', () => {
    const item = panel();
    for (const mutate of [
        x => { x.text += 'x'; },
        x => { x.sheet.tree[0].children[0].id = x.sheet.tree[0].id; },
        x => { x.sheet.initial[0].close = '伪造'; },
        x => { x.sheet.authority = true; },
        x => { x.sheet.log = [false]; },
        x => { x.sheet.tree[0].children[0].children[0].value = '换\n行'; },
    ]) {
        const x = structuredClone(item);
        mutate(x);
        assert.throws(() => validate(data(x)));
    }
    const source = {kind:'world', title:'港口', id:'书一', source:'书', text:world};
    const imported = {...copyOf(source,'乙'), sheet:panel(world).sheet, matching: '新原文'};
    const v = data(item, imported), saved = [];
    const packed = mapText(v, text => saved.push(text) - 1);
    const unpacked = mapText(packed, n => saved[n]);
    assert.deepEqual(unpacked, v);
    assert.equal(validate(unpacked), true);
});

test('同一聊天两类面板分别授权，缺省关闭。普通变化与署名分开，主动改写不能伪装为普通变化', () => {
    const a = panel(), b = panel(world,'乙','world'), value = data(a,b);
    const ar = grant(a), br = grant(b,0,'{{user}}'), prefs = {panels:[ar, br]};
    ar.method = 'natural';
    ar.aware = 'no';
    assert.deepEqual(targets(value), []);
    assert.deepEqual(reminders(value), []);
    const [x,y] = targets(value,prefs);
    assert.equal(targets(value,prefs).length, 2);
    assert.match(x.hint,/记录员/);
    assert.match(y.hint,/user/);
    const edit = {id:x.id, before:x.value, after:'山林', by:'记录员'};
    const updated = applyTarget(value,edit,prefs);
    assert.equal(updated.items[0].text,character.replace('海风','山林'));
    assert.match(updated.items[0].sheet.log[0],/记录员.*自然显现.*未察觉/);
    assert.equal(updated.items[1].text,world);
    assert.equal(validate(updated),true);
    assert.equal(value.items[0].text,character);
    assert.throws(() => applyTarget(updated,edit,prefs), /原值/);
    const unsigned = {id:x.id,before:x.value,after:'雪'};
    assert.throws(() => applyTarget(value,unsigned,prefs), /授权/);
    for (const bad of [{by:'冒名'}, {by:''}, {by:null}, {after:'[\n恶意'}, {before:'伪造'}]) {
        assert.throws(() => applyTarget(value,{...edit,...bad},prefs));
    }
    const port = {id:y.id,before:y.value,after:'封港',by:'{{user}}'};
    assert.match(applyTarget(value,port,prefs).items[1].text,/封港/);
    assert.throws(() => applyTarget(value,{...port,by:'记录员'},prefs));
    ar.natural = true;
    assert.equal(targets(value,prefs).length,3);
    assert.match(applyTarget(value,unsigned,prefs).items[0].text,/雪/);
    ar.enabled = false;
    assert.throws(() => applyTarget(value,edit,prefs));
    assert.throws(() => applyTarget(value,{...unsigned,by:''},prefs));
});

test('撤权、旧候选、读档、改名、改写提议关闭和祖先锁定后重新查验，旧建议不能落地', () => {
    const item = panel(), value = data(item), rule = grant(item);
    const prefs = {panels:[rule]};
    const {id,value:before} = targets(value,prefs)[0], edit = {id,before,after:'荒野',by:'记录员'};
    for (const mutate of [
        (r) => { r.editors = []; },
        (r) => { r.editors[0].sections = []; },
        (r) => { r.locked.push(item.sheet.tree[0].id); },
        (r) => { r.locked.push(sections(item)[0].node.id); },
        (r) => { r.propose = false; },
        (r) => { r.sheet = '另一个面板'; },
        (_, v) => { sections(v.items[0])[0].node.name = '外貌'; },
    ]) {
        const r = structuredClone(rule), v = structuredClone(value);
        mutate(r,v);
        assert.deepEqual(targets(v,{panels:[r]}), []);
        assert.throws(() => applyTarget(v,edit,{panels:[r]}));
    }
    assert.equal(JSON.stringify(value).includes('记录员'), false);
});

test('复制规则缺分区、同名和全半角冲突拒绝，顺序不同按名称匹配，保留目标开关和锁定', () => {
    const a = panel(), ar = grant(a);
    const prefs = {panels:[ar]};
    assert.throws(() => transfer(a,panel(world,'乙'),prefs), /缺少/);
    assert.throws(() => transfer(a,panel(character.replace('外貌','性格'),'乙'),prefs), /重名/);
    const latin = panel(character.replace('性格','A'));
    assert.throws(() => transfer(latin,panel(character.replace('性格','A').replace('外貌','Ａ'),'乙'),
        {panels:[grant(latin)]}), /重名/);
    const b = panel(character.replace('性格','外貌').replace('外貌:[\n眼睛','性格:[\n眼睛'),'乙');
    const br = defaults(b);
    br.locked = [sections(b)[0].node.id];
    prefs.panels.push(br);
    const result = transfer(a,b,prefs);
    assert.equal(result.rule.editors[0].sections[0].id, sections(b)[1].node.id);
    assert.equal(result.rule.send,false);
    assert.equal(result.rule.propose,false);
    assert.deepEqual(result.rule.locked,br.locked);
    ar.locked = [sections(a)[0].node.children[0].id];
    const restricted = transfer(a,b,prefs);
    assert.equal(restricted.rule.locked.length,2);
    assert.equal(br.locked.length,1);
    assert.throws(() => withRule(prefs,{...ar,editors:[{name:'X',sections:[]}]},a));
});

test('正文仅附明确启用的自建项，导入项只用于匹配，资料引用不泄漏改动记录和原件', () => {
    const a = panel(), b = {...panel(world,'乙','world'), ...copyOf({kind:'world',title:'港口',id:'来源',source:'书',text:world},'乙')};
    const prefs = {panels:[grant(a),grant(b)]};
    const row = entries(a.sheet.tree).find(r => r.node.type === 'field');
    row.node.value = '雪';
    sync(a,'私密记录');
    b.matching = '新原文';
    prefs.panels[1].fallback = true;
    for (const diff of ['none','inline','end']) {
        prefs.panels[0].diff = diff;
        const list = reminders(data(a,b),prefs);
        assert.equal(list.length,1);
        assert.equal(list[0].text.includes('海风'), diff !== 'none');
        assert.ok(!list[0].text.includes('私密记录'));
    }
    assert.deepEqual(replacements(data(a,b)),[]);
    const replaces = replacements(data(a,b),prefs);
    assert.equal(replaces.length,1);
    assert.equal(replaces[0].original,'新原文');
    assert.equal(replaces[0].fallback,true);
    assert.doesNotMatch(JSON.stringify(references(data(a,b))),/私密记录|海风|新原文|来源/);
});

test('当次 AI 只接收索引和新旧值，拒绝未知字段、重复项、错误原值及模型冒名', () => {
    const rows = entries(panel().sheet.tree).filter(r => r.node.type === 'field');
    const edit = {id:0,before:'海风',after:'木棉',by:'冒名'};
    const result = parseEdits(JSON.stringify([edit]),rows);
    assert.equal(result[0].by, undefined);
    for (const bad of [[],[edit,edit],[{...edit,id:3}],[{...edit,id:'0'}],[{...edit,before:'伪造'}],[{...edit,after:'['}]])
        assert.throws(() => parseEdits(JSON.stringify(bad),rows));
});
