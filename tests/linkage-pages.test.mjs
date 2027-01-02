import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { activate } from '../apps/linkage/index.js';
import { pages } from '../ui/pages.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const ui = (name, body) => test('剧情联动分页 · ' + name, { skip: !dom }, body);
function setup(t) {
    const win = new dom.JSDOM('<main></main>').window;
    const root = win.document.querySelector('main'), life = new AbortController();
    const row = { floor: 5, candidate: 'one', revision: 'path', text: '小夏到达北站。' };
    const owner = { id: 'amin.status', name: '状态面板', generation: { fields: [] },
        targets: [{ id: 'position', title: '位置', value: '旅馆', kind: 'text' }] };
    const env = { row, root, opens: [], sent: 0, memory: new Map() };
    const tx = () => {
        const candidate = row.candidate;
        return { owners: [owner], label: '当前候选', version: 3,
            assertActive() { if (row.candidate !== candidate) throw Error('候选已变化'); },
            async verify() { this.assertActive(); }, validate() {} };
    };
    env.app = activate({
        pages: (parent, options) => pages(parent, options, env.memory),
        signal: life.signal, assertActive() { life.signal.throwIfAborted(); }, notify() {},
        host: { timeline: () => [row], generate() { env.sent++; return '{"events":[]}'; } },
        batch: { async open({ signal }) {
            env.opens.push(signal);
            await env.delay;
            return tx();
        } },
        analysis: { current: () => env.grant },
    });
    env.suggest = () => {
        env.grant = { id: 'test', fields: [] };
        return env.app.afterReply({ tx: tx(), fields: [{ ...owner.targets[0], owner: owner.id,
            name: owner.name, key: 'position', mode: 'review' }], request: async () =>
            JSON.stringify({ events: [{ quote: row.text, reason: '到站', changes: [{ field: 'F1', after: '北站' }] }] }) });
    };
    env.get = id => root.querySelector('[data-testid="' + id + '"]');
    env.click = async id => { assert.ok(env.get(id), id); env.get(id).click(); await tick(); };
    env.app.mount(root);
    t.after(() => { life.abort(); win.close(); });
    return env;
}

ui('首页显示当前回复，未授权不打开批量资料、不发请求，切页保留独立选择和手写输入', async t => {
    const e = setup(t), { get, click } = e;
    assert.equal(get('linkage-tabs').querySelectorAll('[role=tab]').length, 3);
    assert.equal(get('linkage-tab-view').getAttribute('aria-selected'), 'true');
    assert.equal(get('link-excerpt').textContent, e.row.text);
    assert.equal(e.opens.length, 0);
    await click('link-start');
    await click('link-readonly');
    assert.equal(get('link-field-0').value, 'read');
    get('link-extra').value = '仅核对变化';
    await click('linkage-tab-automatic');
    assert.equal(get('link-extra'), null);
    await click('link-start');
    assert.equal(get('link-field-0').value, 'skip');
    await click('link-all');
    await click('linkage-tab-initial');
    await click('init-open');
    get('init-instruction').value = '建档草稿';
    await click('linkage-tab-view');
    assert.equal(get('link-extra').value, '仅核对变化');
    assert.equal(get('link-field-0').value, 'read');
    await click('linkage-tab-automatic');
    assert.equal(get('link-field-0').value, 'review');
    await click('linkage-tab-initial');
    assert.equal(get('init-instruction').value, '建档草稿');
    assert.equal(e.opens.length, 3);
    assert.equal(e.sent, 0);
    e.app.dispose();
    assert.ok(e.opens.every(signal => signal.aborted));
});

ui('换候选不恢复旧表单，切页中止正在等待的审批', async t => {
    const e = setup(t), { click, get } = e;
    await click('link-start');
    await click('link-all');
    await click('linkage-tab-automatic');
    e.row.candidate = 'other';
    e.row.text = '改乘南线。';
    await click('linkage-tab-view');
    assert.ok(e.opens[0].aborted);
    assert.equal(get('link-field-0'), null);
    assert.match(get('link-notice').textContent, /已变化/);
    assert.equal(get('link-excerpt').textContent, e.row.text);
    const wait = Promise.withResolvers();
    e.delay = wait.promise;
    await click('link-start');
    await click('linkage-tab-initial');
    assert.ok(e.opens.at(-1).aborted);
    wait.resolve();
    await tick();
    await click('linkage-tab-view');
    assert.equal(get('link-field-0'), null);
    assert.ok(get('link-start'));
});

ui('楼层直达优先显示待审核事件，同一次窗口保留审核勾选', async t => {
    const e = setup(t), { click, get } = e;
    await click('linkage-tab-initial');
    await e.suggest();
    e.app.mount(e.root, { action: 'review' });
    assert.equal(get('linkage-tab-view').getAttribute('aria-selected'), 'true');
    assert.match(get('link-review').textContent, /到站/);
    await click('link-event-0');
    await click('linkage-tab-initial');
    await click('linkage-tab-view');
    assert.equal(get('link-event-0').checked, false);
    assert.equal(get('link-save').disabled, true);
    assert.equal(e.sent, 0);
});
