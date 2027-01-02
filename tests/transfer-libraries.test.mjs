import assert from 'node:assert/strict';
import test from 'node:test';
import { createDirectory } from '../core/directory.js';
import { catalog, contracts } from '../catalog.js';
import { checkCommit, emptyRecord } from '../core/storage.js';
import { openSession } from '../core/session.js';
import { restoreChat, exportLibraries } from '../services/transfer.js';
import { changePreset, changeShared, openShared, readLibrary } from '../apps/writing/library.js';
import { settingsOf } from '../apps/writing/draft.js';

const W = 'amin.writing', R = 'amin.reading';
const packet = value => ({ schema: 1, version: 4, value });
const file = data => new Blob([JSON.stringify(data)]);
const add = (previous, key, name, text) => changePreset(previous, key, 'save', { name, text }).value;
const library = word => add(add(null, 'writing', '节奏', word), 'content', '视角', word + '版');
const draft = () => ({ text: '草稿', settings: settingsOf({ writingId: 'preset-1', contentId: 'preset-2',
    recentStyles: ['preset-2', 'preset-1', 'gone'] }) });
const exportOf = value => exportLibraries({ preferences: { [W]: { value, version: 7 } } });

function fixture() {
    const state = emptyRecord('A');
    const data = { [W]: packet(draft()) };
    const backup = { format: 'amin-app-content/1', scope: 'A', data, libraries: exportOf(library('远方')) };
    state.preferences = { [W]: { value: library('本地'), version: 2 } };
    const writes = [], dialogs = [], drafts = new Map();
    const run = (options = {}) => restoreChat({
        file: file(backup), directory: createDirectory(catalog, contracts), current: () => state, drafts,
        scope: { key: 'A', label: '车站', assertActive() {} }, signal: new AbortController().signal,
        confirm: async dialog => { dialogs.push(dialog); return dialog.choices.map((_, i) => i); },
        save(values, check, preferences) { check(); writes.push({ values, preferences }); },
        ...options,
    });
    return { state, backup, writes, dialogs, run, drafts };
}

test('导出只投影有效的文风与内容风格，忽略其他应用、授权、回收箱和内部附加字段', () => {
    assert.deepEqual(exportLibraries(emptyRecord('A')), {});
    const value = library('合成');
    value.trash.writing = { name:'已删除', id:'old', text:'废稿' };
    value.writing[0].private = '其他字段';
    value.extra = '不携带';
    const exported = exportLibraries({ preferences: { [W]: { value, version: 6 }, 'amin.ai': { value:'连接' } },
        data: { [R]: { value:'音频' } }, grants: { [W]:'授权' } });
    assert.equal(exported[W].writing.length, 1);
    assert.equal(exported[W].content.at(-1).name, '视角');
    assert.doesNotMatch(JSON.stringify(exported), /废稿|已删除|其他字段|不携带|连接|音频|授权|trash|next|version/);
    exported[W].writing[0].name = '其他';
    assert.equal(value.writing[0].name, '节奏');
});

test('同号同名异文另存，正文、两类选择及最近标签一次重映射，重复导入无写入', async () => {
    const h = fixture(), before = structuredClone(h.state);
    await h.run();
    assert.equal(h.writes.length, 1);
    assert.equal(h.dialogs[0].choices.length, 2);
    assert.match(h.dialogs[0].detail, /不选预设库时/);
    const { values, preferences } = h.writes[0];
    const writing = values[W].settings, lib = readLibrary(preferences[W]);
    assert.equal(lib.writing[0].text, '本地');
    assert.equal(lib.writing.find(row => row.id === writing.writingId).text, '远方');
    assert.equal(lib.content.find(row => row.id === writing.contentId).text, '远方版');
    assert.match(lib.writing.at(-1).name, /导入/);
    assert.deepEqual(writing.recentStyles, [writing.contentId, writing.writingId]);
    assert.deepEqual(h.state, before);
    h.state.preferences[W].value = lib;
    h.state.data[W] = packet(values[W]);
    assert.match(await h.run({ confirm: assert.fail }), /未修改/);
    assert.equal(h.writes.length, 1);
});

test('自动改名不会占据源库的另一项同文标题，导入后两项仍可分别选中', async () => {
    const h = fixture();
    const source = add(library('远方'),'writing','节奏 导入 1','远方');
    h.backup.libraries = exportOf(source);
    h.backup.data[W].value.settings.recentStyles = ['preset-1','preset-3'];
    await h.run();
    const { values, preferences } = h.writes[0];
    assert.deepEqual(preferences[W].writing.map(row => row.name), ['节奏','节奏 导入 2','节奏 导入 1']);
    assert.equal(values[W].settings.recentStyles.length, 2);
});

test('只选正文时不把旧引用接到本地同编号异文，老文件保留模仿近文，支持已有同文异号', async () => {
    const h = fixture();
    await h.run({ confirm: () => [1] });
    const { values, preferences } = h.writes[0];
    assert.deepEqual(preferences, {});
    assert.deepEqual(values[W].settings, settingsOf({}));
    delete h.backup.libraries;
    h.backup.data[W].value.settings.writingId = 'sample';
    await h.run();
    assert.deepEqual(h.writes[1].values[W].settings, settingsOf({ writingId: 'sample' }));
    const original = library('本地');
    original.writing[0].id = 'other';
    h.backup.libraries = exportOf(original);
    h.backup.data[W].value.settings.writingId = 'other';
    await h.run();
    assert.equal(h.writes[2].values[W].settings.writingId, 'preset-1');
});

test('仅有预设库也能确认导入，不借用遗留草稿的孤立编号，不改原稿，取消时不写', async () => {
    const h = fixture();
    delete h.backup.data[W];
    h.state.preferences = {};
    h.state.data[W] = packet(draft());
    await h.run({ confirm: () => false });
    assert.equal(h.writes.length, 0);
    await h.run();
    assert.equal(h.dialogs[0].choices.length, 1);
    assert.deepEqual(h.writes[0].values, {});
    const lib = h.writes[0].preferences[W];
    assert.ok(![...lib.writing, ...lib.content].some(row => ['preset-1','preset-2'].includes(row.id)));
    assert.equal(lib.writing[0].text, '远方');
});

test('异聊、伪造预设、重复编号、密钥和夹带授权整批拒绝', async () => {
    for (const change of [
        b => b.scope = 'B',
        b => b.libraries[W].grants = {},
        b => b.libraries[W].writing[0].apiKey = '不可携带',
        b => b.libraries[W].writing[0].text = 'Bearer ' + 'x'.repeat(18),
        b => b.libraries[W].content[0].id = b.libraries[W].writing[0].id,
        b => b.libraries[W].content = null,
        b => b.libraries[W].format = 'other',
        b => b.libraries = [],
    ]) {
        const h = fixture();
        change(h.backup);
        await assert.rejects(h.run(), err => ['FILE','SCOPE'].includes(err.code));
        assert.equal(h.dialogs.length + h.writes.length, 0);
    }
});

test('任一楼层有未存草稿都跳过写作和预设，确认后或提交时出现新稿与库变更则中止', async () => {
    const h = fixture();
    const memory = { floorDrafts: new Map([['u', { text:'未保存' }]]) };
    h.drafts.set(W, { memory });
    assert.match(await h.run(), /未保存/);
    assert.equal(h.dialogs.length, 0);
    memory.floorDrafts.clear();
    await assert.rejects(h.run({ confirm() { memory.floorDrafts.set('v',{}); return [0]; } }), { code:'DIRTY' });
    memory.floorDrafts.clear();
    await assert.rejects(h.run({ save(_values, check) { memory.floorDrafts.set('w',{}); check(); } }), { code:'DIRTY' });
    memory.floorDrafts.clear();
    await assert.rejects(h.run({ confirm() { h.state.preferences[W].version++; return [1]; } }), { code:'CONFLICT' });
    assert.equal(h.writes.length, 0);
});

test('朗读恢复保留服务增益与停顿设置，拒绝越界和云连接配置', async () => {
    for (const engine of ['local', 'legacy']) {
        const h = fixture();
        const voice = { text:'朗读', engine, volume:1.5, dialogueVolume:2, pauseMs:3000, dialoguePauseMs:5000 };
        h.backup.data = { [R]: packet(voice) };
        delete h.backup.libraries;
        await h.run();
        assert.deepEqual(h.writes[0].values[R], voice);
        for (const patch of [{ volume:2.01 }, { dialoguePauseMs:5001 }, { secret:'不导入' }, { cloud:{} }]) {
            h.backup.data[R] = packet({ ...voice, ...patch });
            await assert.rejects(h.run(), { code:'FILE' });
        }
        assert.equal(h.writes.length, 1);
    }
});

async function live(t, initial) {
    const life = new AbortController();
    t.after(() => life.abort());
    const h = { saved: structuredClone(initial), commits: 0 };
    h.session = await openSession({
        scope: { key: initial.key, label:'车站', assertActive() { life.signal.throwIfAborted(); } },
        directory: createDirectory(catalog, contracts), contracts, signal: life.signal,
        storage: {
            load: async () => structuredClone(h.saved),
            async commit(prior, next, check) {
                checkCommit(prior, next, h.saved);
                check();
                if (h.fail) throw Error('模拟写入失败');
                h.commits++;
                h.saved = structuredClone(next);
            },
        },
        drafts: new Map(), changed() {}, committed() {}, report() {},
        confirm: dialog => dialog.choices.map((_, i) => i),
    });
    return h;
}

test('原聊天导回共用文风和内容预设的选择与最近使用，不带共用正文，也不会把同序号的预设认错', async t=>{
    const {value:empty} = await openShared({read:async()=>({version:'',value:null})});
    const one = changeShared(empty,'writing','save',{name:'轻声',text:'共用的文风原文'});
    const two = changeShared(one.value,'content','save',{name:'纪实',text:'共用的内容原文'});
    const other = changeShared(empty,'writing','save',{name:'轻声',text:'其他设备的预设'});
    assert.notEqual(one.id,other.id);
    const selection = settingsOf({writingId:one.id,contentId:two.id,recentStyles:[two.id,one.id]});
    const state = emptyRecord('A');
    state.data[W] = packet({text:'车站',settings:selection});
    const a = await live(t,state);
    const backup = await a.session.exportAll();
    assert.doesNotMatch(JSON.stringify(backup),/轻声|共用的文风原文|共用的内容原文|其他设备的预设/);
    assert.match(await a.session.restoreChat(file(backup)),/内容已相同/);
    assert.equal(a.commits,0);
    const b=await live(t,emptyRecord('A'));
    await b.session.restoreChat(file(backup));
    assert.deepEqual(b.saved.data[W].value.settings,selection);
    assert.equal(b.saved.preferences?.[W],undefined);
    const invalid=structuredClone(backup);
    invalid.data[W].value.settings={writingId:two.id,contentId:one.id,recentStyles:['shared-1']};
    await b.session.restoreChat(file(invalid));
    assert.deepEqual(b.saved.data[W].value.settings,{writingId:'',contentId:'',recentStyles:[]});
    invalid.libraries=exportOf(library('合成'));
    invalid.libraries[W].writing[0].id=one.id;
    await assert.rejects(b.session.restoreChat(file(invalid)),{code:'FILE'});
});

test('真实会话在没有草稿时只导出库，导回未安装的聊天一次提交，排除 AI 和其他存储', async t => {
    const state = emptyRecord('A');
    state.data['amin.ai'] = packet({ base:'隐私地址', key:'隐私字段' });
    state.data['amin.extensions'] = packet({ form:'隐私表单' });
    state.preferences = { [W]: { version: 6, value: library('旧文风') },
        [R]: { version: 1, value:{ cloud:'隐私连接' } } };
    const a = await live(t,state);
    const backup = await a.session.exportAll();
    assert.deepEqual(backup.data,{});
    assert.doesNotMatch(JSON.stringify(backup), /隐私|amin\.ai|amin\.extensions/);
    assert.equal(backup.libraries[W].writing[0].text, '旧文风');
    const b = await live(t,emptyRecord('A'));
    await b.session.restoreChat(file(backup));
    assert.equal(b.commits,1);
    assert.deepEqual(b.saved.apps,{});
    assert.deepEqual(b.saved.data,{});
    assert.equal(b.saved.preferences[W].version,1);
    assert.equal(b.saved.preferences[W].value.writing[0].text,'旧文风');
    assert.deepEqual((await b.session.exportAll()).libraries, backup.libraries);
});

test('真实会话的库、正文及朗读设置同一事务保存，失败不改原件，重试保留同号不同内容的本地定义', async t => {
    const old = emptyRecord('A');
    old.preferences = { [W]:{ version:3, value:library('另一版本') } };
    old.data[W] = packet(draft());
    old.data[R] = packet({ text:'朗读', engine:'legacy', volume:2, dialoguePauseMs:5000 });
    const original = await live(t,old);
    const backup = await original.session.exportAll();
    const local = emptyRecord('A');
    local.preferences = { [W]:{ version:1, value:library('我的版本') } };
    const h = await live(t,local);
    h.fail = true;
    await assert.rejects(h.session.restoreChat(file(backup)), /模拟写入失败/);
    assert.deepEqual(h.saved,local);
    h.fail = false;
    await h.session.restoreChat(file(backup));
    assert.equal(h.commits,1);
    assert.equal(h.saved.data[W].version,1);
    assert.equal(h.saved.preferences[W].version,2);
    const rows = h.saved.preferences[W].value.writing;
    assert.equal(rows.length,2);
    assert.equal(rows[0].text,'我的版本');
    assert.equal(rows.find(row => row.id === h.saved.data[W].value.settings.writingId).text,'另一版本');
    assert.deepEqual(h.saved.data[R].value, old.data[R].value);
    assert.match(await h.session.restoreChat(file(backup)), /未修改/);
    assert.equal(h.commits,1);
});
