import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/status/index.js';
import { readSharedTemplates, sharedRecord, validateSharedLibrary } from '../apps/status/templates.js';
import { mount } from './scene-harness.mjs';
import { pages } from '../ui/pages.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const empty = () => ({ groups: [] });
const sample = (text = '私有内容') => ({ groups: [{ id: 'original-group', title: '小鹿', fields: [
    { id: 'f1', name: '备注', type: 'text', value: text },
    { id: 'f2', name: '余额', type: 'number', value: '1200' },
    { id: 'f3', name: '出行', type: 'boolean', value: true },
    { id: 'f4', name: '行李', type: 'list', value: ['信件'] },
    { id: 'f5', name: '进度', type: 'progress', value: { current: '5', max: '8' } },
] }] });
const item = () => ({ name: '人物近况', data: sample() });
const stored = () => ({ templates: [sharedRecord(item())] });
const values = data => data.groups[0].fields.map(f => f.value);

function memory(value = null) {
    const state = { value, version: '', reads: 0, writes: 0 };
    return {
        state,
        async read(signal) {
            assert.equal(signal.aborted, false);
            state.reads++;
            return structuredClone({ value: state.value, version: state.version });
        },
        async write(next, before, signal) {
            assert.equal(signal.aborted, false);
            if (before !== state.version) throw Error('其他窗口已经修改');
            validateSharedLibrary(next);
            state.value = structuredClone(next);
            state.version = String(++state.writes);
            return { version: state.version };
        },
    };
}

function setup(sharedLibrary, value = empty(), { prefs = {}, ...options } = {}) {
    const app = mount('status', mountEditor, value, {
        sharedLibrary, preferences: {
            read: () => ({ value: prefs, version: 0 }),
            async write(next, version) { prefs = next; return { version: version + 1 }; },
        },
        ...options,
    });
    return {
        ...app, prefs: () => prefs,
        async press(id) { app.click(id); await tick(); },
        async scope(id) { app.fill('template-scope', id); await tick(); },
        saveAs(name) { app.el('template-name').value = name; return this.press('template-save'); },
    };
}

test('共用模板严格限定数据形态、初值、唯一名称和 UTF-8 总容量', () => {
    const source = stored();
    assert.equal(validateSharedLibrary(source), true);
    assert.deepEqual(values(source.templates[0]), ['', '0', false, [], { current: '0', max: '100' }]);
    assert.deepEqual(values(readSharedTemplates({ templates: [sharedRecord(item(), true)] })[0].data), values(sample()));
    for (const change of [
        s => { s.locked = []; },
        s => { s.templates.push(s.templates[0]); },
        s => { s.templates[0].rules = []; },
        s => { s.templates[0].groups[0].id = 'old'; },
        s => { s.templates[0].groups[0].fields[0].id = 'old'; },
        s => { s.templates[0].groups[0].fields[1].value = 'NaN'; },
        s => { s.templates[0].groups[0].fields[3].value.remind = []; },
        s => { s.templates[0].groups[0].fields[4].value.secret = true; },
        s => { s.templates[0].groups[0].fields[4].value.current = '101'; },
    ]) {
        const value = stored();
        change(value);
        assert.throws(() => validateSharedLibrary(value));
    }
    source.templates[0].groups[0].fields[0].value = '旅'.repeat(2_800_000);
    assert.throws(() => validateSharedLibrary(source), /8 MiB/);
});

test('默认共用只存结构，预览无初值与草稿，另一聊天补缺保留旧值且不带授权', async () => {
    const api = memory();
    const prefs = { remind:['f1'], locked:['f1'], rules:[{ title:'测试', role:'', body:'秘密规则', mode:'both', enabled:true }] };
    const a = setup(api, sample('未保存'), { prefs, saved: sample() });
    assert.equal(api.state.reads, 0);
    await a.press('open-templates');
    assert.equal(a.el('template-scope').value, 'shared');
    assert.equal(a.el('template-values').checked, false);
    await a.saveAs(item().name);
    assert.deepEqual(api.state.value, stored());
    assert.doesNotMatch(a.questions.at(-1).preview, /私有|未保存|信件|1200|秘密规则/);
    assert.doesNotMatch(JSON.stringify(api.state.value), /"id"|original-group|locked|remind|rules|f1/);
    assert.deepEqual(a.prefs(), prefs);
    const board = sample('保留');
    board.groups[0].fields.length = 1;
    const b = setup(api, board);
    await b.press('open-templates');
    assert.match(b.el('template-preview').textContent, /小鹿/);
    await b.press('template-fill');
    assert.deepEqual(values(b.value), ['保留', '0', false, [], { current:'0', max:'100' }]);
    assert.equal(b.value.groups[0].fields[0].id, 'f1');
    assert.ok(b.value.groups[0].fields.slice(1).every(f => f.id.startsWith('status')));
    assert.deepEqual(b.prefs(), {});
    const old = structuredClone(b.value);
    await a.press('template-delete');
    assert.deepEqual(api.state.value.templates, []);
    assert.deepEqual(b.value, old);
    assert.equal(a.changes.length, 0);
});

test('本聊专用、旧模板一键复制与显式保留初值，只在用户确认后更新共用库', async () => {
    const api = memory();
    const a = setup(api, sample('未存草稿'), { prefs: { templates: [item()] }, saved: sample('刚保存') });
    await a.press('open-templates');
    await a.scope('local');
    assert.match(a.el('template-preview').textContent, /私有内容/);
    await a.saveAs('本聊天');
    assert.equal(a.prefs().templates.length, 2);
    assert.equal(api.state.writes, 0);
    a.fill('template-select', '0');
    a.fill('template-values', true);
    await a.press('template-share');
    assert.equal(a.el('template-scope').value, 'shared');
    assert.deepEqual(values(api.state.value.templates[0]), values(item().data));
    assert.match(a.questions.at(-1).preview, /私有内容/);
    assert.equal(a.el('template-values').checked, false);
    assert.equal(a.prefs().templates.length, 2);
    const b = setup(api);
    await b.press('open-templates');
    await b.press('template-replace');
    assert.deepEqual(values(b.value), values(sample()));
    assert.notEqual(b.value.groups[0].id, 'original-group');
    a.fill('template-values', true);
    await a.press('template-update');
    assert.equal(values(api.state.value.templates[0])[0], '刚保存');
    assert.equal(values(b.value)[0], '私有内容');
    assert.equal(values(a.prefs().templates[0].data)[0], '私有内容');
    assert.doesNotMatch(JSON.stringify(api.state.value), /未存草稿/);
});

test('拒绝同名覆盖、确认时资料失效、读写冲突与过期应用，重读可恢复', async () => {
    const api = memory(stored());
    const a = setup(api, sample()), b = setup(api);
    await a.press('open-templates');
    await b.press('open-templates');
    await a.saveAs(item().name);
    assert.match(a.notices.at(-1).s, /同名/);
    assert.equal(api.state.writes, 0);
    await a.saveAs('另一份');
    await b.press('template-delete');
    assert.match(b.notices.at(-1).s, /其他窗口/);
    assert.equal(api.state.value.templates.length, 2);
    await b.press('template-refresh');
    await a.press('template-delete');
    await b.press('template-replace');
    assert.match(b.el('template-status').textContent, /已变化/);
    assert.equal(b.changes.length, 0);
    await b.press('template-refresh');
    assert.match(b.el('template-preview').textContent, /小鹿/);
    let valid = true;
    const c = setup(api, sample(), {
        assertActive() { if (!valid) throw Error('已撤权'); },
        confirm: () => { valid = false; return true; },
    });
    await c.press('open-templates');
    await c.saveAs('不应保存');
    assert.match(c.notices.at(-1).s, /已撤权/);
    assert.equal(api.state.writes, 2);
});

test('导出前核对读取授权，失效后移除旧预览且仍可打开旧本地模板', async () => {
    const api = memory(stored());
    const app = setup(api, empty(), { prefs: { templates:[item()] } });
    await app.press('open-templates');
    api.read = async () => { throw Error('访问已失效'); };
    await app.press('template-export');
    assert.equal(app.el('template-json').value, '');
    assert.equal(app.el('template-preview'), undefined);
    assert.match(app.notices.at(-1).s, /失效/);
    await app.scope('local');
    assert.match(app.el('template-preview').textContent, /私有内容/);
});

test('拒绝或切聊时不提交，旧请求返回不会替换本地选择，历史只读不取模板', async () => {
    const api = memory(stored());
    const rejected = setup(api, sample(), { confirm: () => false });
    await rejected.press('open-templates');
    await rejected.saveAs('取消');
    await rejected.press('template-replace');
    assert.equal(rejected.changes.length, 0);
    const closed = setup(api, sample(), { confirm: () => { closed.controller.abort(); return true; } });
    await closed.press('open-templates');
    await closed.saveAs('切聊');
    assert.equal(api.state.writes, 0);
    let release;
    const late = setup({ read: () => new Promise(resolve => { release = resolve; }) },
        empty(), { prefs:{ templates:[item()] } });
    await late.press('open-templates');
    await late.scope('local');
    release({ value: stored(), version: '1' });
    await tick();
    assert.match(late.el('template-preview').textContent, /私有内容/);
    const calls = api.state.reads;
    const history = setup(api, sample(), { readOnly: true });
    assert.equal(history.el('templates'), undefined);
    assert.equal(api.state.reads, calls);
});

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
(dom ? test : test.skip)('分页空白状态一步选用共用模板，仅在确认后切到编辑页', async t => {
    const { window } = new dom.JSDOM('<main></main>');
    const root = window.document.querySelector('main'), api = memory(stored());
    const controller = new AbortController();
    let n = 0;
    const dispose = mountEditor(root, { value: empty(), signal: controller.signal, sharedLibrary: api, pages,
        newId: () => 'b' + ++n, change() {}, confirm: () => true, notice() {} });
    t.after(() => { dispose(); window.close(); });
    const get = id => root.querySelector('[data-testid="status-' + id + '"]');
    get('open-templates').click();
    await tick();
    assert.equal(get('templates').open, true);
    assert.equal(get('tab-settings').getAttribute('aria-selected'), 'true');
    assert.equal(api.state.reads, 1);
    get('template-fill').click();
    await tick();
    assert.equal(get('tab-edit').getAttribute('aria-selected'), 'true');
    assert.equal(get('value-0-1').value, '0');
});
