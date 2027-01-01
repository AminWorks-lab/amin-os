import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../apps/reading/index.js';
import { segments, sections, createPlayer } from '../apps/reading/speech.js';

const zh = { name: '甲', voiceURI: 'local-zh', localService: true, lang: 'zh-CN' };
const en = { name: '乙', voiceURI: 'local-en', localService: true, lang: 'en-US' };
const remote = { ...zh, localService: false };

function browser(t) {
    const synth = Object.assign(new EventTarget(), {
        queue: [], cancelled: 0, list: [remote, en, zh],
        getVoices() { return this.list; },
        speak(item) { this.queue.push(item); },
        cancel() { this.cancelled++; },
        pause() { this.paused = true; },
        resume() { this.paused = false; },
    });
    const env = { speechSynthesis: synth, SpeechSynthesisUtterance: class {
        constructor(text) { this.text = text; }
    } };
    if (t) {
        Object.assign(globalThis, env);
        t.after(() => { for (const key of Object.keys(env)) delete globalThis[key]; });
    }
    return { synth, env };
}

function room() {
    const lifetime = new AbortController();
    const store = {
        version: 0, value: null,
        read() { return { value: structuredClone(this.value), version: this.version }; },
        async write(value, version) {
            assert.equal(version, this.version);
            this.value = structuredClone(value);
            return { version: ++this.version };
        },
    };
    return {
        store, signal: lifetime.signal, scratch: {},
        assertActive() { lifetime.signal.throwIfAborted(); },
        leave() { lifetime.abort(); },
    };
}

function view(app, options) {
    const elements = [];
    const doc = { defaultView: { confirm: () => true }, createElement() {
        const el = { dataset: {}, ownerDocument: doc, append() {}, remove() {}, replaceChildren() {}, setAttribute() {} };
        elements.push(el);
        return el;
    } };
    const close = app.mount(doc.createElement(), options);
    const field = id => elements.find(el => el.dataset.testid === 'reading-' + id);
    return { field, close, dialog: doc.defaultView, input(id, value) {
        const el = field(id);
        el.value = value;
        (el.oninput || el.onchange)();
    } };
}

test('分段保留标点、换行边界和补充平面字符', () => {
    assert.deepEqual(segments('第一句。第二句话\r\nabc😀def', 4), ['第一句。', '第二句话', 'abc', '😀de', 'f']);
    assert.throws(() => segments('   '), /文字/);
    assert.throws(() => segments('a', 1));
});

test('服务的增益设置不会把本机联动音量推过 100%', () => {
    const { synth, env } = browser();
    const player = createPlayer(env, () => {});
    player.play('“保留语音服务设置”', { dialogueVolume: 1.5 }, undefined, () => {});
    assert.equal(synth.queue[0].volume, 1);
    player.stop();
});

test('只接受已确认的本地声音，逐段复核，未占用时不触碰其他队列', () => {
    const { synth, env } = browser();
    const player = createPlayer(env, () => {});
    synth.pending = true;
    assert.throws(() => player.play('a', {}), /忙/);
    player.stop();
    assert.equal(synth.cancelled, 0);
    synth.pending = false;
    const done = [];
    player.play('第一句\n第二句', {}, undefined, error => done.push(error));
    assert.equal(synth.queue[0].voice, zh);
    synth.list = [remote, { ...zh, localService: undefined }, en];
    synth.queue[0].onend();
    assert.equal(done.length, 1);
    assert.ok(done[0] instanceof Error);
    assert.throws(() => player.play('a', { voice: zh.voiceURI }), /不可用/);
    synth.list = [remote];
    assert.throws(() => player.play('a', {}), /本机声音/);
    assert.equal(synth.queue.length, 1);
    assert.throws(() => createPlayer({}, () => {}).play('a', {}), /不支持/);
});

test('独立文本和偏好按聊天恢复，保存期间编辑仍标为未保存', async t => {
    const { synth } = browser(t);
    const a = room();
    const first = view(activate(a));
    first.input('text', '本页');
    first.input('voice', en.voiceURI);
    first.input('rate', '1.4');
    first.input('volume', '0.6');
    first.field('save').onclick();
    first.input('text', '后续编辑');
    first.close();
    await Promise.resolve();
    assert.equal(a.scratch.draft.dirty, true);
    assert.equal(a.scratch.draft.text, '后续编辑');
    assert.deepEqual(a.store.value, { text: '本页', voice: en.voiceURI, rate: 1.4, volume: 0.6,
        engine: 'local', pauseMs: 0, dialogueRate: 1, dialogueVolume: 1, dialoguePauseMs: 0 });
    a.leave();
    const b = room();
    const other = view(activate(b));
    assert.equal(other.field('text').value, '');
    assert.equal(other.field('voice').value, '');
    b.leave();
    const back = { ...room(), store: a.store };
    const restored = view(activate(back));
    assert.equal(restored.field('text').value, '本页');
    restored.field('play').onclick();
    const item = synth.queue[0];
    assert.equal(item.voice, en);
    assert.equal(item.volume, 0.6);
    assert.equal(item.rate, 1.4);
    restored.field('pause').onclick();
    assert.equal(synth.paused, true);
    restored.field('pause').onclick();
    assert.equal(synth.paused, false);
    restored.close();
    assert.equal(synth.cancelled, 1);
    back.leave();
});

test('联动不保存来文，替换、撤权和换聊天时停止，迟到事件不能续播', async t => {
    const { synth } = browser(t);
    const ctx = room();
    const app = activate(ctx);
    const speak = app.commands['speech.speak@1'];
    const ui = view(app);
    ui.input('text', '独立文字');
    const a = new AbortController(), b = new AbortController();
    let done = 0;
    const finished = () => done++;
    const request = signal => speak({ text: '选区\n第二段' }, { signal, finished });
    assert.deepEqual(await request(a.signal), { accepted: true });
    const { onend, onerror } = synth.queue[0];
    await request(b.signal);
    onend();
    onerror();
    a.abort();
    assert.equal(done, 1);
    assert.equal(synth.cancelled, 1);
    assert.equal(synth.queue.length, 2);
    assert.equal(ui.field('text').value, '独立文字');
    assert.equal(ctx.store.value, null);
    assert.doesNotMatch(JSON.stringify(ctx.scratch), /选区/);
    ui.close();
    assert.equal(synth.cancelled, 1);
    b.abort();
    assert.equal(done, 2);
    await assert.rejects(request(b.signal));
    await request(new AbortController().signal);
    const end = synth.queue.at(-1).onend;
    ctx.leave();
    app.dispose();
    end();
    assert.equal(done, 3);
    assert.equal(synth.cancelled, 3);
    assert.equal(synth.queue.length, 3);
    await assert.rejects(request(new AbortController().signal));
});

test('暂停段末与恢复交错时只播一次后续片段，并释放回执', () => {
    const { synth, env } = browser();
    const player = createPlayer(env, () => {});
    let done = 0;
    player.play('甲\n乙', {}, undefined, () => done++);
    player.toggle();
    synth.queue[0].onend();
    assert.equal(synth.queue.length, 1);
    player.toggle();
    assert.equal(synth.queue[1].text, '乙');
    synth.queue[1].onend();
    assert.equal(done, 1);
    assert.equal(synth.cancelled, 0);
});

test('无本机声音时明确拒绝，列表变化后可重试，失败回调仅释放一次', async t => {
    const { synth } = browser(t);
    synth.list = [remote];
    const ctx = room();
    const app = activate(ctx);
    const ui = view(app);
    const done = [];
    const request = () => app.commands['speech.speak@1']({ text: '合成测试' }, {
        signal: new AbortController().signal, finished: error => done.push(error),
    });
    assert.equal(ui.field('play').disabled, true);
    assert.match(ui.field('availability').textContent, /本机声音/);
    await assert.rejects(request(), /本机声音/);
    assert.equal(synth.queue.length, 0);
    synth.list.push(zh);
    synth.dispatchEvent(new Event('voiceschanged'));
    assert.equal(ui.field('play').disabled, false);
    await request();
    const { onerror, onend } = synth.queue[0];
    onerror();
    onend();
    assert.equal(done.length, 1);
    assert.ok(done[0] instanceof Error);
    assert.match(ui.field('status').textContent, /失败/);
    app.dispose();
});

test('识别嵌套引号、未闭合和不同格式的对话', () => {
    assert.deepEqual(sections('前“她说「好」”后"ab"『嗯』“结束').map(s => [s.type, s.text]), [
        ['narration', '前'], ['dialogue', '“她说「好」”'], ['narration', '后'],
        ['dialogue', '"ab"'], ['dialogue', '『嗯』'], ['narration', '“结束'],
    ]);
});

test('快捷动作立即朗读本楼，逐段排除内容，楼层变化后不继续', t => {
    const { synth } = browser(t);
    const ctx = room();
    t.after(() => ctx.leave());
    let valid = true;
    const floor = { index: 3, text: '甲“乙”丙', assertActive() { if (!valid) throw Error('楼层失效'); } };
    const app = activate(ctx);
    const ui = view(app, { floor, action: 'play' });
    assert.equal(synth.queue.length, 1);
    assert.equal(synth.queue[0].text, '甲');
    assert.equal(ui.field('text').readOnly, true);
    ui.field('stop').onclick();
    ui.input('dialogueRate', '1.7');
    ui.input('dialogueVolume', '0.75');
    const details = ui.field('segments');
    details.open = true;
    details.ontoggle();
    const part = ui.field('part-0');
    part.checked = false;
    part.onchange();
    ui.field('play').onclick();
    assert.equal(synth.queue[1].text, '“乙”');
    assert.equal(synth.queue[1].rate, 1.7);
    assert.equal(synth.queue[1].volume, 0.75);
    valid = false;
    synth.queue[1].onend();
    assert.equal(synth.queue.length, 2);
    assert.match(ui.field('status').textContent, /原楼层/);
    ui.field('play').onclick();
    assert.equal(synth.queue.length, 2);
    assert.doesNotMatch(JSON.stringify(ctx.scratch), /甲|乙|丙/);
});

test('旧引擎只接收用户选中的楼层段落，设置单独保存，联动始终走本机', async t => {
    const { synth } = browser(t);
    const ctx = room();
    t.after(() => ctx.leave());
    ctx.store.value = { text: '自己的文本' };
    const calls = [];
    ctx.voice = {
        available: () => ({ name: '原引擎', destination: '测试目标' }),
        play(parts, options) {
            calls.push({ parts, ...options });
            options.assertActive();
            options.onStatus({ phase: 'playing', message: '开始' });
            return new Promise(resolve => options.signal.addEventListener('abort', () => resolve()));
        },
        toggle: () => calls.at(-1).onStatus({ phase: 'paused', message: '暂停' }),
    };
    const app = activate(ctx);
    const main = view(app);
    main.input('text', '未保存文本');
    const floor = { index: 2, text: '旁白「对话」', assertActive() {} };
    const ui = view(app, { floor });
    ui.input('engine', 'legacy');
    ui.input('range', 'dialogue');
    ui.input('dialoguePauseMs', '600');
    ui.input('dialogueRate', '1.2');
    ui.input('dialogueVolume', '0.5');
    ui.field('save').onclick();
    await Promise.resolve();
    assert.equal(ctx.store.value.text, '自己的文本');
    assert.equal(ctx.store.value.engine, 'legacy');
    assert.equal(ctx.scratch.draft.text, '未保存文本');
    assert.doesNotMatch(JSON.stringify([ctx.scratch, ctx.store.value]), /旁白|对话/);
    assert.equal(calls.length, 0);
    ui.field('play').onclick();
    assert.deepEqual(calls[0].parts, [
        { text: '「对话」', type: 'dialogue', speed: 1.2, volume: 0.5, pauseMs: 600 },
    ]);
    ui.field('pause').onclick();
    assert.equal(ui.field('pause').textContent, '继续');
    ui.field('stop').onclick();
    assert.equal(calls[0].signal.aborted, true);
    calls[0].onStatus({ phase: 'playing', message: '迟到' });
    assert.equal(ui.field('status').textContent, '已停止');
    await app.commands['speech.speak@1']({ text: '选区' }, {
        signal: new AbortController().signal, finished() {},
    });
    assert.equal(calls.length, 1);
    assert.equal(synth.queue[0].text, '选区');
    assert.equal(view(app).field('text').value, '未保存文本');
    view(app, { floor, action: 'play' });
    assert.equal(calls.length, 2);
    ctx.leave();
    assert.equal(calls[1].signal.aborted, true);
});

test('重新激活自动刷新干净草稿，冲突时可取消或确认重读', async t => {
    browser(t);
    const ctx = room();
    await ctx.store.write({ text: '第一版', rate: 1.3 }, 0);
    const first = activate(ctx);
    assert.equal(view(first).field('text').value, '第一版');
    first.dispose();
    await ctx.store.write({ text: '第二版', rate: 1.5 }, 1);
    const second = activate(ctx);
    const editor = view(second);
    assert.equal(editor.field('text').value, '第二版');
    assert.equal(editor.field('rate').value, 1.5);
    editor.input('text', '未保存的改动');
    second.dispose();
    await ctx.store.write({ text: '第三版', engine: 'legacy', rate: 1.7 }, 2);
    const next = view(activate(ctx));
    assert.equal(next.field('text').value, '未保存的改动');
    assert.match(next.field('receipt').textContent, /版本有更新/);
    assert.equal(next.field('save').disabled, true);
    next.dialog.confirm = () => false;
    next.field('reload').onclick();
    assert.equal(next.field('text').value, '未保存的改动');
    next.dialog.confirm = () => true;
    next.field('reload').onclick();
    assert.equal(next.field('text').value, '第三版');
    assert.equal(next.field('engine').value, 'legacy');
    assert.equal(next.field('rate').value, 1.7);
    next.input('text', '重读后再编辑');
    next.field('save').onclick();
    await Promise.resolve();
    assert.equal(ctx.store.value.text, '重读后再编辑');
    ctx.leave();
});

test('覆盖绑定冲突时的版本，拒绝覆盖更新版本，二次确认后可保存', async t => {
    browser(t);
    const ctx = room();
    const ui = view(activate(ctx));
    ui.input('text', '本地内容');
    await ctx.store.write({ text: '另一个窗口' }, 0);
    ui.field('save').onclick();
    assert.match(ui.field('receipt').textContent, /覆盖/);
    await ctx.store.write({ text: '再次更新' }, 1);
    ui.field('overwrite').onclick();
    assert.equal(ctx.store.value.text, '再次更新');
    ui.field('overwrite').onclick();
    await Promise.resolve();
    assert.equal(ctx.store.value.text, '本地内容');
    assert.equal(ctx.store.version, 3);
    assert.equal(ctx.scratch.draft.dirty, false);
    ctx.leave();
});

test('楼层冲突只覆盖设置，独立正文冲突留到独立窗口处理', async t => {
    browser(t);
    const ctx = room();
    await ctx.store.write({ text: '存储正文' }, 0);
    const app = activate(ctx);
    const main = view(app);
    main.input('text', '本地草稿');
    main.input('rate', '1.6');
    await ctx.store.write({ text: '更新后的正文', rate: 0.8 }, 1);
    const ui = view(app, { floor: { index: 0, text: '楼层内容', assertActive() {} } });
    assert.match(ui.field('source').textContent, /第 1 楼/);
    assert.equal(ui.field('text').readOnly, true);
    ui.field('overwrite').onclick();
    await Promise.resolve();
    assert.equal(ctx.store.value.text, '更新后的正文');
    assert.equal(ctx.store.value.rate, 1.6);
    const back = view(app);
    assert.equal(back.field('text').value, '本地草稿');
    assert.match(back.field('receipt').textContent, /版本有更新/);
    back.field('reload').onclick();
    assert.equal(back.field('text').value, '更新后的正文');
    ctx.leave();
});

test('即使未收到取消信号，联动每段仍核验聊天是否有效', async t => {
    const { synth } = browser(t);
    const ctx = room();
    const app = activate(ctx);
    const done = [];
    await app.commands['speech.speak@1']({ text: '第一段\n第二段' }, {
        signal: new AbortController().signal, finished: error => done.push(error),
    });
    ctx.assertActive = () => { throw Error('已换聊天'); };
    synth.queue[0].onend();
    assert.equal(synth.queue.length, 1);
    assert.match(done[0].message, /联动已失效/);
    ctx.leave();
});

test('已保存的声音失效时手动切换，旧引擎取消不误报完成', async t => {
    browser(t);
    const ctx = room();
    ctx.store.value = { text: '测试文本', voice: 'missing' };
    ctx.voice = { available: () => ({ name: '测试引擎', destination: '合成测试' }),
        async play() { throw new DOMException('取消', 'AbortError'); } };
    const ui = view(activate(ctx));
    assert.equal(ui.field('play').disabled, true);
    assert.match(ui.field('availability').textContent, /自动选择/);
    ui.input('voice', '');
    assert.equal(ui.field('play').disabled, false);
    ui.input('engine', 'legacy');
    ui.field('play').onclick();
    await Promise.resolve();
    assert.match(ui.field('status').textContent, /取消/);
    assert.equal(ui.field('stop').disabled, true);
    ctx.leave();
});
