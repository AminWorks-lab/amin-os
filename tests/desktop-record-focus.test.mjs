import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, prefs } from './characters-dom.mjs';
import { catalog, contracts } from '../catalog.js';
import { openSession } from '../core/session.js';
import { createDirectory } from '../core/directory.js';
import { emptyRecord } from '../core/storage.js';
import { selection } from '../host/selection.js';
import { emptyGraph, apply, encode } from '../services/progress/model.js';

const modules = new Map();
for (const name of ['copies', 'status', 'information', 'organizations', 'scene', 'dice', 'journal']) {
    const pkg = catalog.find(row => row.manifest.id === 'amin.' + name);
    modules.set(name, { model: await pkg.loadModel(), editor: (await pkg.load()).mountEditor });
}
function samples() {
    const markup = (id, text) => ({ id, title: '同名', kind: 'world', text, origin: null, baseline: null });
    const entry = (id, situation) => ({ ...modules.get('organizations').model.blank(id), name: '同名', situation });
    const panel = (id, text) => ({ id, history: [], current: { kind: 'thing', mode: 'onward', name: '同名',
        fields: [{ ...modules.get('information').model.field('f' + id), label: '同字段', value: text }] }, draft: null });
    const make = modules.get('dice').model.makeRoll;
    const dice = modules.get('dice').model.empty();
    for (let i = 0; i < 14; i++) {
        dice.rolls.push(make(dice, { formula: '1d6', label: '同名' }, 'roll' + i, () => 4, 1000 + i));
        dice.actions.push({ id: 'act' + i, name: '同名', lines: ['往事' + i], rollId: null, createdAt: 1000 + i });
    }
    const a = panel('first', '甲稿'), b = panel('second', '乙稿');
    b.draft = { ...structuredClone(b.current), name: '未采用的编辑' };
    const notes = modules.get('journal').model;
    const journal = notes.empty();
    journal.records = Array.from({ length: 14 }, (_, i) => ({
        ...notes.record(i === 13 ? 'second' : 'same-' + i, 'memory', '同名'),
        body: i === 13 ? '乙稿' : '甲稿', person: '同名', tool: true,
    }));
    return {
        copies: { items: [markup('first', '甲稿'), markup('second', '乙稿')] },
        status: { groups: [
            { id: 'g1', title: '同组', fields: [{ id: 'first', name: '同名', type: 'text', value: '甲稿' }] },
            { id: 'g2', title: '同组', fields: [{ id: 'second', name: '同名', type: 'list', value: ['1','2','3','4','5','6','乙稿'] }] },
        ] },
        information: { panels: [a,b] },
        organizations: { entries: [entry('first', '甲稿'), entry('second', '乙稿')] },
        scene: { ...modules.get('scene').model.empty(), clock: 0 },
        dice, journal,
    };
}

function mount(name, focusId, extra = {}) {
    const value = samples()[name];
    assert.equal(modules.get(name).model.validate(value), true);
    const ui = fixture(name, modules.get(name).editor, value, { focusId, readOnly: true, ...extra });
    assert.deepEqual(value, samples()[name]);
    assert.deepEqual(ui.changes, []);
    return ui;
}

test('桌面引用的同名副本只展开指定 ID，不写入默认展开项，私有记录不定位', () => {
    const preferences = prefs({ focus: 'first' });
    const ui = mount('copies', 'second', { preferences });
    assert.equal(ui.get('card-1').open, true);
    assert.equal(ui.get('card-0').open, false);
    assert.ok(ui.get('card-1').contains(ui.get('focus')));
    assert.equal(preferences.read().version, 0);
    const hidden = mount('copies', 'second', { preferences: prefs({ privateCopies: ['second'], focus: 'second' }) });
    assert.ok(hidden.get('missing-focus'));
    assert.equal(hidden.get('card-1').open, false);
    assert.doesNotMatch(hidden.root.textContent, /乙稿/u);
});

test('折叠中的同名状态字段和长清单仅在本次跳转展开', () => {
    const preferences = prefs({ folded: ['g1','g2'] });
    const ui = mount('status', 'second', { preferences });
    assert.equal(ui.get('group-0').open, false);
    assert.equal(ui.get('group-1').open, true);
    assert.ok(ui.get('group-1').contains(ui.get('focus')));
    assert.equal(ui.get('value-1-0').children[0].open, true);
    ui.get('group-1').ontoggle();
    assert.equal(preferences.read().version, 0);
    assert.deepEqual(preferences.read().value.folded, ['g1','g2']);
});

test('信息面板定位已生效版本并保留草稿，势力与场景时钟准确选中', () => {
    const info = mount('information', 'second');
    assert.equal(info.get('select').value, 'second');
    assert.equal(info.root.flatten().some(node => node.open && node.textContent.includes('乙稿')), true);
    assert.match(info.root.textContent, /未采用的编辑/u);
    const org = mount('organizations', 'second');
    assert.equal(org.get('select').value, 'second');
    assert.equal(org.get('situation').value, '乙稿');
    assert.equal(mount('scene', 'clock').get('tab-clock').className, 'primary');
});

test('固定骰点和行动回执定位到六条以外，打开回执后仍可回到最新页', async () => {
    const history = mount('dice', 'roll1');
    assert.ok(history.get('history-0').parentNode.contains(history.get('focus')));
    assert.equal(history.get('history-0').textContent, modules.get('dice').model.references(history.value)[1].text);
    assert.equal(history.get('next').disabled, true);
    const receipt = mount('dice', 'act0');
    assert.ok(receipt.get('receipts').parentNode.open);
    assert.match(receipt.get('receipt-13').textContent, /往事0/u);
    assert.ok(receipt.get('receipt-13').parentNode.contains(receipt.get('focus')));
    await receipt.click('latest-actions');
    assert.match(receipt.get('receipt-0').textContent, /往事13/u);
    assert.deepEqual(receipt.changes, []);
});

test('人物卡和桌面共用档案的工具授权，定位正确页，撤权、遗忘和记忆换人均不展开', () => {
    const { model, editor } = modules.get('journal');
    const saved = samples().journal;
    const target = model.personOverview(saved, 'some-person', {}).at(-1);
    const ui = mount('journal', target.ref);
    assert.equal(ui.get('result-1').className, 'primary');
    assert.equal(ui.get('body').value, '乙稿');
    for (const patch of [{ tool: false, share: true, analysis: true }, { knowledge: 'forgotten' }, { person: '另一人' }]) {
        const other = structuredClone(saved);
        Object.assign(other.records.at(-1), patch);
        for (const [source, view] of [[saved, other], [other, saved]]) {
            const result = fixture('journal', editor, view, { saved: source, focusId: target.ref });
            assert.ok(result.get('missing-focus'));
            assert.equal(result.find('body'), undefined);
            assert.equal(result.find('focus'), undefined);
            assert.deepEqual(result.changes, []);
        }
    }
});

test('人物卡日程可定位，关闭分享或换人后不能靠旧 ID 展开', () => {
    const { model, editor } = modules.get('scene');
    const saved = { ...model.empty(), places: [{ ...model.place('place', '车站'), share: true }],
        plans: [{ id: 'meeting', person: '甲', place: 'place', enabled: true, days: [], start: 30, end: 75 }] };
    const focusId = model.personOverview(saved, 'person', {})[0].ref;
    const open = value => fixture('scene', editor, value, { saved, focusId, readOnly: true });
    assert.match(open(structuredClone(saved)).get('focus-plan').textContent, /甲.*车站/u);
    for (const value of [{ ...saved, places: [{ ...saved.places[0], share: false }] },
        { ...saved, plans: [{ ...saved.plans[0], person: '乙' }] }]) {
        const app = open(value);
        assert.ok(app.get('missing-focus'));
        assert.equal(app.find('focus-plan'), undefined);
    }
});

test('换到缺失该记录的候选时不按名称、序号或本地未保存记录猜测', () => {
    for (const [name, { model }] of modules) {
        const id = name === 'scene' ? 'clock' : name === 'dice' ? 'act0' : 'second';
        for (const view of [mount(name, 'missing'), mount(name, id, { saved: model.empty() })]) {
            assert.equal(view.find('focus'), undefined, name);
            assert.ok(view.find('missing-focus'), name);
            if (['information','organizations'].includes(name)) assert.equal(view.get('select').value, '');
        }
        assert.throws(() => mount(name, id, { assertActive() { throw Error('过期'); } }), /过期/u);
    }
});

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });

test('真实会话桌面搜索和磁贴产生的 ref 与 key 可直接定位，不提交内容或偏好', { skip: !dom }, async t => {
    const data = samples(), life = new AbortController(), { window } = new dom.JSDOM('<main></main>');
    t.after(() => { life.abort(); window.close(); });
    const root = window.document.querySelector('main'), key = 'desktop-focus';
    const context = { chat: [{ mes: '模拟候选' }] };
    const scope = { key, label: '模拟', context: () => context, assertActive() { life.signal.throwIfAborted(); } };
    const codecs = new Map([...modules].map(([name, row]) => ['amin.' + name, { ...row.model, schema: 1 }]));
    const { tokens } = selection(scope);
    const state = { ...emptyRecord(key), revision: 1, token: 'initial',
        preferences: { 'amin.status': { version: 1, value: { folded: ['g1', 'g2'] } } }, appearance: { live: [] } };
    let graph = emptyGraph(key);
    for (const [name, value] of Object.entries(data)) {
        const id = 'amin.' + name;
        graph = apply(graph, tokens, id, codecs, { head: graph.revision - 1, type: 'edit', value });
        state.apps[id] = { instance: 'test-' + name, enabled: true };
        if (name !== 'journal') state.appearance.live.push({ id, key: name === 'scene' ? 'clock' : name === 'dice' ? 'act0' : 'second' });
    }
    context.chat[0].mes = '另一候选';
    const other = structuredClone(data.information);
    other.panels[1].id = 'same-title-different-id';
    graph = apply(graph, selection(scope).tokens, 'amin.information', codecs, {
        head: -1, type: 'edit', value: other,
    });
    context.chat[0].mes = '模拟候选';
    const { raw, meta } = encode(graph, key, codecs);
    state.progress = meta;
    const storage = { load: async () => structuredClone(state), rawProgress: async () => raw,
        raw: async () => structuredClone(state), async commit() { throw Error('不应写入'); } };
    let commits = 0;
    const session = await openSession({ scope, directory: createDirectory(catalog, contracts), contracts,
        storage: { ...storage, commit(...args) { commits++; return storage.commit(...args); } },
        signal: life.signal, drafts: new Map(), confirm: async () => false, report() {}, changed() {}, committed() {} });
    const results = await session.search('乙稿');
    assert.deepEqual(results.map(r => r.ref), ['second','second','second','second','second']);
    const tiles = await session.tileData({ tiles: state.appearance.live });
    assert.equal(tiles.length, 6);
    for (const row of [...results, ...tiles]) {
        const close = await session.mount(row.id, root, { focusId: row.key ?? row.ref });
        const name = row.id.split('.')[1];
        const by = id => root.querySelector('[data-testid="' + name + '-' + id + '"]');
        if (name === 'scene') assert.equal(by('tab-clock').getAttribute('aria-selected'), 'true');
        else assert.ok(by('focus'), name + ' ' + root.textContent.slice(0,120));
        if (name === 'status') {
            assert.equal(by('tab-view').getAttribute('aria-selected'), 'true');
            assert.equal(by('value-1-0').closest('details').open, true);
            assert.equal(by('value-0-0').closest('details').open, false);
            assert.equal(by('value-1-0').closest('[hidden],[data-amin-offpage]'), null);
        }
        if (name === 'copies') assert.equal(by('card-1').open, true);
        if (name === 'dice') assert.ok(by('receipt-13').closest('details').open);
        close();
    }
    const prior = results.find(r => r.id === 'amin.information');
    context.chat[0].mes = '另一候选';
    const close = await session.mount(prior.id, root, { focusId: prior.ref });
    assert.ok(root.querySelector('[data-testid="information-missing-focus"]'));
    assert.equal(root.querySelector('[data-testid="information-select"]').value, '');
    assert.equal(root.querySelector('[data-testid="information-focus"]'), null);
    close();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(commits, 0);
});
