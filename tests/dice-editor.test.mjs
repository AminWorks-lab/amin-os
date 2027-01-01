import test from 'node:test';
import assert from 'node:assert/strict';
import { empty, makeRoll, replay, receipt } from '../apps/dice/model.js';
import { mountEditor } from '../apps/dice/index.js';
import { targetKey } from '../apps/dice/settlement.js';

function view(value = empty(), extra = {}) {
    const control = new AbortController(), changes = [], notices = [], calls = [];
    const doc = {
        createElement(tag) {
            return {
                tag, ownerDocument:doc, children:[], style:{}, dataset:{}, textContent:'', hidden:false,
                append(child) { child.parent = this; this.children.push(child); },
                contains(child) { return this === child || this.children.some(c => c.contains(child)); },
                remove() { this.parent.children = this.parent.children.filter(item => item !== this); },
                replaceChildren() { this.children = []; },
                get(id) {
                    if (this.dataset.testid === 'dice-' + id) return this;
                    for (const child of this.children) { const item = child.get(id); if (item) return item; }
                },
            };
        },
    };
    const root = doc.createElement('main');
    let n = 0, input = '原文';
    const options = {
        value, saved:structuredClone(value), signal:control.signal, newId:()=>'new-' + (++n),
        change:v=>changes.push(structuredClone(v)), notice:text=>notices.push(text),
        confirm:async ()=>true,
        host:{
            input:()=>({ value:input, token:input }),
            setInput(text,token) { assert.equal(token,input); input=text; return {token:text}; },
        },
        batch:{ async open() {
            return {
                owners:[{ id:'amin.dice', name:'骰子', targets:[] },{ id:'amin.status',name:'属性',
                    targets:[{id:'hp',kind:'number',title:'体力',value:'12'}] }],
                assertActive() {}, async verify() {}, async commit(commands) { calls.push(commands); return false; },
            };
        } },
        ...extra,
    };
    const close = mountEditor(root,options);
    return {
        value, changes, notices, calls, close, control, root,
        get input() { return input; }, set input(v) { input = v; },
        get:id=>root.get(id),
        async click(id) {
            const el = root.get(id);
            assert.ok(el, '缺少控件 ' + id);
            if (el.type === 'checkbox') { el.checked = !el.checked; el.onchange?.(); }
            else await el.onclick();
        },
        set(id,value) {
            const el = root.get(id);
            assert.ok(el,'缺少控件 ' + id);
            el.value = value;
            el.onchange?.();
        },
    };
}

function rolls(n) {
    const data = empty();
    for (let i=0; i<n; i++) data.rolls.push(makeRoll(data,{formula:'d6',label:'第'+ i +'批'},'r'+i,()=>2));
    return data;
}

test('通用公式出错不存档，保存失败后保留一批固定结果并拒绝重掷', async () => {
    let attempts = 0;
    const h = view(empty(),{save:async()=>{attempts++;return false;}});
    h.set('formula','d20+');
    await h.click('roll');
    assert.equal(h.value.rolls.length,0);
    h.set('formula','4d6kh3');
    h.set('batch','2');
    await h.click('roll');
    assert.equal(h.value.rolls[0].faces.length,8);
    assert.match(h.get('breakdown').textContent,/舍弃/);
    assert.equal(h.get('fixed').textContent,'待保存');
    assert.equal(h.get('append'),undefined);
    const before = structuredClone(h.value);
    await h.click('reroll-0');
    await h.click('quick-20');
    assert.deepEqual(h.value,before);
    assert.equal(attempts,1);
    assert.equal(h.changes.length,1);
});

test('独立配置 D20 和 CoC 7，不需要时钟或外部来源，快捷单掷不套用此前批量', async () => {
    const a = view(empty(),{ batch:undefined });
    a.set('mode','dnd');
    a.set('advantage','advantage');
    a.set('dc','20');
    await a.click('roll');
    assert.equal(a.value.rolls[0].faces.length,2);
    const b = view(empty(),{ batch:undefined });
    b.set('mode','coc'); b.set('bonus','2'); b.set('penalty','1');
    await b.click('roll');
    assert.equal(b.value.rolls[0].faces.length,3);
    assert.match(b.get('breakdown').textContent,/奖励1取低/);
    const c = view();
    c.set('batch','20');
    await c.click('quick-8');
    assert.equal(c.value.rolls[0].settings.formula,'1d8');
    assert.equal(c.value.rolls[0].faces.length,1);
});

test('历史翻页保持选择，按时间追加，撤销只保护最后一次追加', async () => {
    const h = view(rolls(8));
    await h.click('select-0');
    await h.click('next');
    await h.click('select-1');
    await h.click('append-selected');
    assert.equal(h.input,'原文\n' + replay(h.value.rolls[0]).text + '\n\n' + replay(h.value.rolls[7]).text);
    await h.click('undo');
    assert.equal(h.input,'原文');
    await h.click('prev');
    await h.click('append-0');
    h.input = '用户已修改';
    await h.click('undo');
    assert.equal(h.input,'用户已修改');
    assert.match(h.notices.at(-1), /改动/);
    assert.equal(h.changes.length,0);
});

test('保存和加载预设只更新当前偏好，延迟删除确认关闭后不会写入', async () => {
    const prefs = {value:null,version:0};
    let writes = 0;
    const h = view(empty(),{ preferences:{
        read:()=>structuredClone(prefs), async write(value, version) {
            writes++;
            assert.equal(prefs.version,version);
            prefs.value=value;
            return {version:++prefs.version};
        },
    }, confirm:()=>{h.close();return true;}});
    h.set('preset-name','常用');
    h.set('formula','2d8kl1');
    await h.click('save-preset');
    h.set('formula','d10');
    await h.click('load-0');
    assert.equal(h.get('formula').value,'2d8kl1');
    assert.equal(h.value.rolls.length,0);
    await h.click('remove-preset-0');
    assert.equal(writes,1);
    assert.equal(h.changes.length,0);
});

test('准确关联已发消息并识别失配，旧楼只读且不读取之后消息', async () => {
    const v = rolls(1);
    const row = { floor:3,isUser:true,text:replay(v.rolls[0]).text,candidate:'a',revision:'r' };
    const h = view(v,{host:{timeline:()=>[row]}});
    await h.click('link-0');
    assert.equal(v.links[0].floor,3);
    assert.match(h.get('match-0').textContent,/已核对/);
    const changed = view(v,{host:{timeline:()=>[{...row,text:'已修改'}]}});
    assert.match(changed.get('match-0').textContent,/有变化/);
    const old = view(v,{readOnly:true,host:{timeline(){assert.fail('不读取后来的消息');}}});
    for (const id of ['quick-6','append','link-0','settlement','roll','reroll-0']) assert.equal(old.get(id),undefined);
    assert.ok(old.get('history-0'));
});

test('聊天偏好仅保存关联指纹，编辑消息后旧进度仍显示失配，预设修改不会抹去关联', async () => {
    const value = rolls(1), original = structuredClone(value);
    const row = { floor:7,isUser:true,text:'私密正文\n'+replay(value.rolls[0]).text,candidate:'first',revision:'v1' };
    let settings = { version:0,value:null };
    const preferences = {
        read:()=>structuredClone(settings),
        async write(next,version) {
            assert.equal(settings.version,version);
            settings = { value:structuredClone(next), version:version + 1 };
            return settings;
        },
    };
    const options = {preferences,host:{timeline:()=>[row]}};
    const h = view(value,options);
    await h.click('link-0');
    assert.deepEqual(settings.value,{ presets:[], links:[{id:'r0',floor:7,candidate:'first',revision:'v1'}] });
    assert.deepEqual(value,original);
    assert.equal(h.changes.length,0);
    h.set('preset-name','随手掷');
    await h.click('save-preset');
    assert.equal(settings.value.presets.length,1);
    assert.equal(settings.value.links.length,1);
    row.revision = 'v2';
    const changed = view(value,options);
    assert.match(changed.get('match-0').textContent,/有变化/);
    assert.equal(changed.get('link-0'),undefined);
    const old = view(value,{readOnly:true,preferences:{read(){assert.fail('不访问聊天偏好');}}});
    assert.equal(old.get('match-0'),undefined);
});

test('消息归属在点击时再次核对，展示后的候选变更不得写入偏好', async () => {
    const value = rolls(1);
    const row = { floor:3,isUser:true,text:replay(value.rolls[0]).text,candidate:'first',revision:'r' };
    const h = view(value,{host:{timeline:()=>[row]},preferences:{
        read:()=>({ value:null, version:0 }), write:()=>assert.fail('禁止记录已经变化的候选'),
    }});
    row.candidate = 'second';
    await h.click('link-0');
    assert.match(h.notices.at(-1),/消息已变化/);
    assert.equal(h.changes.length,0);
});

test('行动模板不结算，预览取消后重试沿用同一批次，未确认不修改骰子内容', async () => {
    const h = view(rolls(1));
    await h.click('connect');
    await h.click('template-travel');
    assert.equal(h.calls.length,0);
    assert.equal(h.get('minutes').value,'0');
    await h.click('add-change');
    h.set('target-0',targetKey('amin.status','hp'));
    h.set('amount-0','3');
    h.set('action-roll','r0');
    await h.click('settle');
    await h.click('settle');
    assert.deepEqual(h.calls[0],h.calls[1]);
    assert.equal(h.calls[0][0].arg.after,'9');
    assert.equal(h.calls[0][1].arg.rollId,'r0');
    assert.equal(h.changes.length,0);
    const next = view(receipt(h.value,h.calls[0][1].arg));
    await next.click('append-action-0');
    assert.match(next.input,/旅行.*体力.*请勿再次/s);
});

test('按属性检定只生成固定骰点，离开、拒绝、迟到的授权不消耗随机数或提交', async () => {
    const accepted = view();
    accepted.set('mode','dnd');
    await accepted.click('connect');
    accepted.set('bound-field',targetKey('amin.status','hp'));
    accepted.set('bound-mode','score');
    await accepted.click('bound-roll');
    assert.equal(accepted.value.rolls[0].settings.modifier,1);
    assert.equal(accepted.calls.length,0);
    for (const op of ['cancel','close','leave']) {
        const h = view(empty(),{ confirm:async()=>{
            if (op === 'close') h.close();
            if (op === 'leave') h.control.abort();
            return op !== 'cancel';
        } });
        h.set('mode','coc');
        await h.click('connect');
        h.set('bound-field',targetKey('amin.status','hp'));
        h.set('bound-mode','coc');
        await h.click('bound-roll');
        assert.deepEqual(h.value,empty());
    }
});
