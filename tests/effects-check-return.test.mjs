import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, contracts } from '../catalog.js';
import { createDirectory } from '../core/directory.js';
import { openSession } from '../core/session.js';
import { checkCommit, emptyRecord } from '../core/storage.js';
import { selection } from '../host/selection.js';
import { applyBatch, emptyGraph, encode, decode, locate, content } from '../services/progress/model.js';
import { createShell } from '../ui/shell.js';
import { defaults, definition } from '../apps/effects/library.js';
import * as effects from '../apps/effects/model.js';
import * as dice from '../apps/dice/model.js';
import * as scene from '../apps/scene/model.js';
import * as characters from '../apps/characters/model.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const run = (name, body) => test('检定往返 · ' + name, { skip: !dom }, body);
const E = 'amin.effects', D = 'amin.dice', S = 'amin.scene', C = 'amin.characters';
const models = new Map([[E,effects], [D,dice], [S,scene], [C,characters]].map(([id,model]) => [id,{...model,schema:1}]));
const directory = createDirectory(catalog, contracts);
const turn = () => new Promise(resolve => setImmediate(resolve));

async function room(t, { fresh = false } = {}) {
    const { window } = new dom.JSDOM('<main></main>', { pretendToBeVisual:true });
    const life = new AbortController(), drafts = new Map();
    const row = { mes:'登船', swipe_id:0, swipes:['登船','留下'] };
    const ctx={chat:[row]};
    const scope = { key:'demo', label:'模拟聊天', context:()=>ctx, assertActive:()=>life.signal.throwIfAborted() };
    const ticket = selection(scope);
    const skill = { ...definition('lantern'), name:'提灯', original:'照亮近处', scope:'甲板', mode:'direct' };
    let disk = { ...emptyRecord(scope.key), revision:1, token:'initial',
        preferences:{ [E]:{version:1, value:{ ...defaults(), skills:[skill] }} } };
    for (const id of models.keys()) disk.apps[id]={ instance:'first-'+id, enabled:true };
    let raw, writes=0;
    if (!fresh) {
        const graph = applyBatch(emptyGraph(scope.key),ticket.tokens,models,{head:-1,label:'初始进度',values:{
            [C]:{ people:[characters.person('other','守夜人'),
                { ...characters.person('crew','守夜人'), traits:[{id:'watch',kind:'number',name:'观察',value:'60'}] }] },
            [S]:{ ...scene.empty(), current:'ship', places:[scene.place('ship','甲板')] },
        }});
        const encoded=encode(graph,scope.key,models);
        raw=encoded.raw;
        disk.progress=encoded.meta;
    }
    const storage = {
        async load() { return structuredClone(disk); },
        async rawProgress() { return raw; },
        async commit(previous,next,verify,signal,attachment) {
            verify();
            checkCommit(previous,next,disk);
            assert.ok(attachment);
            assert.equal(attachment.previous,raw);
            raw=attachment.raw;
            disk=structuredClone(next);
            writes++;
        },
    };
    const shell=createShell({document:window.document,directory});
    const shadow=window.document.getElementById('amin-platform').shadowRoot;
    t.after(()=>{life.abort();shell.dispose();window.close();});
    const session=await openSession({scope,directory,contracts,storage,signal:life.signal,drafts,
        changed:shell.changed,report:shell.report,confirm:shell.confirm,openApp:shell.openApp,committed(){}});
    shell.setScope(scope,session,life.signal);
    const find=id=>Array.from(shadow.querySelectorAll('[data-testid="'+id+'"]')).find(el=>!el.closest('.desk-stash'));
    const get=id=>{const el=find(id);assert.ok(el,id+' 缺失 '+shadow.textContent.slice(-360));return el;};
    const fill=(id,value)=>{const el=get(id);el.value=value;el.dispatchEvent(new window.Event('input',{bubbles:true}));};
    async function wait(predicate,label) {
        const end=Date.now()+1800;
        while(!predicate() && Date.now()<end) await new Promise(resolve=>setTimeout(resolve,5));
        assert.ok(predicate(),label+' '+shadow.textContent.slice(-440));
    }
    async function press(id,consent) {
        const el=get(id);
        assert.equal(el.disabled,false,id);
        const pending=el.onclick();
        if(consent!==undefined){
            await wait(()=>find('consent-yes'),id+' 未显示确认');
            get(consent?'consent-yes':'consent-cancel').click();
        }
        await pending;
        await turn();
    }
    function read(id) {
        const graph=decode(scope.key,disk.progress,raw,models);
        return content(graph,locate(graph,ticket.tokens).head,id,models.get(id));
    }
    async function prepare() {
        await shell.openApp(E);
        await press('effects-library');
        await press('effects-launch-0');
        fill('effects-use-user','守夜人');
        fill('effects-use-command','检查灯芯');
    }
    async function roll() {
        const count=writes;
        fill('dice-label','甲板观察');
        await press('dice-roll');
        await wait(()=>writes===count+1 && find('dice-history-0'),'固定结果未保存');
        return read(D).rolls.at(-1);
    }
    return { shell, row, drafts, read, get, find, fill, wait, press, prepare, roll, writes:()=>writes };
}

for (const fresh of [false,true]) run((fresh?'空进度':'已有进度')+'保存检定后返回，保留手写信息，仅显式填入才关联，不自动发动',async t=>{
    const h=await room(t,{fresh});
    await h.prepare();
    const original=h.get('effects-use-command');
    await h.press(fresh ? 'effects-new-check' : 'related-dice');
    await h.wait(()=>h.find('dice-roll'),'未到骰子面板');
    assert.equal(h.writes(),0);
    const result=await h.roll(), text=dice.replay(result).text;
    await h.press('switch-app');
    assert.equal(h.get('effects-use-command'),original);
    assert.equal(h.get('progress-newer').hidden,false);
    assert.equal(h.get('effects-use-user').value,'守夜人');
    assert.equal(original.value,'检查灯芯');
    await h.press('effects-checks',false);
    assert.equal(h.get('progress-newer').hidden,true);
    assert.equal(original.value,'检查灯芯');
    assert.ok(!h.find('effects-fixed') && !h.drafts.get(E)?.memory.draft);
    await h.press('effects-checks',true);
    assert.equal(h.get('effects-fixed').value,result.id);
    assert.ok(h.get('effects-fixed-preview').textContent.includes(text));
    assert.equal(original.value,'检查灯芯');
    await h.press('effects-fill');
    assert.equal(original.value,'检查灯芯\n'+text);
    assert.equal(h.get('effects-use-user').value,'守夜人');
    assert.ok(h.find('effects-unlink-'+result.id));
    assert.ok(!h.drafts.get(E)?.memory.draft);
    assert.equal(h.writes(),1);
    assert.deepEqual(h.read(E),effects.empty());
    await h.press('effects-activate',false);
    assert.equal(original.value,'检查灯芯\n'+text);
    assert.equal(h.writes(),1);
    assert.ok(!h.drafts.get(E)?.memory.draft);
    await h.press('effects-activate',true);
    const draft=Object.values(h.drafts.get(E).memory.draft.entries)[0].value;
    assert.equal(draft.effects[0].user,'守夜人');
    assert.ok(effects.hasCheck(draft,result.id));
    assert.deepEqual(h.read(E),effects.empty());
    assert.equal(h.writes(),1);
});

run('检定之外另存了场景，拒绝把能力表单挪到新版本',async t=>{
    const h=await room(t);
    await h.prepare();
    await h.press('related-dice');
    await h.wait(()=>h.find('dice-roll'),'未到骰子面板');
    await h.roll();
    await h.shell.openApp(S);
    h.fill('scene-weather','暴雨');
    await h.press('progress-save');
    await h.wait(()=>h.writes()===2,'场景没有保存');
    assert.equal(h.read(S).places[0].weather,'暴雨');
    // A later roll must not mask the intervening scene edit.
    await h.shell.openApp(D);
    await h.roll();
    await h.press('switch-app');
    await h.press('effects-checks');
    assert.match(h.get('progress-notice').textContent,/其他进度变化|其他操作/);
    assert.equal(h.get('effects-use-command').value,'检查灯芯');
    assert.ok(!h.find('effects-fixed') && !h.find('consent-yes'));
    assert.equal(h.writes(),3);
    assert.deepEqual(h.read(E),effects.empty());
    assert.equal(h.get('progress-newer').hidden,false);
    await h.press('progress-reopen');
    await h.wait(()=>h.find('effects-library'),'重新读取失败');
    assert.equal(h.get('progress-newer').hidden,true);
    assert.equal(h.writes(),3);
});

run('切换候选后，旧表单不可读取上一条候选的检定',async t=>{
    const h=await room(t);
    await h.prepare();
    await h.press('related-dice');
    await h.wait(()=>h.find('dice-roll'),'未到骰子面板');
    await h.roll();
    await h.press('switch-app');
    h.row.swipe_id=1;
    h.row.mes=h.row.swipes[1];
    await h.press('effects-checks');
    assert.ok(!h.find('effects-fixed') && !h.find('consent-yes'));
    assert.equal(h.writes(),1);
    assert.ok(!h.drafts.get(E)?.memory.draft);
});

run('人物卡检定保存后返回同名的第二人，直接再次发起另一种检定',async t=>{
    const h=await room(t);
    await h.shell.openApp(C);
    const picker=h.get('characters-select');
    picker.value='crew';
    picker.onchange();
    for (const mode of ['coc','dnd']) {
        h.get('characters-traits').open=true;
        await h.press('characters-check-'+mode+'-0',true);
        await h.wait(()=>h.find('dice-mode'),'检定表单未打开');
        assert.equal(h.get('dice-mode').value,mode);
        assert.equal(h.get(mode==='dnd'?'dice-modifier':'dice-skill').value,'60');
        const record=await h.roll();
        assert.equal(record.settings.mode,mode);
        await h.press('return-source');
        await h.wait(()=>h.find('characters-select'),'未能返回人物卡');
        assert.equal(h.get('characters-select').value,'crew');
        assert.equal(h.get('characters-value-0').value,'60');
    }
    assert.equal(h.writes(),2);
    assert.equal(h.read(D).rolls.length,2);
    assert.ok(!h.drafts.get(C)?.memory.draft);
});
