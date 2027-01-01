import assert from 'node:assert/strict';
import test from 'node:test';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { checkCommit, emptyRecord } from '../core/storage.js';
import { applyBatch, emptyGraph, encode } from '../services/progress/model.js';
import * as effects from '../apps/effects/model.js';
import { defaults, definition } from '../apps/effects/library.js';
import * as scene from '../apps/scene/model.js';
import * as information from '../apps/information/model.js';
import { setup } from './information-harness.mjs';

const E = 'amin.effects', S = 'amin.scene', I = 'amin.information';
const ref = { owner:E, ref:'active-check' };
const granted = [{ id:E, key:ref.ref }, { id:E, key:'effects:active' }];
const noop = () => {};

async function fixture(t) {
    const key = 'clock-test';
    const life = new AbortController();
    t.after(() => life.abort());
    const row = { mes:'登船', swipe_id:0, swipes:['登船','离岸'] };
    const ctx = { chat:[row] };
    const scope = { key, label:'模拟聊天', context:() => ctx, assertActive:() => life.signal.throwIfAborted() };
    const models = new Map([[E,effects],[S,scene],[I,information]].map(([app, model]) => [app,{ ...model, schema:1 }]));
    const skill = { ...definition('light'), name:'提灯', original:'照亮近处', scope:'船尾', duration:'20' };
    const active = effects.launch(effects.advance(effects.empty(),5), skill,
        { ...effects.activation(skill), user:'守夜人', target:'船长', command:'夜航信号' },ref.ref);
    const place = { ...scene.empty(), clock:24 };
    const info = { panels:[], links:[{ id:'link', left:ref, right:{ owner:S, ref:'clock' }, note:'检验关联' }] };
    const graph = applyBatch(emptyGraph(key),[],models,{ head:-1, label:'初始进度', values:{ [E]:active,[S]:place,[I]:info } });
    const encoded = encode(graph,key,models);
    let raw = encoded.raw, commits = 0;
    let data = { ...emptyRecord(key), revision:1, token:'initial', progress:encoded.meta,
        preferences:{ [E]:{ version:1, value:{ ...defaults(),skills:[skill] } } },
        appearance:{ live:granted } };
    for (const id of models.keys()) data.apps[id] = { instance:'initial-' + id, enabled:true };
    const storage = {
        async load() { return structuredClone(data); },
        async rawProgress() { return raw; },
        async commit(previous,next,verify,signal,attachment) {
            verify();
            checkCommit(previous,next,data);
            if (attachment) {
                assert.equal(attachment.previous,raw);
                raw = attachment.raw;
            }
            data = structuredClone(next);
            commits++;
        },
    };
    // Only replace the DOM editors. All model loaders, reading frames, permission
    // checks, the progress view, commit path and candidate selection are real.
    const mounted = new Map(), opened = [];
    const directory = createDirectory(catalog.map(pkg => [S,I].includes(pkg.manifest.id) ? {
        ...pkg, load:async() => ({ mountEditor(root,opts) { mounted.set(pkg.manifest.id,opts); } }),
    } : pkg),contracts);
    const session = await openSession({ scope,directory,contracts,storage,signal:life.signal,drafts:new Map(),
        report:noop,changed:noop,committed:noop,confirm:async()=>true,openApp:id=>opened.push(id) });
    async function mount(id) {
        const ui = setup('clock',noop,null);
        const close = await session.mount(id,ui.root);
        assert.ok(mounted.has(id),ui.text());
        return close;
    }
    async function advance() {
        const close = await mount(S);
        const editor = mounted.get(S);
        editor.change(scene.advance(editor.value,1,'进入下一分钟'));
        assert.equal(await editor.save(),true);
        assert.equal(mounted.get(S).saved.clock,25);
        close();
    }
    async function resolve() {
        const close = await mount(I);
        const result = await mounted.get(I).references.resolve([ref]);
        return { close,result };
    }
    function swipe(index) { row.swipe_id=index; row.mes=row.swipes[index]; }
    return {session,advance,resolve,swipe,opened,writes:()=>commits};
}

test('桌面会话按候选读取最新场景时钟，搜索、选择和已授权磁贴共同排除到期效果',async t=>{
    const {session,advance,swipe,writes}=await fixture(t);
    async function verify(on) {
        const hits = await session.search('夜航信号');
        assert.deepEqual(hits.map(hit=>hit.ref),on?[ref.ref]:[]);
        assert.ok((await session.search('提灯')).some(row=>row.ref==='skill:light'));
        const choices = await session.tileData({ pick:E });
        const rows = await session.tileData({ tiles:[...granted,{ id:E,key:'skill:light' }] });
        assert.equal(choices.some(row=>row.key==='skill:light'),true);
        assert.equal(rows.some(row=>row.key==='skill:light'),false);
        for (const list of [choices,rows]) {
            assert.equal(list.some(row=>row.key===ref.ref),on);
            assert.equal(list.find(row=>row.key==='effects:active').text,(on?1:0)+' 条可见生效记录');
        }
    }
    await verify(true);
    assert.equal(writes(),0);
    await advance();
    await verify(false);
    swipe(1);
    await verify(true);
    swipe(0);
    await verify(false);
    assert.equal(writes(),1);
});

test('同一会话内场景时间跨过到期点，旧目录授权失效，重查不再返回摘录或允许跳转',async t=>{
    const {advance,resolve,opened}=await fixture(t);
    const first=await resolve();
    assert.equal(first.result.items[0].missing,false);
    assert.match(first.result.items[0].text,/夜航信号/);
    await advance();
    await assert.rejects(first.result.open(E));
    first.close();
    const again=await resolve();
    assert.deepEqual(again.result.items,[{ ...ref, title:'', text:'', missing:true }]);
    await assert.rejects(again.result.open(E),{code:'DENIED'});
    assert.deepEqual(opened,[]);
    again.close();
});
