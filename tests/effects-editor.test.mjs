import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/effects/index.js';
import { defaults, definition } from '../apps/effects/library.js';
import { empty, launch, activation, reminders } from '../apps/effects/model.js';

class Node {
    constructor(tag) {
        this.tag = tag;
        this.dataset = {};
        this.style = {};
        this.children = [];
        this.ownerDocument = { createElement: tag => new Node(tag) };
    }
    append(node) { this.children.push(node); node.parentNode = this; }
    replaceChildren() { this.children = []; }
    contains(el) { return this === el || this.children.some(c => c.contains(el)); }
    remove() { this.parentNode.children = this.parentNode.children.filter(x => x !== this); }
    find(key) {
        if (this.dataset.testid === 'effects-' + key) return this;
        for (const c of this.children) {
            const result = c.find(key);
            if (result) return result;
        }
    }
}

const s = { ...definition('skill'), name:'月光', original:'能照亮甲板', rule:'舱内无效', scope:'甲板\n船头' };
function mount(options = {}) {
    let prefs = options.prefs ?? { ...defaults(), skills:[s] }, version = 4, n = 0;
    const calls = [], notices = [], confirmations = [], controller = new AbortController();
    const value = options.value ?? empty(), root = new Node('root');
    const clean = mountEditor(root, {
        signal: controller.signal, value, saved:structuredClone(value), newId: () => 'key' + ++n,
        preferences: { read: () => ({ value:prefs, version }), async write(next,v) {
            assert.equal(v,version);
            prefs = next;
            return { version:++version };
        } },
        confirm: async details => { confirmations.push(details); return true; },
        change: updated => calls.push(structuredClone(updated)),
        notice: (msg,err) => notices.push({ msg,err }), ...options,
    });
    function get(key) {
        const el = root.find(key);
        assert.ok(el,'控件缺失 ' + key + ' · ' + JSON.stringify(notices.at(-1)));
        return el;
    }
    function input(key, next) {
        const el = get(key);
        if (el.type === 'checkbox') el.checked = next;
        else el.value = next;
        (el.oninput ?? el.onchange)();
    }
    return { get, root, value, notifications:notices, calls, confirmations, clean, controller,
        prefs: () => prefs, click: key => get(key).onclick(), input };
}

test('模拟界面手写、分组、隐藏、找回、跨聊复制和删除分组均不产生剧情写入', async () => {
    const x = mount({ prefs:defaults() });
    const { click,input,get } = x;
    await click('library');
    await click('groups');
    input('group-name','夜间');
    await click('add-group');
    await click('new');
    input('name','月光');
    input('group',x.prefs().groups[0].id);
    input('original','原文');
    input('rule','提醒');
    await click('save-skill');
    await click('hide-0');
    assert.ok(!x.root.find('launch-0'));
    input('view','hidden');
    await click('hide-0');
    await click('delete-0');
    input('view','deleted');
    await click('restore-0');
    await click('transfer-library');
    input('select-' + x.prefs().skills[0].id,true);
    await click('export');
    input('json',get('output').value);
    await click('import');
    assert.equal(x.prefs().skills.length,2);
    await click('groups');
    await click('drop-0');
    assert.equal(x.prefs().skills[0].group,'');
    assert.equal(x.prefs().skills[1].rule,'提醒');
    assert.equal(x.calls.length,0);
    x.clean();
});

test('模拟界面选书、筛选、AI 起草与采用分开，原书不动，误切需确认', async () => {
    const source = Object.freeze({ title:'海风', text:'  第一行\n第二行 ', source:'气候' });
    let prompt;
    const x = mount({ host:{
        async listSources(kind) { assert.equal(kind,'world'); return [source]; },
        canGenerate: () => true,
        async generate(input, options) { prompt = input; options.assertActive(); return '草案'; },
    }, confirm:async () => false });
    const { click,input,get } = x;
    await click('library');
    await click('books');
    input('filter','缺失');
    assert.ok(!x.root.find('copy-0'));
    input('filter','气候');
    await click('copy-0');
    assert.equal(get('original').value,source.text);
    input('rule','已知规则');
    input('request','缩短');
    await click('draft');
    assert.match(prompt,/海风.*第一行.*已知规则.*缩短/);
    assert.equal(get('rule').value,'已知规则');
    input('candidate','修改版');
    await click('adopt');
    await click('records');
    assert.equal(get('rule').value,'修改版');
    assert.equal(x.prefs().skills.length,1);
    await click('save-skill');
    assert.equal(x.prefs().skills[1].rule,'修改版');
    assert.equal(x.prefs().skills[1].original,source.text);
    assert.equal(x.calls.length,0);
});

test('能力原文可以显式填入提醒草稿，保留换行，不自动保存、发送或开启提醒', async () => {
    const x = mount({ host: { canGenerate: () => true, generate: () => assert.fail() } });
    await x.click('library');
    await x.click('new');
    await x.click('rule-from-original');
    assert.match(x.notifications.at(-1).msg, /先填写/);
    x.input('name', '雾灯');
    const original = '  起雾时\n照亮甲板  ';
    x.input('original', original);
    await x.click('rule-from-original');
    assert.equal(x.get('rule').value, original);
    assert.equal(x.confirmations.length, 0);
    assert.equal(x.prefs().skills.length, 1);
    await x.click('save-skill');
    assert.equal(x.prefs().skills[1].rule, original);
    assert.equal(x.prefs().enabled, false);
    assert.equal(x.calls.length, 0);
});

test('替换规则须确认，取消、超长、确认期间改动均保留现有输入', async () => {
    let confirm = () => false;
    const x = mount({ confirm: request => confirm(request) });
    await x.click('library');
    await x.click('edit-0');
    await x.click('rule-from-original');
    assert.equal(x.get('rule').value, s.rule);
    confirm = () => { x.input('rule', '刚刚手写'); return true; };
    await x.click('rule-from-original');
    assert.equal(x.get('rule').value, '刚刚手写');
    x.input('original', '甲'.repeat(8001));
    confirm = () => assert.fail();
    await x.click('rule-from-original');
    assert.match(x.notifications.at(-1).msg, /8000/);
    assert.equal(x.get('rule').value, '刚刚手写');
    x.input('original', '乙'.repeat(8000));
    confirm = () => true;
    await x.click('rule-from-original');
    assert.equal(x.get('rule').value, '乙'.repeat(8000));
    assert.equal(x.prefs().skills[0].rule, s.rule);
});

test('发动和调整只复制对应的能力快照，不改能力库，去掉逐条勾选', async () => {
    const x = mount();
    await x.click('library');
    await x.click('launch-0');
    await x.click('rule-from-original');
    assert.equal(x.get('use-rule').value, s.original);
    assert.ok(!x.root.find('use-notify'));
    x.input('use-user', '甲');
    x.input('use-target', '乙');
    await x.click('activate');
    assert.equal(x.value.effects[0].rule, s.original);
    assert.equal(x.prefs().skills[0].rule, s.rule);
    const y = mount({ value: structuredClone(x.value), prefs: { ...defaults(), skills: [{ ...s, original: '后改原文' }] } });
    await y.click('adjust-0');
    y.input('use-rule', '');
    await y.click('rule-from-original');
    assert.equal(y.get('use-rule').value, s.original);
    assert.ok(!y.root.find('use-notify'));
    assert.equal(y.prefs().enabled, false);
    assert.equal(y.calls.length, 0);
});

test('模拟界面逐候选发动、转让、分割、暂停、解除、彻底撤销和正文预览', async () => {
    const x = mount();
    const { click,input } = x;
    await click('library');
    await click('launch-0');
    input('use-user','甲');
    await click('activate');
    assert.match(x.notifications.at(-1).msg,/目标/);
    input('use-target','乙');
    await click('activate');
    assert.equal(x.calls.length,1);
    await click('preview');
    assert.ok(!x.root.find('enabled') && !x.root.find('save-prefs'));
    assert.match(x.get('story-text').textContent,/舱内无效/);
    assert.equal(reminders(x.value,x.prefs()).length,1);
    await click('records');
    await click('transfer-0');
    input('recipient','丙');
    await click('apply');
    await click('split-0');
    input('part-1',true);
    await click('apply');
    await click('adjust-0');
    input('use-rule','灯光转暗');
    await click('apply');
    await click('pause-1');
    assert.equal(reminders(x.value,x.prefs()).length,1);
    await click('resume-1');
    await click('end-0');
    assert.equal(x.value.effects[0].state,'ended');
    assert.match(reminders(x.value,x.prefs())[0].text,/已解除 · 仅历史[\s\S]*灯光转暗/);
    await click('remove-0');
    assert.doesNotMatch(reminders(x.value,x.prefs())[0].text,/灯光转暗/);
    assert.equal(x.value.effects[0].rule,s.rule);
    assert.equal(x.value.effects[0].target,'丙');
    assert.equal(x.prefs().skills[0].rule,s.rule);
});

test('跨应用核对时钟、固定检定和周期目标，直接发动明确无目标', async () => {
    const x = mount({ batch: { async open() { return {
        owners:[{ id:'amin.inventory', name:'账本', targets:[{ id:'coin',title:'金币',kind:'number' }] }],
        query(owner, method) { return method === 'minutes' ? 200 : [{ id:'die',text:'固定检定 15' }]; },
        assertActive() {},
    }; } } });
    const { click,input } = x;
    await click('sample-clock');
    await click('advance');
    await click('library');
    await click('launch-0');
    input('use-mode','direct');
    input('use-user','甲');
    await click('checks');
    input('fixed','die');
    await click('fill');
    input('cycle',true);
    input('interval','30');
    input('delta','-1');
    await click('choose-target');
    input('cycle-target','0');
    await click('activate');
    assert.equal(x.value.effects[0].target,'');
    assert.equal(x.value.effects[0].command,'固定检定 15');
    assert.equal(x.value.effects[0].cycle.next,230);
});

test('切换表单、编辑原文、聊天中止时异步草稿均不会回流', async () => {
    for (const reason of ['page','input','abort']) {
        let finish;
        const x = mount({ host:{ canGenerate:()=>true, generate:()=>new Promise(resolve => { finish = resolve; }) } });
        await x.click('library');
        await x.click('edit-0');
        const promise = x.click('draft');
        if (reason === 'page') await x.click('library');
        if (reason === 'input') x.input('original','改写');
        if (reason === 'abort') x.controller.abort();
        finish('迟到的提醒');
        await promise;
        assert.ok(!x.root.find('candidate'));
        assert.equal(x.prefs().skills[0].rule,s.rule);
        assert.equal(x.calls.length,0);
    }
});

test('单独读取全局启用书不自动生成，起草后再改原文会阻止采用旧草稿', async () => {
    const reads = [];
    let generations = 0;
    const x = mount({ host:{
        async listSources(kind) { reads.push(kind); return [{ source:'全局已启用 · 海岛',title:'海岛',text:'潮汐' }]; },
        canGenerate:()=>true, async generate() { generations++; return '旧草稿'; },
    } });
    await x.click('library');
    assert.deepEqual(reads,[]);
    await x.click('global-books');
    await x.click('copy-0');
    assert.deepEqual(reads,['world-global']);
    assert.equal(generations,0);
    await x.click('draft');
    x.input('original','已更改的潮汐');
    await x.click('adopt');
    assert.equal(x.get('rule').value,'');
    assert.match(x.notifications.at(-1).msg,/依据已变化/);
    assert.equal(generations,1);
});

test('只读楼层不检查偏好、不暴露动作，版本冲突不丢编辑', async () => {
    const value = launch(empty(),s,{ ...activation(s),user:'甲',target:'乙' },'e');
    const read = mount({ readOnly:true, value, preferences:{ read:()=>assert.fail('不应读取当前偏好') } });
    assert.ok(!read.root.find('adjust-0') && !read.root.find('library'));
    const x = mount({ preferences:{ read:()=>({value:null,version:0}), write:async()=>{ throw Error('版本冲突'); } } });
    await x.click('library');
    await x.click('new');
    x.input('name','能力');
    x.input('original','正文');
    await x.click('save-skill');
    assert.equal(x.get('original').value,'正文');
    assert.equal(x.notifications.at(-1).msg,'版本冲突');
    assert.equal(x.calls.length,0);
});

test('真实固定 d20 的确认前后复查，取消、重复填入、重复发动和移除后的再次使用', async () => {
    const dice = await import('../apps/dice/model.js');
    const { transaction } = await import('../services/progress/batch.js');
    const rolls = dice.empty();
    rolls.rolls.push(dice.makeRoll(rolls,{mode:'dnd',dc:12},'roll-2027-A',()=>16,1));
    const [result] = dice.blocks(rolls);
    const frame = { entries:new Map([['amin.dice',{ model:dice,value:rolls }]]), check(){}, verify(){} };
    let accepted = false, prompts = 0;
    const x = mount({
        batch: { async open() { return transaction({ source:'amin.effects', frame, prefs:()=>({}),
            list:[{ id:'amin.dice',name:'骰子' }], assertActive(){} }); } },
        confirm: async details => {
            if (details.title === '确认发动？') {
                prompts++;
                assert.ok(details.preview.includes(result.id));
                return accepted;
            }
            return true;
        },
    });
    const { click, input, get } = x;
    async function open() {
        await click('library');
        await click('launch-0');
        input('use-user','乙');
        input('use-target','甲');
        await click('checks');
    }
    await open();
    input('fixed', result.id);
    await click('fill');
    await click('fill');
    assert.equal(get('use-command').value,result.text);
    assert.match(x.notifications.at(-1).msg,/重复/);
    await click('activate');
    assert.equal(x.value.effects.length,0);
    assert.equal(x.value.checks,undefined);
    accepted=true;
    await click('activate');
    assert.equal(prompts,2);
    assert.equal(x.value.effects.length,1);
    assert.deepEqual(x.value.checks,[{rollId:result.id,effectId:x.value.effects[0].id}]);
    await open();
    assert.equal(x.root.find('fixed'),undefined);
    input('use-command',result.text);
    await click('activate');
    assert.equal(x.value.effects.length,1);
    assert.equal(prompts,2);
    await click('records');
    await click('remove-0');
    assert.equal(x.value.effects.length,0);
    await open();
    assert.equal(x.root.find('fixed'),undefined);
    assert.equal(x.value.checks[0].rollId,result.id);
    x.clean();
});

test('发动前修改固定结果或确认过程中骰点失效，不写入回执', async () => {
    const block={id:'fixed-one',text:'【骰子 · 判断 · #fixedone】\n15'};
    let valid=true;
    const x=mount({ batch:{open:async()=>({
        query:()=>[block],assertActive(){},verify(){if (!valid) throw Error('候选过期');},
    })},confirm:async()=>{valid=false;return true;} });
    await x.click('library');
    await x.click('launch-0');
    x.input('use-user','甲');
    x.input('use-target','乙');
    await x.click('checks');
    x.input('fixed',block.id);
    await x.click('fill');
    x.input('use-command',block.text.replace('15','20'));
    await x.click('activate');
    assert.match(x.notifications.at(-1).msg,/修改/);
    x.input('use-command',block.text);
    await x.click('activate');
    assert.match(x.notifications.at(-1).msg,/过期/);
    assert.deepEqual(x.value,empty());
    x.clean();
});

test('能力库和生效记录定位按稳定 ID，隐藏能力不自动打开', () => {
    const library=mount({focusId:'skill:'+s.id});
    assert.ok(library.get('focused'));
    assert.ok(library.get('launch-0'));
    const value=launch(empty(),s,{...activation(s),user:'甲',target:'乙'},'rec');
    const effect=mount({value,focusId:'rec'});
    assert.ok(effect.get('focused'));
    const hidden=mount({prefs:{ ...defaults(),skills:[{...s,hidden:true}] },focusId:'skill:'+s.id});
    assert.equal(hidden.root.find('focused'),undefined);
    assert.match(hidden.notifications.at(-1).msg,/不可见/);
    [library,effect,hidden].forEach(view=>view.clean());
});

test('范围空白自动处理，重复默认范围和过长检定均能直接纠正',async()=>{
    const block={id:'fixed-long',text:'【骰子 · 很长的结果】\n'+'甲'.repeat(4000)};
    const x=mount({batch:{async open(){return { query(){return [block];},assertActive(){} };}}});
    const {get,input,click}=x;
    await click('library');
    await click('edit-0');
    input('scope','船头\n 船头');
    await click('save-skill');
    assert.match(x.notifications.at(-1).msg,/重复/);
    assert.equal(get('scope').value,'船头\n 船头');
    input('scope','');
    await click('save-skill');
    await click('launch-0');
    input('use-user','甲');
    input('use-target','乙');
    input('use-command','保留这条指令');
    await click('checks');
    input('fixed',block.id);
    await click('fill');
    assert.match(x.notifications.at(-1).msg,/4000/);
    assert.equal(get('use-command').value,'保留这条指令');
    assert.ok(!x.root.find('unlink-'+block.id));
    await click('activate');
    assert.equal(x.value.effects[0].scope,'仅指定目标');
    assert.equal(x.value.effects[0].command,'保留这条指令');
    assert.equal(x.value.checks,undefined);
});
