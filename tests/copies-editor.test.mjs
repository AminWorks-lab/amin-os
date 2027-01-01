import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/copies/index.js';
import { copyOf, describe, empty, modified, sourcesOf, summary, validate, targets, reminders, replacements,
    references, applyTarget } from '../apps/copies/model.js';
import { composePrompt } from '../host/prompts.js';
import { sha256HexSync } from '../services/progress/digest.js';

const character = { id: 'card-a', kind: 'character', title: '阿远', text: '在等车。', source: '角色卡 · A' };
const world = { id: 'timetable', kind: 'world', title: '车次', text: '末班车 21:00', source: '书 · 交通' };
const manual = { id: 'note', kind: 'world', title: '车次', text: '改走水路', origin: null, baseline: null };

function element() {
    const doc = { createElement: tagName => ({
        tagName, ownerDocument: doc, children: [], value: '', dataset: {}, style: {},
        get childElementCount() { return this.children.length; },
        setAttribute() {}, focus() {},
        contains(child) { return this === child || this.children.some(el => el.contains(child)); },
        append(el) { el.parent = this; this.children.push(el); },
        remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); },
        replaceChildren() { this.children.splice(0); },
        *all() { yield this; for (const el of this.children) yield* el.all(); },
    }) };
    return doc.createElement('div');
}

function editor({ value = empty(), readOnly = false, host, confirm, manualOnly = false, extra = {} } = {}) {
    const root = element(), controller = new AbortController();
    const updates = [], warnings = [], dialogs = [], calls = [];
    let index = 0;
    const close = mountEditor(root, {
        signal: controller.signal, value, readOnly, newId: () => 'id-' + (++index),
        host: manualOnly ? undefined : { listSources: kind => {
            calls.push(kind);
            return host ? host(kind) : [kind === 'character' ? character : world];
        } },
        confirm: spec => { dialogs.push(spec); return confirm ? confirm(spec) : Promise.resolve(true); },
        change: data => updates.push(structuredClone(data)),
        notice: (text, error) => warnings.push({ text, error }),
        ...extra,
    });
    const get = id => [...root.all()].find(node => node.dataset.testid === 'copies-' + id);
    const click = id => get(id).onclick();
    const input = (id, value) => { const node = get(id); node.value = value; node.oninput?.(); };
    const tick = (id, value = true) => { const node = get(id); node.checked = value; node.onchange?.(); };
    return { value, root, updates, dialogs, calls, warnings, get, click, input, tick, close, abort: () => controller.abort() };
}

test('自建资料、角色卡副本、世界资料副本保留身份和导入时的原文，当前内容可独立编辑', () => {
    const source = { ...character, unrelated: '不复制' };
    const a = copyOf(sourcesOf([source], 'character')[0], 'a');
    const b = copyOf({ ...world, id: source.id }, 'b');
    const record = { items: [a, b, manual] };
    source.text = '后来改过原件';
    assert.equal(modified(a), false);
    a.text = '乘船出发';
    assert.equal(modified(a), true);
    assert.equal(a.baseline.text, character.text);
    assert.equal(modified(manual), false);
    assert.equal(validate(empty()), true);
    const loaded = JSON.parse(JSON.stringify(record));
    assert.equal(validate(loaded), true);
    assert.deepEqual(loaded, record);
    assert.doesNotMatch(JSON.stringify(loaded), /不复制|后来改过原件/);
    assert.match(summary(loaded), /角色 1 · 世界资料 2/);
    assert.match(describe(loaded), /乘船出发/);
    assert.doesNotMatch(describe(loaded), /在等车/);
});

test('保存前拒绝空标题、混合原文、缺少来源、额外控制字段和重复编号，允许不同来源重名', () => {
    const original = copyOf(character, 'a');
    const other = copyOf({ ...character, id: 'card-b' }, 'b');
    assert.equal(validate({ items: [original, other] }), true);
    for (const item of [
        { id: '   ' }, { kind: 'unsupported' }, { title: '  ' }, { title: '名称\n后半行' },
        { text: 1 }, { origin: null }, { baseline: null }, { baseline: { title: '阿远' } },
        { origin: { id: null, source: '未知' } }, { grants: {} }, { baseline: { ...original.baseline, extra: 5 } },
    ]) assert.throws(() => validate({ items: [{ ...original, ...item }] }), /第 1 份资料/);
    for (const invalid of [null, [], {}, { items: {} }, { items: [null] }, { items: [], enabled: true }]) {
        assert.throws(() => validate(invalid));
    }
    assert.throws(() => validate({ items: [original, { ...other, id: original.id }] }), /编号/);
    assert.throws(() => validate({ items: [original, { ...original, id: other.id }] }), /来源/);
    assert.throws(() => sourcesOf([character, character], 'character'), /编号重复/);
    assert.throws(() => sourcesOf([world], 'character'), /来源/);
});

test('没有宿主时可从空白创建两种资料，名称尚未填好也能暂存，删除需要确认', async () => {
    const ui = editor({ manualOnly: true });
    assert.equal(ui.get('import-character'), undefined);
    await ui.click('add-character');
    assert.throws(() => validate(ui.updates.at(-1)), /名称/);
    ui.input('title-0', '旅客');
    ui.input('text-0', '<img src=x>\n第二行');
    assert.equal(validate(ui.updates.at(-1)), true);
    assert.equal(ui.updates.at(-1).items[0].text, '<img src=x>\n第二行');
    const old = ui.get('text-0');
    await ui.click('add-world');
    ui.input('title-1', '旅客');
    old.value = '过期窗口的文字';
    old.oninput();
    assert.equal(ui.value.items[0].text, '<img src=x>\n第二行');
    assert.equal(ui.updates.length, 5);
    await ui.click('delete-0');
    assert.equal(ui.dialogs[0].dangerous, true);
    assert.deepEqual(ui.value.items.map(row => row.kind), ['world']);
    assert.equal(ui.value.items[0].id, 'id-2');
    assert.deepEqual(ui.calls, []);
});

test('按需显示来源，先预览后确认，同名副本按来源编号区分，导入相同版本不会重复写入', async () => {
    const a = { ...character }, b = { ...character, id: 'card-b', text: '另一位', source: '角色卡 · B' };
    const rows = [a, b];
    const ui = editor({ host: () => rows, confirm: () => { rows.reverse(); return true; } });
    assert.deepEqual(ui.calls, []);
    await ui.click('import-character');
    assert.deepEqual(ui.calls, ['character']);
    assert.equal(ui.updates.length, 0);
    assert.match(ui.get('source-1').children[1].textContent, /角色卡 · B.*另一位/);
    await ui.click('source-1');
    assert.equal(ui.dialogs[0].preview, '阿远\n\n另一位');
    assert.equal(ui.updates.length, 1);
    assert.deepEqual(ui.value.items[0], copyOf(b, 'id-1'));
    await ui.click('import-character');
    assert.equal(ui.get('source-0').disabled, true);
    await ui.click('source-0');
    assert.equal(ui.updates.length, 1);
    await ui.click('source-1');
    assert.equal(validate(ui.value), true);
    assert.deepEqual(ui.value.items.map(item => item.origin.id), ['card-b', 'card-a']);
    assert.deepEqual(a, character);
});

test('确认时若来源更改、消失或重号，不导入另一份内容', async () => {
    for (const fresh of [[], [{ ...world, text: '变动' }], [{ ...world, source: '新来源' }], [world, world]]) {
        let rows = [world];
        const ui = editor({ host: () => rows, confirm: () => { rows = fresh; return true; } });
        await ui.click('import-world');
        await ui.click('source-0');
        assert.deepEqual(ui.value, empty());
        assert.equal(ui.updates.length, 0);
        assert.match(ui.warnings[0]?.text ?? ui.get('sources').children[1].children[0].textContent, /变化|重复/);
    }
});

test('还原只读取本地基线，显式更新来源会同时替换基线和副本且保留本地编号', async () => {
    const source = { ...world };
    const ui = editor({ host: () => [source] });
    await ui.click('import-world');
    await ui.click('source-0');
    const id = ui.value.items[0].id;
    ui.input('title-0', '新版班次');
    ui.input('text-0', '提前到站');
    source.text = '明天停运';
    assert.equal(ui.get('restore-0').hidden, false);
    await ui.click('restore-0');
    assert.deepEqual(ui.value.items[0], copyOf(world, id));
    assert.equal(ui.get('restore-0').hidden, true);
    assert.equal(ui.calls.length, 2);
    await ui.click('import-world');
    assert.match(ui.get('source-0').children[0].textContent, /更新/);
    await ui.click('source-0');
    assert.equal(ui.dialogs.at(-1).dangerous, true);
    assert.match(ui.dialogs.at(-1).preview, /末班车 21:00[\s\S]*明天停运/);
    assert.deepEqual(ui.value.items, [copyOf(source, id)]);
    assert.equal(ui.calls.length, 4);
});

test('取消导入、还原或删除不改草稿，批准删除前继续编辑也不会丢失新内容', async () => {
    const response = Promise.withResolvers();
    let wait = false;
    const value = { items: [{ ...copyOf(character, 'copy'), text: '已改' }] };
    const ui = editor({ value, confirm: () => wait ? response.promise : false });
    for (const id of ['import-world', 'source-0', 'cancel-import', 'restore-0', 'delete-0']) await ui.click(id);
    assert.equal(ui.dialogs.length, 3);
    assert.equal(ui.updates.length, 0);
    wait = true;
    const delayed = ui.click('delete-0');
    ui.input('text-0', '刚改动');
    response.resolve(true);
    await delayed;
    assert.equal(ui.value.items[0].text, '刚改动');
    assert.equal(ui.updates.length, 1);
    assert.match(ui.warnings[0].text, /重新核对/);
});

test('切换资料来源、关闭页面或中止信号后，迟到的结果、确认和旧输入框都失效', async () => {
    const query = Promise.withResolvers(), answer = Promise.withResolvers();
    const ui = editor({ host: kind => kind === 'world' ? [world] : query.promise, confirm: () => answer.promise });
    const first = ui.click('import-character');
    await ui.click('import-world');
    query.resolve([character]);
    await first;
    assert.match(ui.get('source-0').children[0].textContent, /车次/);
    const second = ui.click('source-0');
    ui.abort();
    answer.resolve(true);
    await second;
    assert.equal(ui.root.childElementCount, 0);
    assert.deepEqual(ui.calls, ['character', 'world']);
    assert.deepEqual(ui.updates, []);
    assert.deepEqual(ui.warnings, []);
    const edit = editor({ value: { items: [{ ...manual }] } });
    const input = edit.get('text-0');
    edit.close();
    edit.abort();
    input.value = '旧编辑器';
    input.oninput();
    assert.equal(edit.value.items[0].text, manual.text);
    assert.deepEqual(edit.updates, []);
});

test('历史只读窗口允许查看已保存正文和原文，不请求宿主且没有改写操作', () => {
    const ui = editor({ readOnly: true, value: { items: [{ ...copyOf(character, 'test'), text: '当前内容' }] } });
    const elements = [...ui.root.all()];
    assert.equal(elements.some(el => ['button','input','textarea'].includes(el.tagName)), false);
    assert.ok(elements.some(el => el.textContent === '当前内容'));
    assert.ok(elements.some(el => el.textContent?.includes('在等车。')));
    assert.deepEqual(ui.updates, []);
    assert.deepEqual(ui.calls, []);
});

test('同名世界资料分批展示，搜索或翻页后仍按完整来源编号复制全文', async () => {
    const rows = Array.from({ length: 32 }, (_, i) => ({
        ...world, id: 'uid-' + i, source: '世界书 · 站点 ' + i, text: '客运信息'.repeat(80) + i,
    }));
    const ui = editor({ host: () => rows });
    await ui.click('import-world');
    assert.equal(ui.get('source-31'), undefined);
    await ui.click('more');
    assert.ok(ui.get('source-31'));
    ui.input('filter', '站点 28');
    assert.equal(ui.get('source-0'), undefined);
    assert.equal(ui.get('source-31'), undefined);
    assert.ok(ui.get('source-28'));
    await ui.click('source-28');
    assert.equal(ui.dialogs[0].preview, rows[28].title + '\n\n' + rows[28].text);
    assert.deepEqual(ui.updates.at(-1).items, [copyOf(rows[28], 'id-1')]);
});

test('确认后复核来源期间关页、取消或继续编辑，旧结果不会再加入草稿', async () => {
    for (const mode of ['close', 'cancel', 'newer']) {
        const checking = Promise.withResolvers(), later = Promise.withResolvers();
        let reads = 0;
        const ui = editor({ value: { items: [{ ...manual }] }, host: () => {
            if (++reads === 1) return [character];
            checking.resolve();
            return later.promise;
        } });
        await ui.click('import-character');
        const transfer = ui.click('source-0');
        await checking.promise;
        if (mode === 'close') ui.close();
        if (mode === 'cancel') await ui.click('cancel-import');
        if (mode === 'newer') ui.input('text-0', '后来手动输入的内容');
        later.resolve([character]);
        await transfer;
        assert.equal(ui.value.items.length, 1);
        assert.equal(ui.updates.length, mode === 'newer' ? 1 : 0);
        assert.equal(ui.warnings.length, mode === 'newer' ? 1 : 0);
    }
});

const scopeOf = key => ({key:sha256HexSync(key),head:1,version:'progress',digest:sha256HexSync});

test('单副本停供不关闭正文或提议，不随重新分区、读档或复制规则丢失', async () => {
    const preferences = preferenceStore();
    const ui = editor({value:{items:[roleCard(),{...roleCard(),id:'other'}]}, extra:{preferences}});
    await ui.click('structure-0');
    const old = structuredClone(ui.value);
    ui.tick('share-0',false);
    ui.tick('send-0');
    ui.tick('propose-0');
    ui.tick('natural-0');
    await ui.click('save-rules-0');
    const prefs = preferences.read().value;
    assert.equal(references(ui.value,prefs).length,1);
    assert.equal(references(ui.value,prefs)[0].id,'other');
    assert.equal(references(ui.value).length,2);
    assert.equal(reminders(ui.value,prefs).length,1);
    assert.equal(targets(ui.value,prefs).length,2);
    await ui.click('unstructure-0');
    assert.equal(ui.get('share-0').checked,false);
    assert.equal(references(ui.value,prefs).length,1);
    await ui.click('structure-0');
    assert.equal(ui.get('share-0').checked,false);
    assert.equal(references(old,prefs).length,1);
    ui.tick('share-0');
    await ui.click('save-rules-0');
    assert.equal(references(ui.value,preferences.read().value).length,2);
});

test('两份副本分别保留待核对 AI 结果，不泄漏建议或署名，切候选不串，重开后重新选取并核对原署名', async () => {
    const preferences = preferenceStore();
    const extra = {preferences,draftScope:scopeOf('A'),host:{generate:async prompt => JSON.stringify([
        {id:0,before:'海风',after:prompt.includes('第一份') ? '未采用甲' : '未采用乙',by:'伪造',reason:'单独理由'},
    ])}};
    const ui = editor({value:{items:[roleCard(),{...roleCard(),id:'other'}]},extra});
    for (const i of [0,1]) {
        const card = ui.get('card-' + i);
        card.open = true;
        card.ontoggle();
        await ui.click('structure-' + i);
        ui.input('by-' + i,'用户指定');
        ui.input('request-' + i,i === 0 ? '第一份' : '第二份');
        await ui.click('generate-' + i);
        assert.equal(ui.value.items[i].pending,undefined);
        await ui.click('keep-result-' + i);
        assert.equal(ui.value.items[i].pending.by,'用户指定');
        assert.equal(ui.value.items[i].text,roleCard().text);
    }
    const value = JSON.parse(JSON.stringify(ui.value));
    assert.equal(validate(value),true);
    assert.equal(preferences.read().version,0);
    assert.equal(value.items[0].pending.result[0].after,'未采用甲');
    assert.equal(value.items[1].pending.result[0].after,'未采用乙');
    assert.doesNotMatch(JSON.stringify(value),/伪造|第一份|第二份/);
    assert.doesNotMatch(JSON.stringify([references(value),describe(value),summary(value)]),/未采用|用户指定|单独理由/);
    const hidden = editor({value,extra:{...extra,draftScope:scopeOf('B')}});
    assert.equal(hidden.get('pending-0'),undefined);
    const reopened = editor({value,extra});
    await reopened.click('resume-0');
    assert.match(reopened.warnings.at(-1).text,/勾选/);
    reopened.tick('resume-field-0-0');
    await reopened.click('resume-0');
    assert.match(reopened.warnings.at(-1).text,/署名/);
    reopened.input('by-0','用户指定');
    await reopened.click('resume-0');
    assert.match(value.items[0].text,/未采用甲/);
    assert.equal(value.items[0].pending,undefined);
    assert.equal(value.items[1].pending.result[0].after,'未采用乙');
    assert.equal(value.items[1].text,roleCard().text);
});

test('过时结果和含一次性参考的保留结果只读，不持久化其他工具的正文或授权，确认期间撤权不改资料', async () => {
    for (const mode of ['reference','changed','revoke','late','cancel']) {
        const preferences = preferenceStore();
        const extra = {preferences,draftScope:scopeOf('A'),host:{
            generate:async () => '[{"id":0,"before":"海风","after":"未采纳"}]',
        },references:{pick:async () => ({
            items:[{title:'来源',text:'不落盘的材料'}],assertActive() {},verify:async () => {},
        })}};
        const ui = editor({value:{items:[roleCard()]},extra,confirm:() => mode !== 'cancel' || !ui.get('keep-result-0')});
        await ui.click('structure-0');
        if (mode === 'reference') await ui.click('pick-0');
        ui.input('request-0','不落盘的要求');
        await ui.click('generate-0');
        await ui.click('keep-result-0');
        const value = structuredClone(ui.value);
        if (mode === 'cancel') { assert.equal(value.items[0].pending,undefined); continue; }
        assert.doesNotMatch(JSON.stringify(value),/不落盘/);
        if (mode === 'changed') value.items[0].title = '改过';
        if (mode === 'revoke') await preferences.write({},0);
        const restored = editor({value,extra,confirm:async () => {
            if (mode === 'late') await preferences.write({},0);
            return true;
        }});
        assert.ok(restored.get('pending-0'));
        if (mode === 'late') {
            restored.tick('resume-field-0-0');
            await restored.click('resume-0');
        } else {
            assert.equal(restored.get('resume-0'),undefined);
            await restored.click('discard-result-0');
            assert.equal(value.items[0].pending,undefined);
        }
        assert.equal(value.items[0].text,roleCard().text);
    }
});

test('保留新面板只存核对过的标题正文，损坏记录拒绝，重开后采用需要单独确认', async () => {
    const extra = {draftScope:scopeOf('A'),host:{
        generate:async () => '{"title":"车站","text":"天气：晴","by":"模型冒名"}',
    }};
    const ui = editor({value:{items:[{...manual}]},extra});
    ui.input('request-0','整理');
    await ui.click('generate-0');
    await ui.click('keep-result-0');
    const value = structuredClone(ui.value);
    assert.equal(validate(value),true);
    assert.doesNotMatch(JSON.stringify(value),/模型冒名/);
    const bad = structuredClone(value);
    bad.items[0].pending.result.grant = true;
    assert.throws(() => validate(bad),/待核对/);
    const restored = editor({value,extra});
    await restored.click('resume-new-0');
    assert.equal(restored.dialogs.length,1);
    assert.equal(value.items[0].text,'天气：晴');
    assert.equal(value.items[0].pending,undefined);
    assert.equal(validate(value),true);
});

test('世界书人物单条摘录保留书和条目身份，授权只影响所选分区，刷新后只替换正确的世界书段', async () => {
    const preferences = preferenceStore(), origin = {
        kind:'world', id:'["world","港城","id","3"]', source:'港城 · 人物', title:'虞安', text:roleCard().text,
    };
    const source = {...origin};
    const originalCard = {...character, title:'虞安', text:'角色卡描述', id:'["character","a.png"]'};
    const ui = editor({value:{items:[copyOf(originalCard,'real-card')]},extra:{preferences},
        host:kind => [kind === 'world' ? source : originalCard]});
    await ui.click('import-world');
    ui.tick('as-person-0');
    await ui.click('source-0');
    assert.match(ui.dialogs[0].title,/人物面板/);
    const item = ui.value.items[1];
    assert.equal(item.kind,'world');
    assert.equal(item.asPerson,true);
    assert.equal(item.origin.id,origin.id);
    assert.equal(item.baseline.text,origin.text);
    assert.equal(validate(ui.value),true);
    assert.equal(ui.get('role-1').value,'character');
    assert.match(ui.get('toggle-1').textContent,/人物面板.*世界书/);
    assert.match(references(ui.value)[1].title,/人物资料.*世界书/);
    assert.match(summary(ui.value),/含人物资料 1/);
    assert.deepEqual(targets(ui.value,preferences.read().value),[]);
    assert.deepEqual(replacements(ui.value,preferences.read().value),[]);
    assert.deepEqual(reminders(ui.value,preferences.read().value),[]);
    await ui.click('import-world');
    assert.equal(ui.get('source-0').disabled,true);
    assert.equal(ui.get('as-person-0'),undefined);
    await ui.click('cancel-import');
    ui.tick('send-1');
    ui.tick('propose-1');
    ui.tick('enabled-1');
    await ui.click('add-actor-1');
    ui.input('actor-0-1','记录员');
    ui.tick('scope-0-0-1');
    await ui.click('save-rules-1');
    const prefs = preferences.read().value;
    const fields = targets(ui.value,prefs);
    assert.equal(fields.length,1);
    assert.match(fields[0].title,/人物面板.*性格/);
    const command = {id:fields[0].id,before:fields[0].value,after:'雪',by:'记录员'};
    assert.throws(() => applyTarget(ui.value,{...command,by:'路人'},prefs));
    assert.throws(() => applyTarget(ui.value,command,null));
    const updated = applyTarget(ui.value,command,prefs);
    assert.deepEqual(updated.items[0],copyOf(originalCard,'real-card'));
    assert.deepEqual(source,origin);
    ui.input('field-1-1','山林');
    await ui.click('apply-1-1');
    source.text = '新版\n' + origin.text;
    await ui.click('match-1');
    assert.ok(ui.calls.every(kind => kind === 'world'));
    assert.equal(item.baseline.text,origin.text);
    assert.equal(item.matching,source.text);
    assert.match(item.text,/山林/);
    assert.equal(targets(ui.value,prefs)[0].value,'山林');
    const sent = replacements(ui.value,prefs);
    assert.equal(sent.length,1);
    assert.equal(sent[0].kind,'world');
    assert.equal(sent[0].sourceId,origin.id);
    assert.equal(sent[0].fallback,false);
    assert.equal(sent[0].original,source.text);
    assert.deepEqual(reminders(ui.value,prefs),[]);
    function compose(description, bookText, uid) {
        const prompt = [description,bookText].map(content => ({role:'system',content}));
        const manager = {messages:{collection:['charDescription','worldInfoBefore'].map((identifier,i) =>
            ({identifier,collection:[{identifier,...prompt[i]}]}))}};
        const ctx = {chat:[],characterId:0,characters:[{name:'虞安',avatar:'a.png',data:{description}}]};
        const result = composePrompt({prompt,manager,ctx,replacements:sent,
            activated:[{world:'港城',uid,position:0,content:bookText}]});
        assert.equal(result.prompt[0].content,description);
        assert.equal(ctx.characters[0].data.description,description);
        assert.equal(prompt[1].content,bookText);
        return result;
    }
    assert.equal(compose(originalCard.text,source.text,3).prompt[1].content,sent[0].text);
    assert.equal(compose(source.text,source.text,3).replaced,0);
    assert.equal(compose(originalCard.text,source.text,4).replaced,0);
    assert.equal(compose(originalCard.text,origin.text,3).replaced,0);
});

test('批量摘录可将同名人物和普通条目分开，临时改变用途或单条解析失败不写入半批', async () => {
    for (const mode of ['ok','changed','invalid']) {
        const rows = [{...world,id:'A',text:mode === 'invalid' ? '分区:[' : '无模板的人物介绍'},
            {...world,id:'B',text:'班次：两班'}];
        const ui = editor({host:() => rows,confirm:() => {
            if (mode === 'changed') ui.tick('as-person-0',false);
            return true;
        }});
        await ui.click('import-world');
        ui.tick('pick-source-0');
        ui.tick('pick-source-1');
        ui.tick('as-person-0');
        ui.input('filter','车次');
        assert.equal(ui.get('as-person-0').checked,true);
        assert.equal(ui.get('as-person-1').checked,false);
        await ui.click('batch');
        if (mode === 'ok') {
            assert.equal(ui.value.items[0].asPerson,true);
            assert.ok(ui.get('new-field-root-0'));
            assert.deepEqual(ui.value.items[1],copyOf(rows[1],ui.value.items[1].id));
            assert.equal(validate(ui.value),true);
            assert.match(ui.dialogs[0].preview,/人物面板.*世界资料/s);
        } else {
            assert.equal(ui.updates.length,0);
            assert.match(ui.warnings.at(-1).text,mode === 'invalid' ? /无法分区/ : /变化/);
        }
    }
});

test('旧的世界书副本用设置切换人物用途不换来源，不给角色卡或自建项附加世界书人物标记', async () => {
    const original = copyOf({...world,text:roleCard().text},'book');
    const preferences = preferenceStore();
    const ui = editor({value:{items:[structuredClone(original)]},extra:{preferences}});
    await ui.click('structure-0');
    assert.equal(ui.get('role-0').value,'world');
    const role = ui.get('role-0');
    role.value = 'character';
    role.onchange();
    await ui.click('save-rules-0');
    assert.match(ui.get('toggle-0').textContent,/人物面板.*世界书/);
    assert.deepEqual(ui.value.items[0].origin,original.origin);
    assert.equal(ui.value.items[0].kind,'world');
    assert.deepEqual(replacements(ui.value,preferences.read().value),[]);
    assert.deepEqual(targets(ui.value,preferences.read().value),[]);
    assert.equal(validate(ui.value),true);
    for (const item of [manual,copyOf(character,'c')])
        assert.throws(() => validate({items:[{...item,asPerson:true}]}));
    assert.throws(() => validate({items:[{...original,asPerson:'true'}]}));
    assert.throws(() => validate({items:[original,{...original,id:'other',asPerson:true}]}),/来源/);
});

test('候选刚切换但旧窗口尚未销毁时，禁止填回和接受迟到资料', async () => {
    let live = true;
    const ui = editor({value:{items:[roleCard()]},confirm: spec => {
        if (spec.title === '确认本次改写？') live = false;
        return true;
    },extra:{
        assertActive() { if (!live) throw Error('候选已切换'); },
        host:{input:() => ({value:'保留',token:0}),setInput:() => assert.fail('不应触碰另一条候选')},
    }});
    await ui.click('structure-0');
    ui.input('field-1-0','森林');
    await ui.click('append-1-0');
    assert.equal(ui.value.items[0].text,roleCard().text);
    assert.equal(ui.updates.length,1);
});

test('按次参考重新生成需要重新选择，释放窗口会取消尚未结束的请求', async () => {
    const prompts = [], pending = Promise.withResolvers(), queued = Promise.withResolvers();
    const extra = { references:{pick:async () => ({
        items:[{title:'所选',text:'本次摘录'}],assertActive() {}, verify: async () => {},
    })},host:{generate:async (prompt,{signal}) => {
        prompts.push(prompt);
        if (prompts.length === 1) return '{"title":"甲","text":"喜好：草原"}';
        queued.resolve(signal);
        return pending.promise;
    }}};
    const ui = editor({extra});
    await ui.click('add-character');
    ui.input('request-0','整理');
    await ui.click('pick-0');
    await ui.click('generate-0');
    const result = ui.click('generate-0');
    const signal = await queued.promise;
    assert.match(prompts[0],/本次摘录/);
    assert.doesNotMatch(prompts[1],/本次摘录/);
    ui.close();
    assert.equal(signal.aborted,true);
    pending.resolve('{"title":"乙","text":"喜好：森林"}');
    await result;
    assert.equal(ui.updates.length,1);
});

test('设置单独保存默认署名，不产生名单授权，偏好冲突不覆盖他处保存', async () => {
    const preferences = preferenceStore();
    const ui = editor({value:{items:[roleCard()]}, extra:{preferences}});
    await ui.click('structure-0');
    ui.input('by-0','署名甲');
    ui.tick('remember-by-0');
    ui.tick('story-0');
    await ui.click('save-rules-0');
    const prefs = preferences.read().value;
    assert.equal(ui.get('by-0').value,'署名甲');
    assert.deepEqual(prefs.ask, {by:'署名甲',story:true});
    assert.deepEqual(prefs.panels[0].editors,[]);
    assert.doesNotMatch(JSON.stringify(ui.value),/署名甲/);
    await preferences.write({panels:[]},1);
    ui.tick('send-0');
    await ui.click('save-rules-0');
    assert.match(ui.warnings.at(-1).text,/设置已变化/);
    assert.deepEqual(preferences.read().value,{panels:[]});
});

function preferenceStore() {
    let state = {value:null,version:0};
    return { read:() => structuredClone(state), async write(value, version) {
        if (version !== state.version) throw Error('设置版本冲突');
        state = {value:structuredClone(value),version:version + 1};
        return {version:state.version};
    }};
}
const roleCard = () => ({ ...manual, title:'虞安', kind:'character', text:'性格:[\n喜好: 海风\n]\n外貌:[\n眼睛: 蓝\n]' });

test('手动署名不需名单，聊天原有输入保留，应用设置与故事进度独立，锁定不妨碍手动更改', async () => {
    let draft = '原输入';
    const preferences = preferenceStore();
    const ui = editor({value: {items:[roleCard()]},extra:{preferences,host:{
        input:() => ({value:draft,token:draft}),
        setInput:(text,token) => { assert.equal(token,draft); draft = text; },
    }}});
    await ui.click('structure-0');
    ui.tick('enabled-0');
    ui.tick('propose-0');
    await ui.click('add-actor-0');
    ui.input('actor-0-0','记录员');
    ui.tick('scope-0-0-0');
    ui.tick('lock-0-0');
    const method = ui.get('method-0');
    method.value = 'ability';
    method.onchange();
    ui.input('detail-0','画卷');
    await ui.click('save-rules-0');
    assert.equal(preferences.read().value.panels[0].editors[0].name,'记录员');
    assert.doesNotMatch(JSON.stringify(ui.value),/记录员/);
    assert.equal(ui.updates.length,1);
    ui.input('by-0','署名甲');
    ui.input('field-1-0','木棉');
    await ui.click('append-1-0');
    assert.match(draft,/^原输入\n【面板改写】署名甲.*画卷.*海风.*木棉/);
    assert.match(ui.value.items[0].text,/木棉/);
    assert.doesNotMatch(JSON.stringify(preferences.read()), /署名甲/);
    assert.equal(validate(ui.value),true);
    await ui.click('revert-1-0');
    assert.equal(ui.value.items[0].text,roleCard().text);
    assert.equal(ui.updates.length,3);
});

test('锁定、署名和当前版本约束当次 AI 草稿，模型不能冒名或修改未选字段', async () => {
    const preferences = preferenceStore();
    let prompt;
    const ui = editor({value:{items:[roleCard()]},extra:{preferences,host:{
        async generate(text,{assertActive}) {
            assertActive();
            prompt = text;
            return JSON.stringify([{id:0,before:'海风',after:'山林',by:'冒名者'}]);
        },
    }}});
    await ui.click('structure-0');
    ui.tick('lock-2-0');
    await ui.click('save-rules-0');
    ui.input('by-0','主角');
    ui.input('request-0','改喜好');
    await ui.click('generate-0');
    assert.doesNotMatch(prompt,/眼睛|蓝/);
    assert.match(prompt,/海风/);
    assert.equal(ui.value.items[0].text,roleCard().text);
    await ui.click('use-0');
    assert.match(ui.warnings.at(-1).text,/勾选/);
    ui.tick('suggest-0-0');
    await ui.click('use-0');
    const item = ui.value.items[0];
    assert.match(item.sheet.log[0],/主角/);
    assert.doesNotMatch(item.sheet.log[0],/冒名者/);
    assert.equal(item.text,roleCard().text.replace('海风','山林'));
    assert.equal(ui.get('suggest-0-0'),undefined);
});

test('生成后撤权、确认时重设偏好、切走页面或修改聊天输入，均不覆盖资料', async () => {
    for (const mode of ['revoke','late','abort','input']) {
        const preferences = preferenceStore();
        let draft = '原稿';
        const ui = editor({value:{items:[roleCard()]},confirm: async spec => {
            if (spec.title !== '确认本次改写？') return true;
            if (mode === 'late') await preferences.write({},0);
            if (mode === 'abort') ui.abort();
            if (mode === 'input') draft = '用户又输入';
            return true;
        },extra:{preferences,host:{
            input:() => ({value:draft,token:draft}),
            setInput:(text,token) => { if (token !== draft) throw Error('输入变化'); draft = text; },
            generate:async () => '[{"id":0,"before":"海风","after":"山林"}]',
        }}});
        await ui.click('structure-0');
        ui.input('request-0','改喜好');
        await ui.click('generate-0');
        ui.tick('suggest-0-0');
        if (mode === 'revoke') await preferences.write({},0);
        await ui.click('use-append-0');
        assert.equal(ui.value.items[0].text,roleCard().text);
        assert.equal(draft,mode === 'input' ? '用户又输入' : '原稿');
        assert.equal(ui.updates.length,1);
    }
});

test('按次选择参考与聊天生成新资料，校验引用且先核对后采用，失效或返回迟到均不采用', async () => {
    for (const mode of ['ok','expired','abort','draft']) {
        let available = true;
        const extra = { references:{pick:async () => ({
            items:[{title:'参考',text:'选中内容',id:'内部标识'}],
            assertActive() { if (!available) throw Error('引用已失效'); }, verify:async () => {},
        })}, host:{
            recent:() => [{name:'旅客',text:'当前摘录'}], generate: async text => {
                assert.match(text,/选中内容/);
                assert.match(text,/当前摘录/);
                assert.doesNotMatch(text,/内部标识/);
                if (mode === 'abort') ui.abort();
                if (mode === 'draft') ui.input('text-0','用户临时手写');
                return JSON.stringify({title:'海港',text:'天气: 晴'});
            }
        }};
        const ui = editor({extra});
        await ui.click('add-world');
        await ui.click('pick-0');
        ui.input('request-0','整理海港');
        ui.tick('recent-0');
        await ui.click('generate-0');
        assert.ok(!ui.value.items[0].sheet);
        if (mode === 'expired') available = false;
        if (mode === 'expired' || mode === 'ok') await ui.click('use-new-0');
        assert.equal(!!ui.value.items[0].sheet, mode === 'ok');
        if (mode === 'ok') assert.equal(validate(ui.value), true);
        if (mode === 'draft') assert.equal(ui.value.items[0].text,'用户临时手写');
    }
});

test('批量导入同名世界书整批复核，刷新匹配原文不改变分区和手改', async () => {
    for (const stale of [false,true]) {
        const rows = [world,{ ...world,id:'乙',text:'出发：海港' }];
        const ui = editor({host:() => rows});
        await ui.click('import-world');
        ui.tick('pick-source-0');
        ui.tick('pick-source-1');
        if (stale) rows.pop();
        await ui.click('batch');
        assert.equal(ui.value.items.length,stale ? 0 : 2);
        if (stale) continue;
        ui.input('text-0','时间：明早');
        await ui.click('structure-0');
        rows[0] = {...world,text:'车站：南站'};
        await ui.click('match-0');
        const item = ui.value.items[0];
        assert.equal(item.matching,'车站：南站');
        assert.equal(item.baseline.text,world.text);
        assert.equal(item.text,'时间：明早');
        assert.equal(validate(ui.value),true);
    }
});

test('手工创建嵌套、删除分组后找回初始子项，保留其他改动和只读模式', async () => {
    const ui = editor({value:{items:[roleCard()]}});
    await ui.click('structure-0');
    ui.tick('edit-0');
    ui.input('new-name-2-0','身高');
    ui.input('new-value-2-0','170');
    await ui.click('new-field-2-0');
    ui.tick('edit-0');
    await ui.click('drop-0-0');
    assert.doesNotMatch(ui.value.items[0].text,/海风/);
    await ui.click('recover-0-0');
    assert.match(ui.value.items[0].text,/海风.*身高：170/s);
    assert.equal(validate(ui.value),true);
    const history = editor({value:ui.value,readOnly:true});
    assert.equal([...history.root.all()].some(n => n.tagName === 'button'),false);
});
