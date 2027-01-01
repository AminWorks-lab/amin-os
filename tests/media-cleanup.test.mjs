import test from 'node:test';
import assert from 'node:assert/strict';
import { openSession } from '../core/session.js';
import { checkCommit, emptyRecord } from '../core/storage.js';
import { createDirectory } from '../core/directory.js';
import { catalog, contracts } from '../catalog.js';

const R = 'amin.reading';
function harness() {
    const records = new Map(), epochs = new Map(), rooms = new Map();
    const env = { records, epochs, rooms, clears: [] };
    const directory = createDirectory(catalog.map(entry => entry.manifest.id === R ?
        { ...entry, load: async () => ({ activate: ctx => ({ mount: root => { root.sdk = ctx; } }) }) } : entry), contracts);
    const storage = {
        async load(key) { return structuredClone(records.get(key) ?? emptyRecord(key)); },
        async commit(previous, next, check) {
            check();
            checkCommit(previous, next, records.get(previous.key));
            if (env.failFinal && previous.audioPending && !next.audioPending) throw Error('写入回执失败');
            records.set(next.key, structuredClone(next));
        },
    };
    async function clearAudio(key, signal, { previous, next }) {
        env.clears.push([key, previous, next]);
        if (env.fail) throw Error('blocked');
        if (epochs.get(key) !== next) {
            assert.equal(epochs.get(key) ?? '', previous);
            epochs.set(key, next);
        }
    }
    env.open = async key => {
        const life = new AbortController();
        const session = await openSession({ directory, contracts, storage, clearAudio,
            scope: { key, label: key, assertActive() {} }, signal: life.signal, drafts: new Map(),
            changed() {}, report() {}, confirm: () => true, bindServices(_manifest, _scope, options) {
                rooms.set(key, options);
                return {};
            } });
        return { session, life };
    };
    return env;
}

test('独立音频库 · 读写前检查持久实例，已卸载的旧窗口无法继续访问', async () => {
    const e = harness();
    const a = await e.open('A');
    await a.session.manage(R, 'install');
    await a.session.mount(R, {});
    const prior = e.rooms.get('A');
    await prior.verifyVoice();
    const other = await e.open('A');
    await other.session.manage(R, 'uninstall');
    await assert.rejects(prior.verifyVoice(), { code: 'EXPIRED' });
    await other.session.manage(R, 'clear');
    await other.session.manage(R, 'install');
    await other.session.mount(R, {});
    await assert.rejects(prior.verifyVoice(), { code: 'EXPIRED' });
    assert.notEqual(e.rooms.get('A').voiceEpoch, prior.voiceEpoch);
    assert.equal(e.rooms.get('A').voiceEpoch, e.epochs.get('A'));
});

test('独立音频库 · 失败后保留重试标记，重开可继续，最终回执丢失时幂等，不删除其他聊天', async () => {
    const e = harness();
    const a = await e.open('A'), b = await e.open('B');
    for (const room of [a, b]) {
        await room.session.manage(R, 'install');
        const el = {};
        await room.session.mount(R, el);
        await el.sdk.store.write({ text: '尚未清除' }, 0);
    }
    const other = structuredClone(e.records.get('B'));
    await a.session.manage(R, 'uninstall');
    e.fail = true;
    await assert.rejects(a.session.manage(R, 'clear'), { code: 'STORAGE' });
    assert.equal(e.records.get('A').data[R].value.text, '尚未清除');
    assert.equal(a.session.snapshot().apps.find(x => x.id === R).clearing, true);
    await assert.rejects(a.session.manage(R, 'install'), { code: 'BUSY' });
    a.life.abort();
    const re = await e.open('A');
    e.fail = false;
    e.failFinal = true;
    await assert.rejects(re.session.manage(R, 'clear'), /回执/u);
    e.failFinal = false;
    await re.session.manage(R, 'clear');
    assert.equal(e.clears.length, 3);
    assert.deepEqual(e.clears[0], e.clears[1]);
    assert.deepEqual(e.clears[0], e.clears[2]);
    assert.equal(e.records.get('A').data[R], undefined);
    assert.equal(e.records.get('A').audioPending, undefined);
    assert.equal(e.records.get('A').preferences[R], undefined);
    assert.equal(e.epochs.has('B'), false);
    assert.deepEqual(e.records.get('B'), other);
});
