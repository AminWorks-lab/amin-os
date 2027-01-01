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
