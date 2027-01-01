import assert from 'node:assert/strict';
import test from 'node:test';
import { promptPresets } from '../ui/prompt-presets.js';
import { createShell } from '../ui/shell.js';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { emptyRecord } from '../core/storage.js';
import { openSession } from '../core/session.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const run = (name, body) => test('正文来源清单 · ' + name, { skip: !dom }, body);
const app = (id, state) => ({ id: 'amin.' + id, name: id, promptSource: true, compatible: true,
    installed: true, enabled: true, promptEnabled: false, private: '不应存储的资料', ...state });
const list = () => [app('characters', { promptEnabled: true }), app('journal'), app('map', { enabled: false }),
    app('effects', { installed: false, enabled: false }), app('status', { compatible: false }), app('scene'),
    app('writing', { promptSource: false })];
const empty = () => ({ version: '', value: null });
const preset = (name, ...apps) => ({ name, apps: apps.map(id => 'amin.' + id) });
const tick = () => new Promise(resolve => setImmediate(resolve));

async function room(t, { disk = empty(), items = list(), anonymous = false } = {}) {
    const { window } = new dom.JSDOM('<main></main>'), life = new AbortController();
    const root = window.document.querySelector('main');
    t.after(() => { life.abort(); window.close(); });
    const element = (tag, classes = '', text = '') => {
        const node = window.document.createElement(tag);
        node.className = classes;
        node.textContent = text;
        return node;
    };
    const ui = { element, label: (text, cls) => element('span', cls, text), box: cls => element('div', cls),
        button(id, text, click, cls) {
            const node = element('button', cls, text);
            node.dataset.testid = id;
            node.onclick = click;
            return node;
        } };
    const get = id => root.querySelector('[data-testid="prompt-library-' + id + '"]');
    const h = { life, disk, get, items, asks: [], writes: [], requests: [], reports: [], confirm: () => true,
        allowed: false, click: id => get(id).onclick(), check: id => get('app-amin.' + id).click(),
        name(text) { get('name').value = text; get('name').oninput(); } };
    const api = {
        async read() { return structuredClone(disk); },
        async write(value, version, signal) {
            assert.equal(signal.aborted, false);
            if (version !== disk.version) throw Object.assign(Error('清单库已变化，请刷新。'), { code: 'CONFLICT' });
            disk.value = structuredClone(value);
            h.writes.push(value);
            disk.version += 'v';
            return { version: disk.version };
        },
        async confirm(request) { h.asks.push(request); return h.confirm(request); },
    };
    const session = {
        promptPresets: anonymous ? undefined : api, snapshot: () => ({ apps: items }),
        async enablePrompts(ids, signal) {
            assert.equal(signal.aborted, false);
            h.requests.push(ids);
            if (h.allowed) for (const item of items) if (ids.includes(item.id)) item.promptEnabled = true;
            return h.allowed;
        },
    };
    h.mount = async () => {
        root.replaceChildren();
        promptPresets(ui, root, { items, session, signal: life.signal, report: row => h.reports.push(row) });
        const panel = root.querySelector('details');
        panel.open = true;
        panel.ontoggle();
        await tick();
    };
    await h.mount();
    return h;
}

run('同账号跨聊天载入只修改草案，明确预览后仅新增可用项，未勾选来源保持原样', async t => {
    const a = await room(t);
    await a.click('current');
    a.check('characters');
    for (const key of ['journal', 'map', 'effects', 'status', 'scene']) a.check(key);
    a.name('日常');
    await a.click('save');
    assert.deepEqual(a.disk.value, { items: [preset('日常', 'journal', 'map', 'effects', 'status', 'scene')] });
    assert.equal(a.requests.length, 0);
    const b = await room(t, { disk: a.disk });
    assert.equal(b.get('app-amin.journal').checked, false);
    await b.click('load');
    assert.deepEqual(b.requests, []);
    assert.match(b.get('counts').textContent, /可新增 2.*暂不可用 3/);
    for (const [key, state] of [['map', '已停用'], ['effects', '未安装'], ['status', '版本不兼容']])
        assert.ok(b.get('app-amin.' + key).parentElement.textContent.includes(state));
    await b.click('apply');
    assert.deepEqual(b.requests, [['amin.journal', 'amin.scene']]);
    assert.equal(b.reports.length, 0);
    assert.equal(b.items[1].promptEnabled, false);
    b.allowed = true;
    await b.click('apply');
    assert.deepEqual(b.items.filter(row => row.promptEnabled).map(row => row.id),
        ['amin.characters', 'amin.journal', 'amin.scene']);
    assert.equal(b.get('apply').disabled, true);
    assert.equal(a.items[1].promptEnabled, false);
    assert.equal(b.writes.length, 0);
});

run('从已有授权取名保存，管理多份，覆盖及删除均需再次确认', async t => {
    const h = await room(t);
    await h.click('current');
    h.name('A');
    await h.click('save');
    h.name('B');
    h.check('journal');
    await h.click('save');
    assert.deepEqual(h.disk.value.items, [preset('B', 'characters', 'journal'), preset('A', 'characters')]);
    h.name('Ａ');
    h.confirm = () => false;
    await h.click('save');
    assert.equal(h.asks.at(-1).dangerous, true);
    assert.match(h.asks.at(-1).preview, /原清单[\s\S]+新清单/);
    assert.equal(h.writes.length, 2);
    h.confirm = () => true;
    await h.click('save');
    assert.equal(h.disk.value.items.length, 2);
    h.get('select').value = 'B';
    h.confirm = () => false;
    await h.click('delete');
    assert.equal(h.writes.length, 3);
    h.confirm = () => true;
    await h.click('delete');
    assert.deepEqual(h.disk.value.items, [preset('Ａ', 'characters', 'journal')]);
    assert.deepEqual(h.requests, []);
});

run('目录缺失和不支持来源仍可核对，刷新保留草案，切换聊天不继承勾选', async t => {
    const disk = { version: 'a', value: { items: [preset('组合', 'retired', 'writing', 'characters')] } };
    const h = await room(t, { disk });
    await h.click('load');
    assert.match(h.get('app-amin.retired').parentElement.textContent, /目录缺失/);
    assert.match(h.get('app-amin.writing').parentElement.textContent, /不支持/);
    assert.equal(h.get('apply').disabled, true);
    h.check('journal');
    await h.mount();
    assert.ok(h.get('app-amin.journal').checked);
    assert.equal((await room(t, { disk })).get('app-amin.journal').checked, false);
    await h.click('clear');
    assert.equal(h.get('save').disabled, true);
    assert.equal(h.items[0].promptEnabled, true);
});

run('其他窗口改写和确认中离开聊天均不覆盖清单', async t => {
    const h = await room(t);
    h.check('journal');
    h.name('甲');
    h.confirm = () => {
        Object.assign(h.disk, { version: 'new', value: { items: [preset('乙', 'scene')] } });
        return true;
    };
    await h.click('save');
    assert.equal(h.writes.length, 0);
    assert.ok(h.get('save').disabled);
    await h.click('refresh');
    assert.equal(h.get('select').value, '乙');
    assert.ok(h.get('app-amin.journal').checked);
    h.confirm = () => { h.life.abort(); return true; };
    await h.click('save');
    assert.deepEqual(h.disk.value.items, [preset('乙', 'scene')]);
    assert.equal(h.writes.length, 0);
});

run('异常附加字段、重复编号或名称、错误版本均停止写入，无法确认账号仍可手动核对', async t => {
    const item = preset('A', 'journal');
    for (const value of [{ items: [{ ...item, prompt: true }] }, { items: [item], model: 'private' },
        { items: [item, preset('Ａ', 'scene')] }, { items: [preset('A', 'scene', 'scene')] },
        { items: [{ name: 'A', apps: Object.assign(['amin.scene'], { token: 'private' }) }] },
        { items: [item], chat: 'private' }, null]) {
        const h = await room(t, { disk: { version: 'v', value } });
        h.check('journal');
        assert.equal(h.get('save').disabled, true);
        assert.equal(h.get('select'), null);
        assert.equal(h.writes.length, 0);
    }
    const h = await room(t, { anonymous: true });
    assert.equal(h.get('save'), null);
    h.check('scene');
    await h.click('apply');
    assert.deepEqual(h.requests, [['amin.scene']]);
});

run('实际桌面载入清单后只预览可新增项，取消或切换候选不落盘，确认只写一次', async t => {
    const { window } = new dom.JSDOM('<main></main>', { pretendToBeVisual: true });
    const directory = createDirectory(catalog, contracts), life = new AbortController();
    const shell = createShell({ document: window.document, directory });
    t.after(() => { life.abort(); shell.dispose(); window.close(); });
    const shadow = window.document.getElementById('amin-platform').shadowRoot;
    const get = id => shadow.querySelector('[data-testid="' + id + '"]');
    const key = 'A', chat = [{ mes: '绝不进入模板' }];
    const scope = { key, label: '甲', accountKey: 'account', context: () => ({ chat }), assertActive() {} };
    const record = { ...emptyRecord(key), revision: 1, token: 'version' };
    for (const id of ['amin.characters', 'amin.journal', 'amin.scene', 'amin.map'])
        record.apps[id] = { instance: id, enabled: id !== 'amin.map' };
    record.apps['amin.characters'].prompt = true;
    const writes = [];
    const storage = {
        async load() { return structuredClone(record); },
        async readLibrary(account, namespace) {
            assert.deepEqual([account, namespace], ['account', 'prompts']);
            return { version: 'scope', value: { items: [preset('清单', 'journal', 'scene', 'map', 'effects')] } };
        },
        async writeLibrary() { assert.fail('载入与启用都不应改写跨聊天清单'); },
        async commit(previous, next, check) { check(); writes.push(structuredClone(next)); },
    };
    const session = await openSession({ scope, storage, directory, contracts, signal: life.signal, drafts: new Map(),
        changed: shell.changed, report: shell.report, confirm: shell.confirm, openApp: shell.openApp });
    shell.setScope(scope, session, life.signal);
    await get('nav-link').onclick();
    const panel = get('prompt-library');
    panel.open = true;
    await get('prompt-library-refresh').onclick();
    await get('prompt-library-load').onclick();
    assert.equal(writes.length, 0);
    for (const step of ['cancel', 'swipe', 'allow']) {
        const task = get('prompt-library-apply').onclick();
        await tick();
        const preview = get('consent-preview').textContent;
        assert.match(preview, /剧情档案/);
        assert.match(preview, /场景与时间/);
        assert.doesNotMatch(preview, /地图|能力面板|人物卡|绝不进入模板/);
        if (step === 'swipe') chat[0].mes = '另一回复';
        get(step === 'cancel' ? 'consent-cancel' : 'consent-yes').click();
        await task;
        assert.equal(writes.length, step === 'allow' ? 1 : 0);
    }
    assert.deepEqual(Object.keys(writes[0].apps).filter(id => writes[0].apps[id].prompt),
        ['amin.characters', 'amin.journal', 'amin.scene']);
    assert.equal(get('prompt-library-apply').disabled, true);
    assert.ok(get('prompt-library-app-amin.journal').checked);
});

run('最近正文处理只在本聊天保留计数，消息重建和切换聊天均不带出标题与原因', async t => {
    const { window } = new dom.JSDOM('<main></main>', { pretendToBeVisual: true });
    const directory = createDirectory(catalog, contracts);
    const shell = createShell({ document: window.document, directory });
    const shadow = window.document.getElementById('amin-platform').shadowRoot;
    const get = id => shadow.querySelector('[data-testid="' + id + '"]');
    let life;
    t.after(() => { life?.abort(); shell.dispose(); window.close(); });
    async function visit(key, reason) {
        life?.abort();
        life = new AbortController();
        const scope = { key, reason, label: key, context: () => ({ chat: [] }), assertActive() {} };
        shell.setScope(scope, null, life.signal);
        const session = await openSession({ scope, directory, contracts, signal: life.signal, drafts: new Map(),
            storage: { async load() { return emptyRecord(key); } },
            changed: shell.changed, report: shell.report, confirm: shell.confirm });
        shell.setScope(scope, session, life.signal);
        await get('nav-link').onclick();
    }
    await visit('甲', 'chat');
    assert.equal(get('prompt-last').hidden, true);
    shell.report({ text: '私有标题', details: ['replaced', 'skipped', 'skipped', 'fallback'].map(status =>
        ({ title: '私有标题', id: '私有编号', reason: '私有原因', status })) });
    const body = get('prompt-last').textContent;
    assert.match(body, /已替换 1 项.*跳过 2 项.*已另附 1 项/);
    assert.doesNotMatch(body, /私有/);
    await visit('甲', 'message');
    assert.equal(get('prompt-last').textContent, body);
    assert.doesNotMatch(shadow.textContent, /私有/);
    await visit('乙', 'chat');
    assert.equal(get('prompt-last').hidden, true);
    await visit('甲', 'chat');
    assert.equal(get('prompt-last').textContent, '');
});
