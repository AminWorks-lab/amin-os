import test from 'node:test';
import assert from 'node:assert/strict';
import { showGeneration } from '../apps/map/panels.js';
import { empty, sheet } from '../apps/map/model.js';

function fixture() {
    const life = new AbortController();
    const m = sheet('city', '故城'), value = { ...empty(), maps: [m] };
    const ai = { mode: 'expand', scale: '城镇', detail: '标准', request: '沿河扩建', roads: true, distance: true, count: '0' };
    const items = ['南门资料', '北门资料', '西门资料'].map(text => ({ title: '同名地点', text }));
    const h = { ai, items, life, prompts: [], dialogs: [], answer: req => !req.title.startsWith('采用'), verify() {} };
    function el(parent, tag, cls, text, id) {
        const node = { children: [], id, text, replaceChildren() { this.children = []; } };
        parent?.children.push(node);
        return node;
    }
    const side = el();
    function find(id, node = side) {
        if (node.id === id) return node;
        for (const child of node.children) {
            const hit = find(id, child);
            if (hit) return hit;
        }
    }
    const active = () => !life.signal.aborted;
    const check = () => { if (!active() || h.changed) throw Error('候选切换'); };
    let pending, epoch = 0, nextId = 0;
    const ui = {
        side, ai, value, m, el, active, newId: () => String(++nextId),
        row: parent => el(parent), title() {}, note() {}, toggle() {}, select() {},
        field(parent, label, id, initial, input) { el(parent, 'textarea', '', initial, id).input = input; },
        button(parent, label, id, click) {
            const button = el(parent, 'button', '', label, id);
            button.click = click;
            return button;
        },
        setPending(control) { pending = control; },
        stop() { pending?.abort(); pending = null; },
        guard() {
            const before = epoch;
            return () => { if (!active() || before !== epoch) throw Error('已切页'); };
        },
        draw() { ui.stop(); epoch++; side.replaceChildren(); showGeneration(ui); },
        replace(next) { h.draft = next; ui.draw(); },
        options: {
            signal: life.signal, assertActive: check,
            references: { async pick() { return { items, assertActive: check, verify: () => h.verify() }; } },
            confirm(req) { h.dialogs.push(req); return h.answer(req); },
            host: { async generate(prompt, { verify }) {
                h.prompts.push(prompt);
                await h.waitForModel?.();
                await verify();
                return JSON.stringify({ name: '新城', nodes: [{ name: '桥', x: 0, y: 0 }], edges: [] });
            } },
        },
    };
    ui.draw();
    return Object.assign(h, { find, click: id => find(id).click(), draw: ui.draw });
}

test('地图选材 · 按项移除同名参考，仅保留所选原文，再用要复核且不回滚手写要求', async () => {
    const h = fixture();
    await h.click('pick');
    await h.click('reference-remove-1');
    assert.equal(h.items.length, 3);
    h.answer = () => true;
    await h.click('generate');
    assert.equal(h.draft.maps[0].nodes[0].name, '桥');
    assert.match(h.prompts[0], /南门资料/);
    assert.match(h.prompts[0], /西门资料/);
    assert.doesNotMatch(h.prompts[0], /北门资料/);
    assert.equal(h.find('reference-remove-0'), undefined);
    h.find('request').input('新输入的要求');
    let checks = 0;
    h.verify = () => { checks++; };
    await h.click('retry-reference');
    assert.equal(checks, 2);
    assert.equal(h.prompts.length, 1);
    assert.match(h.dialogs.at(-1).preview, /西门资料/);
    assert.doesNotMatch(h.dialogs.at(-1).preview, /北门资料/);
    await h.click('reference-remove-0');
    await h.click('generate');
    assert.match(h.prompts[1], /新输入的要求/);
    assert.match(h.prompts[1], /西门资料/);
    assert.doesNotMatch(h.prompts[1], /南门资料|北门资料/);
});

test('地图选材 · 不采用地图也不自动沿用旧授权，取消重选或忘记后不附带参考', async () => {
    const h = fixture();
    await h.click('pick');
    await h.click('generate');
    h.answer = req => req.title === '本次制图材料';
    await h.click('retry-reference');
    assert.ok(h.find('retry-reference'));
    await h.click('generate');
    assert.doesNotMatch(h.prompts[1], /门资料/);
    assert.equal(h.find('retry-reference'), undefined);
    await h.click('pick');
    await h.click('generate');
    await h.click('clear-reference');
    assert.equal(h.find('retry-reference'), undefined);
});

test('地图选材 · 取消发送前保留选择，移除最后一条清空，不改要求', async () => {
    const h = fixture();
    await h.click('pick');
    h.answer = () => false;
    await h.click('generate');
    assert.equal(h.prompts.length, 0);
    for (let i = 0; i < 3; i++) await h.click('reference-remove-0');
    assert.equal(h.find('clear-reference'), undefined);
    assert.equal(h.find('retry-reference'), undefined);
    assert.equal(h.ai.request, '沿河扩建');
});

test('地图选材 · 首次发送、重选确认前后核对失败均清空失效引用且不触发模型', async () => {
    for (const phase of ['initial', 'before', 'after']) {
        const h = fixture();
        await h.click('pick');
        if (phase !== 'initial') await h.click('generate');
        const count = h.prompts.length;
        let checks = 0;
        h.verify = () => { if (++checks === (phase === 'after' ? 2 : 1)) throw Error('来源已变'); };
        await assert.rejects(h.click(phase === 'initial' ? 'generate' : 'retry-reference'), /来源已变/);
        assert.equal(h.prompts.length, count);
        assert.equal(h.find('clear-reference'), undefined);
        assert.equal(h.find('retry-reference'), undefined);
        assert.equal(h.ai.request, '沿河扩建');
    }
});

test('地图选材 · 换聊天、切候选、离开页面后重选确认不能回流', async () => {
    for (const action of ['chat', 'swipe', 'page']) {
        const h = fixture();
        await h.click('pick');
        await h.click('generate');
        h.answer = () => {
            h.find('request').input('保留这次修改');
            if (action === 'chat') h.life.abort();
            if (action === 'swipe') h.changed = true;
            if (action === 'page') h.draw();
            return true;
        };
        await assert.rejects(h.click('retry-reference'), /已切页|候选切换/);
        assert.equal(h.find('reference-remove-0'), undefined);
        assert.equal(h.ai.request, '保留这次修改');
        assert.equal(h.prompts.length, 1);
    }
});

test('地图选材 · 停止已发出的请求后须重新授权，迟到结果不影响后来的选择', async () => {
    const h = fixture();
    await h.click('pick');
    let resolve, started;
    const dispatched = new Promise(done => { started = done; });
    h.waitForModel = () => new Promise(done => { resolve = done; started(); });
    const pending = h.click('generate');
    await dispatched;
    await h.click('stop');
    assert.ok(h.find('retry-reference'));
    await h.click('retry-reference');
    await h.click('reference-remove-0');
    h.find('request').input('新的要求');
    resolve();
    await pending;
    assert.equal(h.draft, undefined);
    assert.equal(h.ai.request, '新的要求');
    assert.equal(h.find('reference-remove-2'), undefined);
    h.waitForModel = undefined;
    await h.click('generate');
    assert.match(h.prompts[1], /新的要求/);
    assert.doesNotMatch(h.prompts[1], /南门资料/);
});

test('地图选材 · 生成过程中更改制图要求，旧结果不能覆盖地图或手写输入', async () => {
    const h = fixture();
    await h.click('pick');
    h.waitForModel = () => h.find('request').input('重新规划码头');
    await assert.rejects(h.click('generate'), /参考或要求已变化/);
    assert.equal(h.draft, undefined);
    assert.equal(h.ai.request, '重新规划码头');
    assert.ok(h.find('retry-reference'));
    assert.equal(h.find('reference-remove-0'), undefined);
});
