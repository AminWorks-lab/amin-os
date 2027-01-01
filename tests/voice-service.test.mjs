import test from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceService } from '../services/voice/index.js';

const parts = [{ type: 'dialogue', text: '你好', speed: 1.2, volume: .7, pauseMs: 0 }];
const encoded = btoa('a'.repeat(72));
const blob = () => new Response(new Blob(['a'.repeat(72)], { type: 'audio/wav' }));
const json = data => Response.json(data);
const mimo = { provider: 'mimo-direct', cloud: { mimoKey: 'test-secret' }, voicePrompt: '轻快' };
const dxl = { provider: 'mimo', url: 'https://studio.invalid', remote: true, remoteKey: 'test-secret' };
const azuma = { provider: 'azuma', url: 'http://localhost:9883' };
const health = { app: 'azuma-bert-vits2', ready: true, version: '2.3', weights: 'G_18200.pth' };
const direct = () => json({ choices: [{ message: { audio: { data: encoded } } }] });

function setup(config, responses = [], options = {}) {
    const calls = [], dialogs = [], states = [], tracks = [], revoked = [];
    const voice = createVoiceService({
        getSettings: () => structuredClone(config),
        assertActive() {},
        confirm: async dialog => { dialogs.push(dialog); return true; },
        request: async (url, init) => {
            calls.push({ url, ...init });
            return responses.shift()();
        },
        createAudio() {
            const audio = {
                pause() {}, removeAttribute() {}, load() {},
                async play() { queueMicrotask(() => this.onended?.()); },
            };
            tracks.push(audio);
            return audio;
        },
        urls: { createObjectURL: () => 'blob:mock', revokeObjectURL: url => revoked.push(url) },
        ...options,
    });
    const run = (extra = {}) => voice.play(parts, { onStatus: s => states.push(s), ...extra });
    return { voice, calls, dialogs, states, tracks, revoked, run };
}

test('only allow configured routes and never disclose credentials', () => {
    for (const cfg of [null, {}, { provider: 'mimo-direct' }, { ...azuma, url: dxl.url },
        { ...dxl, url: 'http://studio.invalid' }, { ...dxl, url: 'https://key@studio.invalid' }])
        assert.equal(setup(cfg).voice.available(), null);
    assert.doesNotMatch(JSON.stringify(setup(dxl).voice.available()), /test-secret/);
});

test('decline, cancellation, stale floor or changed credentials prevent even initial traffic', async () => {
    for (const reason of ['decline', 'abort', 'stale', 'change', 'throw']) {
        const cfg = structuredClone(mimo);
        const controller = new AbortController();
        let stale = false;
        const ctx = setup(cfg, [], { confirm: async () => {
            if (reason === 'abort') controller.abort();
            if (reason === 'stale') stale = true;
            if (reason === 'change') cfg.cloud.mimoKey = 'changed';
            if (reason === 'throw') throw Error('test-secret');
            return reason === 'decline' ? 'yes' : true;
        } });
        const pending = ctx.run({ signal: controller.signal, assertActive() { if (stale) throw Error(); } });
        if (['abort', 'decline'].includes(reason)) await pending;
        else await assert.rejects(pending, /朗读失败|已变化/);
        assert.equal(ctx.calls.length, 0);
        assert.equal(ctx.states.at(-1).phase, 'idle');
    }
});

test('direct MiMo preview matches the exact prompts and text, audio is ephemeral', async () => {
    const ctx = setup(mimo, [direct]);
    await ctx.run();
    const req = ctx.calls[0];
    for (const msg of JSON.parse(req.body).messages) assert.ok(ctx.dialogs[0].preview.includes(msg.content));
    assert.doesNotMatch(JSON.stringify(ctx.dialogs), /test-secret/);
    assert.ok(ctx.dialogs[0].description.includes(req.url));
    assert.equal(req.redirect, 'error');
    assert.equal(req.credentials, 'omit');
    assert.equal(ctx.tracks[0].playbackRate, 1.2);
    assert.equal(ctx.tracks[0].volume, .7);
    assert.deepEqual(ctx.revoked, ['blob:mock']);
    assert.equal(ctx.states.at(-1).message, '朗读完成');
});

test('Volcengine SSE and Azuma apply speed server side', async () => {
    const cloud = { volcAppId: 'id', volcToken: 'token', speaker: 'voice', resource: 'resource' };
    const volc = setup({ provider: 'volcengine', cloud }, [() => new Response('data: ' + JSON.stringify({ data: encoded }))]);
    await volc.run();
    assert.equal(JSON.parse(volc.calls[0].body).req_params.audio_params.speech_rate, 20);
    assert.equal(volc.tracks[0].playbackRate, 1);
    const local = setup(azuma, [() => json(health), blob]);
    await local.run();
    assert.deepEqual(JSON.parse(local.calls[1].body), { text: '你好', speed: 1.2, seed: 42 });
    assert.equal(local.tracks[0].playbackRate, 1);
});

test('DXL1 confirms session prompt before generation and refuses foreign result origins', async () => {
    for (const url of ['/audio.wav', 'https://other.invalid/audio.wav', 'blob:https://studio.invalid/id']) {
        const ctx = setup(dxl, [
            () => json({ app: 'mimo-rvc-studio', rvc_model: 'DXL1.pth', key_configured: true }),
            () => json({ token: 'test-secret', base_prompt: '默认提示' }),
            () => json({ id: '123' }),
            () => json({ state: 'done', results: [{ model: 'DXL1.pth', ratio: .5, url }] }),
            blob,
        ]);
        if (url.startsWith('/')) await ctx.run();
        else await assert.rejects(ctx.run(), /朗读失败/);
        assert.equal(ctx.calls.length, url.startsWith('/') ? 5 : 4);
        assert.match(ctx.dialogs[1].preview, /默认提示/);
        assert.doesNotMatch(JSON.stringify(ctx.dialogs), /test-secret/);
        for (const req of ctx.calls) {
            assert.equal(new URL(req.url).origin, dxl.url);
            assert.equal(req.redirect, 'error');
            assert.equal(req.headers.Authorization, 'Bearer test-secret');
        }
    }
});

test('toggle resumes playback, dispose releases audio and prevents further requests', async () => {
    const ready = Promise.withResolvers();
    const ctx = setup(mimo, [direct], { createAudio: () => ({
        play() { ready.resolve(); }, pause() {}, removeAttribute() {}, load() {},
    }) });
    const pending = ctx.run();
    await ready.promise;
    ctx.voice.toggle();
    ctx.voice.toggle();
    ctx.voice.dispose();
    await pending;
    await ctx.run();
    assert.deepEqual(ctx.states.map(x => x.phase), ['loading', 'loading', 'playing', 'paused', 'playing', 'idle']);
    assert.equal(ctx.calls.length, 1);
    assert.equal(ctx.revoked.length, 1);
    assert.equal(ctx.voice.available(), null);
});

test('stop settles an ignored transport signal and discards late responses', async () => {
    const sent = Promise.withResolvers(), late = Promise.withResolvers();
    const ctx = setup(azuma, [() => { sent.resolve(); return late.promise; }]);
    const pending = ctx.run();
    await sent.promise;
    ctx.voice.stop();
    await pending;
    assert.ok(ctx.calls[0].signal.aborted);
    late.resolve(json(health));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.calls.length, 1);
    assert.equal(ctx.tracks.length, 0);
});

test('settings change during health check blocks text submission', async () => {
    const config = { ...azuma };
    const ctx = setup(config, [() => {
        config.url = 'http://127.0.0.1:9000';
        return json(health);
    }]);
    await assert.rejects(ctx.run(), /已变化/);
    assert.equal(ctx.calls.length, 1);
    assert.equal(ctx.calls[0].body, undefined);
});

test('second DXL1 confirmation may decline before any POST', async () => {
    let checks = 0;
    const ctx = setup(dxl, [
        () => json({ app: 'mimo-rvc-studio', rvc_model: 'DXL1.pth', key_configured: true }),
        () => json({ token: 'token', base_prompt: '默认提示' }),
    ], { confirm: async () => ++checks === 1 });
    await ctx.run();
    assert.equal(checks, 2);
    assert.ok(ctx.calls.every(req => !req.body));
    assert.equal(ctx.tracks.length, 0);
});

test('multiple parts use a single approved snapshot with separate rates and volumes', async () => {
    const input = [{ ...parts[0], pauseMs: 1 }, { ...parts[0], text: '旁白', type: 'narration', speed: .8, volume: 0 }];
    const ctx = setup(mimo, [direct, direct], { confirm: ({ preview }) => {
        assert.match(preview, /旁白/);
        input[1].text = 'unapproved';
        return true;
    } });
    await ctx.voice.play(input);
    assert.equal(JSON.parse(ctx.calls[1].body).messages[1].content, '旁白');
    assert.equal(ctx.tracks[1].playbackRate, .8);
    assert.equal(ctx.tracks[1].volume, 0);
    assert.equal(ctx.revoked.length, 2);
});

test('four independent routes, private settings, rejected updates and clearing a session override', async () => {
    const session = {};
    const ctx = setup(null, [], { scopeKey: 'one', session });
    assert.equal((await ctx.voice.settings()).source, 'none');
    const volc = { provider: 'volcengine', cloud: { volcAppId: 'private-id', volcToken: 'test-secret' } };
    for (const config of [azuma, dxl, mimo, volc]) {
        const view = await ctx.voice.configure(config);
        assert.equal(view.source, 'session');
        assert.equal(view.provider, config.provider);
        assert.ok(view.configured && ctx.voice.available());
        assert.doesNotMatch(JSON.stringify([session, view, await ctx.voice.settings()]), /test-secret|private-id/);
    }
    await assert.rejects(ctx.voice.configure({ ...dxl, url: 'http://bad.invalid' }));
    assert.equal((await ctx.voice.settings()).provider, 'volcengine');
    const another = setup(null, [], { scopeKey: 'one', session });
    assert.equal((await another.voice.settings()).provider, 'volcengine');
    assert.equal(setup(null, [], { scopeKey: 'two', session: {} }).voice.available(), null);
    await ctx.voice.configure(null);
    assert.equal(another.voice.available(), null);
    assert.equal(ctx.calls.length, 0);
});

test('generate-only skips playback, scopes history, retries failed segments with a fresh consent', async () => {
    const session = {};
    const ctx = setup(null, [direct, () => new Response('test-secret', { status: 500 }), direct, direct], {
        session, scopeKey: 'one', library: { put() { throw Error('quota'); }, list() { return []; } },
    });
    await ctx.voice.configure({ ...mimo, profiles: { dialogue: { emotion: '温柔' } } });
    const list = ['第一段', '第二段', '第三段'].map(text => ({ ...parts[0], text }));
    const source = { floorIndex: 5, candidateId: 2, version: 'abc', forbidden: 'test-secret' };
    const result = await ctx.voice.play(list, { source, generateOnly: true });
    assert.equal(result.total, 3);
    assert.equal(result.failed, 1);
    assert.equal(result.temporary, 2);
    assert.ok(result.retryId);
    assert.deepEqual(ctx.tracks, []);
    assert.equal(ctx.calls.length, 3);
    const before = await ctx.voice.history();
    assert.equal(before.length, 2);
    assert.deepEqual(before[0].source, { floorIndex: 5, candidateId: 2, version: 'abc' });
    assert.equal(before[0].emotion, '温柔');
    assert.doesNotMatch(JSON.stringify(before), /test-secret|blob|轻快/);
    await assert.rejects(ctx.voice.play([], { retryId: result.retryId, assertActive() { throw Error('stale'); } }));
    assert.equal(ctx.calls.length, 3);
    const retry = await ctx.voice.play([], { retryId: result.retryId });
    assert.equal(retry.failed, 0);
    assert.equal(retry.total, 1);
    assert.match(ctx.dialogs[1].preview, /第二段/);
    assert.doesNotMatch(ctx.dialogs[1].preview, /第一段|第三段/);
    assert.equal(ctx.tracks.length, 0);
    assert.equal((await ctx.voice.history()).length, 3);
    await assert.rejects(ctx.voice.play([], { retryId: result.retryId }));
    assert.equal(ctx.calls.length, 4);
});

test('replay and download work offline without configuration, regenerate creates a distinct entry', async () => {
    const ctx = setup(null, [direct, direct]);
    await ctx.voice.configure(mimo);
    const result = await ctx.run({ generateOnly: true });
    const [first] = await ctx.voice.history();
    assert.equal(result.temporary, 1);
    await ctx.voice.configure(null);
    await ctx.voice.replay(first.id);
    assert.equal(ctx.tracks.length, 1);
    assert.equal(ctx.dialogs.length, 1);
    assert.equal(ctx.calls.length, 1);
    assert.equal((await ctx.voice.download(first.id)).size, first.size);
    await ctx.voice.configure({ ...mimo, voicePrompt: '更轻快' });
    await ctx.voice.regenerate(first.id);
    assert.equal(ctx.tracks.length, 1);
    assert.match(ctx.dialogs[1].preview, /更轻快/);
    const entries = await ctx.voice.history();
    assert.equal(entries.length, 2);
    assert.notEqual(entries[0].id, entries[1].id);
    await ctx.voice.remove(first.id);
    await assert.rejects(ctx.voice.download(first.id));
    assert.equal((await ctx.voice.history()).length, 1);
    ctx.voice.dispose();
    await assert.rejects(ctx.voice.history());
});

test('ordinary playback retries the failed and remaining segments only', async () => {
    const ctx = setup(mimo, [direct, () => json({}), direct, direct]);
    const list = ['已播', '失败', '未播'].map(text => ({ ...parts[0], text }));
    let retryId;
    await assert.rejects(ctx.voice.play(list), error => {
        retryId = error.retryId;
        return error.failed === 2 && error.total === 3;
    });
    assert.ok(retryId);
    await ctx.voice.play([], { retryId });
    assert.doesNotMatch(ctx.dialogs[1].preview, /已播/);
    assert.match(ctx.dialogs[1].preview, /失败[\s\S]*未播/);
    assert.equal(ctx.tracks.length, 1);
    assert.equal((await ctx.voice.history()).length, 3);
});

test('archive writes contain only the approved metadata, and abort stops playback during persistence', async () => {
    const started = Promise.withResolvers(), late = Promise.withResolvers();
    let saved, writeSignal;
    const ctx = setup(mimo, [direct], { scopeKey: 'archive', library: {
        put(item, signal) {
            saved = item;
            writeSignal = signal;
            started.resolve();
            return late.promise;
        },
    } });
    const pending = ctx.voice.play([{ ...parts[0], remoteKey: 'test-secret' }], {
        source: { version: '1', token: 'test-secret' },
    });
    await started.promise;
    assert.equal(saved.blob.size, 72);
    assert.doesNotMatch(JSON.stringify(saved), /test-secret|轻快|voicePrompt|mimoKey/);
    ctx.voice.dispose();
    await pending;
    assert.ok(writeSignal.aborted);
    late.resolve();
    assert.equal(ctx.tracks.length, 0);
});

test('offline temporary records and retry tokens never follow a shared session to another chat', async () => {
    const session = {};
    const ctx = setup(mimo, [direct, () => json({})], {
        scopeKey: 'chatA', session, library: { put() { throw Error('offline'); }, list() { return []; } },
    });
    await ctx.voice.configure(mimo);
    const result = await ctx.voice.play([...parts, ...parts], { generateOnly: true });
    assert.ok(result.retryId);
    const [item] = await ctx.voice.history();
    const other = setup(null, [], { scopeKey: 'chatB', session, library: { list() { return []; } } });
    assert.equal(other.voice.available(), null);
    assert.deepEqual(await other.voice.history(), []);
    await assert.rejects(other.voice.download(item.id));
    await assert.rejects(other.voice.play([], { retryId: result.retryId }));
    assert.equal(other.calls.length, 0);
});

test('检查本机或远程服务仅读取状态，云端只在确认后测试一次且不保存', async () => {
    const local = setup(azuma, [() => json(health)]);
    assert.match(await local.voice.check(), /已就绪/);
    assert.equal(local.calls[0].url, azuma.url + '/health');
    assert.equal(local.calls[0].body, undefined);
    const remote = setup(dxl, [() => json({
        app: 'mimo-rvc-studio', rvc_model: 'DXL1.pth', key_configured: true, batch_concurrency: 9,
    })]);
    assert.match(await remote.voice.check(), /3 段/);
    assert.equal(remote.calls.length, 1);
    assert.equal(remote.calls[0].redirect, 'error');
    assert.doesNotMatch(JSON.stringify(remote.dialogs), /test-secret/);
    const denied = setup(mimo, [], { confirm: () => false });
    assert.equal(await denied.voice.check(), undefined);
    assert.equal(denied.calls.length, 0);
    const cloud = setup(mimo, [direct]);
    assert.match(await cloud.voice.check(), /测试音频/);
    assert.equal(cloud.calls.length, 1);
    assert.match(cloud.dialogs[0].description, /可能计费/);
    assert.match(cloud.dialogs[0].preview, /你好，语音测试。/);
    assert.equal(JSON.parse(cloud.calls[0].body).messages[1].content, '你好，语音测试。');
    assert.deepEqual(await cloud.voice.history(), []);
    assert.equal(cloud.tracks.length, 0);
});

test('仅生成最多并发三段，乱序完成后按原文顺序补失败段，旧重试票据失效', async () => {
    const list = Array.from({ length: 7 }, (_, i) => ({ ...parts[0], text: '段' + i }));
    const gates = list.map(() => Promise.withResolvers());
    let active = 0, peak = 0;
    const ctx = setup(mimo, gates.map(gate => async () => {
        peak = Math.max(peak, ++active);
        try { return await gate.promise; } finally { active--; }
    }).concat([direct, direct]));
    const pending = ctx.voice.play(list, { generateOnly: true });
    const tick = () => new Promise(resolve => setImmediate(resolve));
    await tick();
    assert.equal(ctx.calls.length, 3);
    for (const index of [2, 3, 0, 1, 5, 4, 6]) {
        gates[index].resolve([0, 2].includes(index) ? json({}) : direct());
        await tick();
    }
    const result = await pending;
    assert.equal(peak, 3);
    assert.equal(result.failed, 2);
    assert.equal((await ctx.voice.history()).length, 5);
    const retry = await ctx.voice.play([], { retryId: result.retryId });
    assert.equal(retry.failed, 0);
    assert.deepEqual(ctx.calls.slice(7).map(call => JSON.parse(call.body).messages[1].content), ['段0', '段2']);
    assert.match(ctx.dialogs[1].description, /可能已经计费/);
    await assert.rejects(ctx.voice.play([], { retryId: result.retryId }));
    assert.equal(ctx.calls.length, 9);
});

test('仅生成中途停止会撤销排队段，同时中止所有在途请求并丢弃迟到结果', async () => {
    const deferred = Promise.withResolvers();
    const ctx = setup(mimo, Array.from({ length: 9 }, () => () => deferred.promise));
    const pending = ctx.voice.play(Array(9).fill(parts[0]), { generateOnly: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.calls.length, 3);
    ctx.voice.stop();
    await pending;
    assert.ok(ctx.calls.every(call => call.signal.aborted));
    deferred.resolve(direct());
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.calls.length, 3);
    assert.deepEqual(await ctx.voice.history(), []);
});

test('DXL1 尊重两路上限，Azuma 与边合成边播放保持单路', async () => {
    const pending = Promise.withResolvers();
    const list = Array(6).fill(parts[0]);
    for (const [provider, initial, generateOnly, expected] of [
        [{ ...dxl, voicePrompt: '预设' }, [
            () => json({ app: 'mimo-rvc-studio', rvc_model: 'DXL1.pth', key_configured: true, batch_concurrency: 2 }),
            () => json({ token: 'mock' }),
        ], true, 2],
        [azuma, [() => json(health)], true, 1],
        [mimo, [], false, 1],
    ]) {
        const ctx = setup(provider, initial.concat(list.map(() => () => pending.promise)));
        const task = ctx.voice.play(list, { generateOnly });
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(ctx.calls.length, initial.length + expected);
        ctx.voice.stop();
        await task;
    }
    pending.resolve(direct());
});

test('跨聊天管理需单独授权，限同账号，目标令牌与聊天版本绑定，删除再次确认', async () => {
    const key = (account, suffix) => JSON.stringify([['user', account], 'character', 'same.png', '同名', suffix]);
    const here = key('one', 'self'), target = key('one', 'other'), outsider = key('two', 'other');
    const row = { id: 'hidden-id', text: '录音片段', updatedAt: 10, size: 72, volume: .5, rate: 1 };
    const approved = [false, true, false, true, true];
    let epoch = 'before', scans = 0, deleted = 0, reads = 0;
    const dialogs = [];
    const ctx = setup(null, [], {
        scopeKey: here, voiceEpoch: '',
        confirm: dialog => { dialogs.push(dialog); return approved.shift(); },
        verifyVoice(signal, candidate) {
            signal.throwIfAborted();
            if (candidate) { assert.equal(candidate, target); return { voiceEpoch: epoch }; }
        },
        library: { otherChats() { scans++; return [here, target, outsider, 'not-a-scope']; } },
        libraryFor(key, version) {
            assert.equal(key, target);
            assert.equal(version, epoch);
            return {
                list() { reads++; return [row]; },
                get(id) { assert.equal(id, row.id); return { ...row, blob: new Blob([new Uint8Array(72)], { type: 'audio/wav' }) }; },
                remove(id) { assert.equal(id, row.id); deleted++; },
            };
        },
    });
    const controller = new AbortController();
    const authorize = () => ctx.voice.otherChats({ signal: controller.signal });
    assert.equal(await authorize(), undefined);
    assert.equal(scans, 0);
    const chats = await authorize();
    assert.equal(chats.length, 1);
    assert.equal(reads, 0);
    await assert.rejects(ctx.voice.otherHistory(outsider));
    const rows = await ctx.voice.otherHistory(chats[0].id);
    assert.doesNotMatch(JSON.stringify([rows, chats]), /hidden-id|other|self|user/);
    await ctx.voice.replayOther(rows[0].id);
    assert.equal(ctx.tracks.length, 1);
    assert.equal(ctx.calls.length, 0);
    assert.equal(await ctx.voice.removeOther(rows[0].id), false);
    assert.equal(deleted, 0);
    assert.equal(await ctx.voice.removeOther(rows[0].id), true);
    assert.match(dialogs[3].preview, /录音片段/);
    assert.equal(deleted, 1);
    await assert.rejects(ctx.voice.replayOther(rows[0].id));
    const [again] = await ctx.voice.otherHistory(chats[0].id);
    epoch = 'after';
    await assert.rejects(ctx.voice.removeOther(again.id));
    assert.equal(deleted, 1);
    controller.abort();
    await assert.rejects(ctx.voice.otherHistory(chats[0].id));
});

test('高增益仅作用于当前服务音频，暂停等待用户激活，结束与取消时释放节点', async () => {
    const gains = [], nodes = [];
    let closed = 0, resumed = 0;
    function node() {
        const item = { connect() {}, disconnect() { this.disconnected = true; } };
        nodes.push(item);
        return item;
    }
    class Context {
        state = 'suspended';
        createMediaElementSource() { return node(); }
        createGain() {
            const gain = { value: 1 };
            gains.push(gain);
            return Object.assign(node(), { gain });
        }
        async resume() { this.state = 'running'; resumed++; }
        async close() { closed++; }
    }
    const ctx = setup(mimo, [direct, direct], { AudioContext: Context });
    const list = [{ ...parts[0], volume: 1.5 }, { ...parts[0], volume: .8 }];
    await ctx.voice.play(list, { onStatus({ phase }) { if (phase === 'paused') ctx.voice.toggle(); } });
    assert.deepEqual(ctx.tracks.map(t => t.volume), [1, .8]);
    assert.equal(gains[0].value, 1.5);
    assert.equal(resumed, 1);
    assert.equal(closed, 1);
    assert.ok(nodes.every(n => n.disconnected));
    const selected = (await ctx.voice.history()).find(row => row.volume === 1.5);
    await ctx.voice.replay(selected.id, { onStatus({ phase }) { if (phase === 'paused') ctx.voice.stop(); } });
    assert.equal(closed, 2);
    assert.equal(ctx.calls.length, 2);
    assert.equal(ctx.revoked.length, 3);
});

test('无 Web Audio 时明确降至 100%，超出 200% 则请求前拒绝', async () => {
    const ctx = setup(mimo, [direct], { AudioContext: null });
    const messages = [];
    await ctx.voice.play([{ ...parts[0], volume: 1.5 }], { onStatus: s => messages.push(s.message) });
    assert.equal(ctx.voice.supportsGain(), false);
    assert.equal(ctx.tracks[0].volume, 1);
    assert.ok(messages.some(message => message.includes('100%')));
    await assert.rejects(ctx.voice.play([{ ...parts[0], volume: 2.1 }]));
    assert.equal(ctx.calls.length, 1);
});

test('停止三秒段后停顿不继续合成下一段', async () => {
    const ctx = setup(mimo, [direct, direct]);
    const wait = Promise.withResolvers();
    const pending = ctx.voice.play([{ ...parts[0], pauseMs: 3000 }, ...parts], {
        onStatus(status) { if (status.message.includes('段后停顿')) wait.resolve(); },
    });
    await wait.promise;
    ctx.voice.stop();
    await pending;
    assert.equal(ctx.calls.length, 1);
    assert.equal(ctx.tracks.length, 1);
});
