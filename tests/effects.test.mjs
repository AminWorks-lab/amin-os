import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, definition, draftPrompt, validatePreferences, importSkills, exportSkills, removeGroup } from '../apps/effects/library.js';
import { empty, validate, activation, launch, maintain, pending, settle, advance, reminders,
    references, targets, applyTarget, mapText, state, describe, summary } from '../apps/effects/model.js';

const skill = (props = {}) => ({ ...definition('skill', { title: '灯火', source: '夜间', text: '  原始\n正文  ' }),
    rule: '只能看清近处', scope: '甲板\n舱内', ...props });
const use = (s, props = {}) => ({ ...activation(s), target: '乙', user: '甲', notify: true, ...props });
const active = (props = {}) => launch(empty(), skill(), use(skill(), props), 'record');
const prefs = { ...defaults(), enabled: true };
const charge = { interval: 10, app: 'amin.status', target: 'field', delta: '-3', scale: true };

test('能力库跨聊天只导出所选定义，复制原文、规则和分组，重新分配标识', () => {
    const library = { ...prefs, groups: [{ id: 'g', name: '夜' }], skills: [skill({ group: 'g' }), skill({ id: 'other', name: '不公开' })] };
    const raw = exportSkills(library, ['skill']);
    assert.doesNotMatch(raw, /不公开|enabled|limit/);
    let n = 0;
    const next = importSkills(defaults(), raw, () => 'n' + ++n);
    assert.equal(next.enabled, false);
    assert.equal(next.skills[0].original, skill().original);
    assert.equal(next.skills[0].rule, skill().rule);
    assert.equal(next.skills[0].group, next.groups[0].id);
    assert.notEqual(next.skills[0].id, 'skill');
    const removed = removeGroup(next, next.groups[0].id);
    assert.equal(removed.skills[0].group, '');
    assert.equal(removed.groups.length, 0);
    assert.equal(validatePreferences(removed), true);
    for (const invalid of ['{}','[',raw.replace('"icon"', '"__proto__"'),raw.replace('"targeted"', '"invalid"')])
        assert.throws(() => importSkills(next, invalid, () => 'x'));
    assert.throws(() => importSkills(next, raw, () => 'n1'), /重复/);
    assert.throws(() => exportSkills({ ...prefs, skills:[skill({ deleted:true })] }, ['skill']));
    assert.match(draftPrompt(skill(), '短一些'), /只能看清近处.*短一些/);
});

test('直接发动不隐含自己或所有人，指定目标及使用者不得留空，作用范围可以留空', () => {
    for (const invalid of [{ target:' ' }, { user:'' }, { mode:'direct' }, { scope: null }, { rule:42 },  { scope:'船\n 船 ' }])
        assert.throws(() => active(invalid));
    const direct = active({ mode:'direct', target:'' });
    assert.match(describe(direct), /无指定目标/);
    assert.throws(() => maintain(direct,'record','transfer',{ target:'人' }));
    assert.throws(() => launch(empty(), skill({ hidden:true }), use(skill()), 'rec'));
    assert.throws(() => launch(empty(), skill({ deleted:true }), use(skill()), 'rec'));
    assert.equal(validate(direct), true);
    for (const x of [null, { ...direct, extra:1 }, { ...direct, clock:-1 },
        { ...direct, effects:[...direct.effects,...direct.effects] }, { ...direct, effects:[{ ...direct.effects[0], notify:1 }] }])
        assert.throws(() => validate(x));
});

test('规则快照与能力库、其他候选、分割结果互不污染，转让和解除可追溯', () => {
    const source = skill();
    const value = launch(empty(), source, use(source), 'record');
    source.rule = '外部变化';
    const modified = maintain(value,'record','adjust',{ rule:'分支规则' });
    const moved = maintain(modified,'record','transfer',{ target:'丙' });
    assert.equal(value.effects[0].target, '乙');
    assert.equal(value.effects[0].skill.rule, skill().rule);
    assert.match(moved.effects[0].history.at(-1), /乙 → 丙/);
    for (const parts of [[],['甲板','舱内'],['甲板','甲板'],['未知']])
        assert.throws(() => maintain(moved,'record','split',{ id:'new', parts }));
    const split = maintain(moved,'record','split',{ id:'new', parts:['甲板'] });
    assert.deepEqual(split.effects.map(r=>r.scope), ['舱内','甲板']);
    const ended = maintain(split,'new','end');
    assert.equal(ended.effects.length, 2);
    assert.equal(references(ended).length, 1);
    assert.throws(() => maintain(ended,'new','resume'));
    assert.equal(maintain(ended,'new','remove').effects.length,1);
    assert.match(summary(ended), /1 条生效/);
    const mapped = mapText(value, x => x.replaceAll('甲','丙'));
    assert.equal(mapped.effects[0].id, 'record');
    assert.equal(mapped.effects[0].user, '丙');
    assert.equal(value.effects[0].user, '甲');
});

test('旧授权只发送已选生效规则，新授权含历史且不改变联动锁定', () => {
    const legacy = { ...prefs, legacyEffects:true };
    assert.deepEqual(reminders(active(), { ...defaults(), legacyEffects:true }), []);
    assert.deepEqual(reminders(active({notify:false}), legacy), []);
    assert.deepEqual(reminders(active(), { ...legacy, limit:'1' }), []);
    assert.match(reminders(active({notify:false}), prefs)[0].text, /只能看清近处/);
    const a = active({locked:false});
    const paused = maintain(a,'record','pause');
    assert.deepEqual(reminders(paused, legacy), []);
    assert.match(reminders(paused, prefs)[0].text, /已暂停 · 仅历史/);
    assert.deepEqual(targets(paused), []);
    assert.deepEqual(targets(active()), []);
    assert.equal(reminders(maintain(paused,'record','resume'),prefs).length, 1);
    assert.doesNotMatch(reminders(a,prefs)[0].text, /原始/);
    const edit = { id:targets(a)[0].id, before:skill().scope, after:'甲板', by:'联动' };
    const b = applyTarget(a,edit);
    assert.equal(b.effects[0].scope,'甲板');
    assert.throws(() => applyTarget(b,edit));
    assert.throws(() => applyTarget(active(),edit));
    assert.throws(() => applyTarget(a,{ ...edit, by:{} }));
    assert.throws(() => applyTarget(a,{ ...edit, id:'record.notify' }));
});

test('时限按场景分钟标出到期历史，刷新不覆写快照', () => {
    const s = skill({ policy:'refresh', duration:'20' });
    assert.throws(() => launch(empty(),s,use(s),'one'), /时钟/);
    const a = launch(advance(empty(),0),s,use(s),'one');
    assert.equal(reminders(a,prefs,19).length,1);
    assert.match(reminders(a,prefs,20)[0].text, /已到期 · 仅历史/);
    assert.equal(reminders(a,{ ...prefs, legacyEffects:true },20).length,0);
    const b = launch(advance(a,5),s,use(s),'two');
    assert.equal(b.effects.length,1);
    assert.equal(b.effects[0].until,25);
    assert.equal(state(b.effects[0],25),'expired');
    assert.throws(() => advance(b,4));
    assert.throws(() => launch(b,s,use(s,{ rule:'不同规则' }),'three'), /快照/);
});

test('桌面搜索和磁贴按较晚剧情分钟核对时限，到期不再显示记录或计入统计', async () => {
    const { searchEntries, tiles } = await import('../apps/effects/model.js');
    const timed = skill({ duration:'20' });
    const library = { ...prefs, skills:[timed] };
    const data = launch(advance(empty(),5), timed, use(timed), 'rec');
    const snapshot = structuredClone(data);
    for (const [value, now, active] of [
        [data, undefined, true], [data, 24, true], [data, 25, false], [data, 30, false],
        [advance(data,25), 12, false], [advance(data,25), undefined, false],
    ]) {
        for (const rows of [searchEntries(value,library,now), tiles(value,library,now)]) {
            assert.equal(rows.some(r => r.id === 'rec'), active);
            assert.ok(rows.some(r => r.id === 'skill:skill'));
        }
        const count = tiles(value,library,now).find(r => r.id === 'effects:active');
        assert.equal(count.text, (active ? 1 : 0) + ' 条可见生效记录');
    }
    assert.deepEqual(data, snapshot);
});

test('叠层、暂停前到期周期、结算重验与分割不复制消耗', () => {
    const s = skill({ policy:'stack', cap:'2', duration:'40' });
    const a = launch(advance(empty(),0),s,use(s),'one',charge);
    const b = launch(a,s,use(s),'two',charge);
    assert.throws(() => launch(b,s,use(s),'three',charge), /上限/);
    const c = advance(b,21);
    assert.equal(pending(c)[0].amount, '-12');
    assert.throws(() => launch(c,s,use(s),'other',charge), /待结算/);
    assert.throws(() => maintain(c,'one','split',{ id:'x', parts:['甲板'] }), /待结算/);
    const paused = advance(maintain(c,'one','pause'),25);
    assert.throws(() => maintain(paused,'one','remove'), /待结算/);
    const selected = pending(paused);
    assert.equal(selected[0].cycles,2);
    assert.throws(() => settle(paused,[{ ...selected[0], amount:'100' }]));
    assert.throws(() => settle(paused,[...selected,...selected]));
    const paid = settle(paused,selected);
    assert.throws(() => settle(paid,selected));
    const once = pending(b,10);
    const firstPaid = settle(b,once,10);
    assert.throws(() => settle(firstPaid,once,20), /变化/);
    const resumed = maintain(paid,'one','resume');
    const split = maintain(resumed,'one','split',{ id:'split', parts:['甲板'] });
    assert.equal(pending(split,33).length,0);
    assert.equal(pending(split,100).length,1);
    assert.equal(pending(split,100)[0].amount,'-6');
    assert.equal(settle(split,pending(split,100),100).clock,100);
    assert.equal(pending(paused)[0].cycles,2);
});

test('搜索和磁贴分别投影能力与生效记录，隐藏、已删和失效不外露',async()=>{
    const { searchEntries,tiles } = await import('../apps/effects/model.js');
    const visible = skill({group:'g'});
    const value = active();
    const prefs={ ...defaults(),groups:[{id:'g',name:'夜行'}],skills:[visible,
        skill({id:'other',name:'隐藏项',hidden:true}),skill({id:'old',name:'已删项',deleted:true})] };
    const search=searchEntries(value,prefs), cards=tiles(value,prefs);
    assert.deepEqual(search.map(r=>r.id),['skill:skill','record']);
    assert.match(search[0].text,/夜行[\s\S]*原始/);
    assert.doesNotMatch(JSON.stringify(cards),/原始|只能看清近处|隐藏项|已删项/);
    assert.match(cards.find(r=>r.id==='effects:active').text,/1 条/);
    assert.equal(searchEntries(maintain(value,'record','pause'),prefs).length,1);
    assert.equal(references(value).length,1);
    visible.hidden=true;
    assert.deepEqual(searchEntries(value,prefs),[]);
    assert.doesNotMatch(JSON.stringify(tiles(value,prefs)),/灯火|甲板/);
    assert.equal(value.effects[0].skill.hidden,false);
    visible.hidden=false;
    visible.deleted=true;
    assert.deepEqual(searchEntries(value,prefs),[]);
});

test('固定检定回执按完整 ID 记账，结束或移除不能复用，旧版存档仍可读', async()=>{
    const dice = await import('../apps/dice/model.js');
    const rolls = dice.empty();
    for (const id of ['sharedprefix-a','sharedprefix-b']) rolls.rolls.push(dice.makeRoll(rolls,{mode:'dnd'},id,()=>14,1));
    const [first,second]=dice.blocks(rolls);
    assert.equal(first.text,second.text);
    const act=(state,block,id)=>launch(state,skill(),use(skill(),{ command:block.text }),id,null,[block]);
    const old=empty();
    const a=act(old,first,'rec');
    assert.equal(validate(old),true);
    assert.equal(validate(a),true);
    assert.throws(()=>act(a,first,'dupe'),/重复/);
    assert.throws(()=>act(maintain(a,'rec','remove'),first,'removed'),/重复/);
    assert.equal(act(a,second,'another').effects.length,2);
    assert.throws(()=>validate({...a,checks:[...a.checks,...a.checks]}),/重复/);
    assert.throws(()=>validate({...a,checks:[{rollId:'',effectId:'rec'}]}));
    assert.deepEqual(mapText(a,x=>x).checks,a.checks);
    assert.equal(act(old,first,'sibling').effects.length,1);
});

test('世界书原文留空规则时完整引用发动快照，默认范围按实际模式解析，切换与叠层一致', () => {
    const raw = '开头\n' + '星'.repeat(99990) + '\n末尾';
    const source = { ...definition('lamp', { title:'灯', text:raw, id:'book-a', source:'来源不发送' }),
        policy:'stack', cap:'3' };
    const fields = { ...activation(source), target:'访客', user:'守门人' };
    const once = launch(empty(), source, fields, 'one');
    const twice = launch(once, source, { ...fields, scope:' \n ', rule:'\t' }, 'two');
    assert.equal(twice.effects.length, 1);
    assert.equal(twice.effects[0].layers, 2);
    const old=structuredClone(once);
    old.effects[0].notify=false;
    assert.equal(launch(old,source,fields,'old-trigger').effects[0].layers,2);
    assert.equal(twice.effects[0].scope,'仅指定目标');
    assert.equal(source.scope, '');
    assert.equal(fields.rule, '');
    assert.equal(source.rule, '');
    source.original = '别的聊天改过原文';
    assert.throws(() => launch(twice,source,fields,'third'), /快照/);
    const body = reminders(twice, {limit:'2000'})[0].text;
    assert.ok(body.includes(raw));
    assert.doesNotMatch(body, /别的聊天|来源不发送|book-a/);
    assert.match(body, /叠加至 2 层/);
    assert.equal(launch(empty(),source,{...fields,mode:'direct',target:'',scope:'   '},'direct').effects[0].scope,'未指定');
    const custom = maintain(twice,'one','adjust',{ rule:'只看一行', scope:'靠窗\n靠门' });
    assert.match(reminders(custom)[0].text,/正文规则 只看一行/);
    assert.ok(reminders(custom)[0].text.includes('曾用的能力原文（仅历史） ' + raw));
    const restored = maintain(custom,'one','adjust',{ rule:'', scope:'' });
    assert.equal(restored.effects[0].scope,'仅指定目标');
    assert.ok(reminders(restored)[0].text.includes(raw));
    assert.throws(()=>maintain(twice,'one','adjust',{rule:'星'.repeat(8001)}),/8001.*8000/);
    assert.throws(()=>launch(empty(),source,{...fields,scope:'墙'.repeat(4001)},'bad'),
        e=>e.effectField==='scope' && /4001.*4000.*超出 1/.test(e.message));
    assert.throws(()=>launch(empty(),source,{...fields,scope:'天\n 天 '},'bad'),/重复/);
});

test('能力变更超过一百条仍保留开始和结尾，正文区分历史，彻底撤销不影响另一候选', () => {
    const first = active({command:'出发前'});
    let next = first;
    for (let i=0;i<112;i++) next = maintain(next,'record','adjust',{command:'指令第'+i+'次'});
    next = maintain(next,'record','transfer',{target:'新旅客'});
    next = maintain(maintain(next,'record','pause'),'record','resume');
    next = maintain(next,'record','end');
    assert.equal(next.effects[0].history.length,117);
    const text=reminders(next)[0].text;
    assert.match(text,/出发前 → 指令第0次[\s\S]*指令第111次[\s\S]*乙 → 新旅客[\s\S]*暂停\n恢复\n解除\n现状 已解除 · 仅历史/);
    assert.deepEqual(references(next),[]);
    assert.deepEqual(targets(next),[]);
    assert.deepEqual(reminders(maintain(next,'record','remove')),[]);
    assert.doesNotMatch(reminders(first)[0].text,/新旅客|指令第|已解除 · 仅历史/);
});

test('同一能力多次独立发动只展开一次原文，撤销前条后仍可独立解释剩余效果', () => {
    const s = skill({rule:'',scope:''});
    const a = launch(empty(),s,use(s),'a');
    const b = launch(a,s,use(s,{target:'陌生人'}),'b');
    const text = reminders(b)[0].text;
    assert.equal(text.split(s.original).length,2);
    assert.match(text,/第 2 条 · 生效中 · 灯火 · 陌生人/);
    assert.match(text,/规则同第 1 条/);
    const left = reminders(maintain(b,'a','remove'))[0].text;
    assert.ok(left.includes(s.original));
    assert.doesNotMatch(left,/规则同第|灯火 · 乙/);
});

test('合法的长字段批量变更不因日志长度被拒绝，空白联动范围仍被拒绝', () => {
    const data = char => ({ user:char.repeat(512), scope:char.repeat(4000), command:char.repeat(4000),
        condition:char.repeat(4000), rule:char.repeat(8000) });
    const a = active({...data('甲'),locked:false});
    const b = maintain(a,'record','adjust',data('丙'));
    assert.ok(b.effects[0].history.at(-1).length > 40000);
    assert.ok(reminders(b)[0].text.includes(data('丙').rule));
    const field = targets(a)[0];
    assert.throws(()=>applyTarget(a,{ id:field.id,before:field.value,after:' '}),/新值/);
});
