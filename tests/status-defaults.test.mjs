import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/status/index.js';
import { bindServices } from '../host/tavern.js';
import { pages } from '../ui/pages.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const check = (name, fn) => test(name, { skip: !dom }, fn);
const settle = () => new Promise(resolve => setImmediate(resolve));
const sample = () => ({ groups: [{ title:'行程', id:'g', fields:[
    { name:'余款', id:'a', type:'number', value:'55' },
    { name:'备注', id:'b', type:'text', value:'锁定内容' },
]}] });
const contents = title => ({ entries: {
    1: { uid:1, comment:'地点', content:title + '上的灯塔' },
    2: { uid:2, comment:'藏品', content:'停用资料', disable:true },
    3: { uid:3, comment:'码头', content:'可以登船' },
} });
const proposal = JSON.stringify({ groups: [{ title:'日常', fields:[{ name:'天气', type:'text', value:'晴' }] }] });

async function setup(t, options = {}) {
    const { window } = new dom.JSDOM('<main></main>');
    const root = window.document.querySelector('main'), abort = new AbortController();
    const notices = [], changes = [], reads = [], sends = [], records = [];
    const ctx = {
        aminPreview:true, characterId:0, chatMetadata:{ integrity:'CHAT' },
        chat:[{ name:'隐私发言人', mes:'不自动附加聊天' }], name1:'用户甲', user_avatar:'private.png',
        powerUserSettings:{ persona_description:'纸笔与香料' },
        characters:[{ name:'角色甲', avatar:'unrelated-file.png', data:{
            description:'人物简介', first_mes:'开场内容', extensions:{world:'主书'},
        }}],
        readPreviewWorld(title) { reads.push(title); return options.read ? options.read(title, ctx, reads.length) : contents(title); },
    };
    options.init?.(ctx);
    const scope = { context: () => ctx, signal:abort.signal, assertActive(){abort.signal.throwIfAborted();} };
    const { host } = await bindServices({id:'amin.status',permissions:['sources','recent']},scope,scope);
    let n = 0;
    const stop = mountEditor(root, {
        pages, signal:abort.signal, newId: () => 'local-' + ++n, value:options.value ?? {groups:[]},
        preferences:{ read:() => ({ version:0, value:options.pref ?? {} }),
            write:async value => { records.push(value); if (options.reject) throw Error('模拟写入失败'); return {version:records.length}; } },
        host: { ...host, async generate(text, guard) {
            await guard.verify();
            options.preSend?.(ctx);
            guard.assertActive();
            sends.push(text);
            return options.reply ?? proposal;
        }},
        change: state => changes.push(structuredClone(state)),
        notice: message => notices.push(message),
        confirm: async () => { options.onConfirm?.(ctx); return true; },
    });
    t.after(() => { stop(); abort.abort(); window.close(); });
    const get = key => root.querySelector('[data-testid="status-' + key + '"]');
    const click = async key => { assert.ok(get(key), key); get(key).click(); await settle(); };
    const prompt = async () => { await click('prompt'); return get('prompt-text')?.value; };
    return { get, click, prompt, ctx, reads, sends, changes, notices, records, stop, abort };
}

check('状态只读首页不读书或写偏好，生成在目录勾选角色与人设，只读启用条目', async t => {
    const h = await setup(t, { init(ctx) {
        ctx.powerUserSettings.persona_description_lorebook = '人设书';
        ctx.chatMetadata.world_info = '聊天书';
        ctx.worldInfoSettings = { selected_world_info:['全局书'], world_info:{
            charLore:[{ name:'unrelated-file', extraBooks:['主书','附书'] }],
        }};
    } });
    assert.equal(h.get('tab-view').getAttribute('aria-selected'), 'true');
    assert.equal(h.get('home').querySelectorAll('button').length, 2);
    assert.equal(h.get('home').querySelector('input,select,textarea,details'), null);
    assert.equal(h.get('assistant'),null);
    assert.equal(h.get('templates'),null);
    assert.ok(!h.get('default-persona-0'));
    await h.click('open-assistant');
    for (const key of ['character-0','persona-0','book-0','book-1']) assert.ok(h.get('default-' + key).checked);
    for (const key of ['book-2','book-3']) assert.ok(!h.get('default-' + key).checked);
    assert.equal(h.get('default-book-4'), null);
    assert.deepEqual(h.reads, []);
    const text = await h.prompt();
    assert.match(text,/人物简介[\s\S]*开场内容[\s\S]*纸笔与香料/u);
    assert.match(text,/主书上的灯塔/u);
    assert.match(text,/附书上的灯塔/u);
    assert.doesNotMatch(text,/聊天书|人设书|全局书|停用资料|不自动附加聊天|\.png|CHAT/u);
    assert.deepEqual(h.reads,['主书','附书']);
    await h.click('default-character-0');
    await h.click('default-persona-0');
    await h.click('tab-edit');
    await h.click('tab-generate');
    assert.doesNotMatch(await h.prompt(), /人物简介|角色甲|用户甲|纸笔与香料/u);
    assert.equal(h.sends.length + h.changes.length + h.records.length, 0);
});

check('已存字段只预选未锁定项，切页、取消整组、重读目录都不覆盖手动选择', async t => {
    const h = await setup(t, { value:sample(), pref:{locked:['b']} });
    assert.equal(h.get('home').querySelector('input,textarea,select'),null);
    assert.equal(h.get('value-0-0').textContent,'55');
    await h.click('tab-generate');
    assert.equal(h.get('mode').value,'update');
    assert.ok(h.get('source-0').checked);
    assert.ok(h.get('source-1').disabled && !h.get('source-1').checked);
    assert.equal(h.get('include-settings').checked,false);
    assert.equal(h.get('default-character-0'),null);
    const text = await h.prompt();
    assert.match(text,/余款/u);
    assert.match(text,/不自动附加聊天/u);
    assert.doesNotMatch(text,/锁定内容|纸笔与香料|人物简介|主书|用户甲|角色甲/u);
    assert.deepEqual(h.reads,[]);
    await h.click('none');
    await h.click('include-settings');
    assert.ok(h.get('default-persona-0').checked);
    await h.click('default-persona-0');
    await h.click('tab-settings');
    await h.click('tab-generate');
    await h.click('materials-reload');
    assert.ok(!h.get('default-persona-0').checked);
    assert.equal(await h.prompt(), undefined);
    assert.match(h.get('request-notice').textContent,/勾选/u);
    await h.click('all');
    assert.doesNotMatch(await h.prompt(),/锁定内容|纸笔与香料/u);
});

check('发送前复读主书期间或最后一次异步核对之后切换人设，同名也不得发送', async t => {
    for (const phase of ['book','last']) {
        const h = await setup(t, {
            read(title, ctx, n) {
                if (n === 2 && phase === 'book') ctx.user_avatar = 'other.png';
                return contents(title);
            },
            preSend(ctx) { if (phase === 'last') ctx.powerUserSettings.persona_description = '另一份新资料'; },
        });
        await h.click('tab-generate');
        await h.click('generate');
        assert.equal(h.sends.length, 0);
        assert.equal(h.changes.length, 0);
        assert.match(h.get('request-notice').textContent, /重读/u);
        assert.ok(!h.get('generate').disabled);
        await h.click('materials-reload');
        await h.click('generate');
        assert.equal(h.sends.length, 1);
        if (phase === 'last') assert.doesNotMatch(h.sends[0], /纸笔与香料/u);
    }
});

check('世界书整本、部分、未选分开核对，未选变化不误拦，选中条目更新时拦下', async t => {
    let edit = 0;
    const h = await setup(t, { read(title) {
        const book = contents(title);
        if (edit) book.entries[edit].content = '一条新资料';
        return book;
    }});
    await h.click('tab-generate');
    await h.click('default-book-0-open');
    await h.click('default-book-0-entry-1');
    edit = 3;
    assert.doesNotMatch(await h.prompt(), /可以登船|一条新资料/u);
    edit = 1;
    await h.click('generate');
    assert.match(h.get('request-notice').textContent, /条目已变化/u);
    assert.equal(h.sends.length,0);
    await h.click('materials-reload');
    const text = await h.prompt();
    assert.match(text,/一条新资料/u);
    assert.doesNotMatch(text,/可以登船/u);
});

check('生成结果已返回，最后采纳确认时角色或世界书发生变化，拒绝落入草稿', async t => {
    for (const kind of ['card','book']) {
        let title = '旧资料';
        const h = await setup(t, { read:() => contents(title), onConfirm(ctx) {
            if (kind === 'card') ctx.characters[0].data.description = '新设定';
            else title = '新世界书';
        } });
        await h.click('tab-generate');
        await h.click('generate');
        assert.equal(h.sends.length, 1);
        await h.click('apply');
        assert.equal(h.changes.length, 0);
        assert.match(h.notices.at(-1),/重读/u);
    }
});

check('书籍读取中取消、改选或关闭窗口，迟到结果不发送、不回写', async t => {
    for (const action of ['cancel','default-book-0','leave']) {
        const deferred = Promise.withResolvers();
        const h = await setup(t, { read: () => deferred.promise });
        await h.click('open-assistant');
        await h.click('generate');
        assert.equal(h.reads.length,1);
        if (action === 'leave') h.abort.abort();
        else await h.click(action);
        deferred.resolve(contents('旧书'));
        await settle();
        assert.equal(h.sends.length + h.changes.length,0);
        assert.equal(h.get('new-preview'),null);
    }
});

check('目录过长、书籍失败均可局部绕过，长卡按本次连接上下文整份提交', async t => {
    const h = await setup(t, {init(ctx){ctx.characters[0].data.description = '长'.repeat(2000001);}, read() { throw Error('模拟失败'); }});
    await h.click('tab-generate');
    assert.match(h.get('materials').textContent,/超出读取上限/u);
    assert.ok(!h.get('default-character-0') && h.get('default-persona-0').checked);
    await h.click('generate');
    assert.equal(h.sends.length,0);
    assert.match(h.get('request-notice').textContent, /取消勾选/u);
    await h.click('default-book-0');
    await h.click('generate');
    assert.equal(h.sends.length,1);
    const description = '甲'.repeat(120000) + '留到最后的原文';
    const long = await setup(t, {init(ctx){ctx.characters[0].data.description = description;}});
    await long.click('tab-generate');
    const full = await long.prompt();
    await long.click('generate');
    assert.equal(long.sends.length,1);
    assert.ok(long.sends[0].includes(description));
    assert.equal(long.sends[0], full);
    assert.match(long.get('budget').textContent,/单独计算上下文/u);
});

check('取消、接口拒绝和再次成功各自显示本次结果，不覆盖工作区提示或残留上次报错', async t => {
    const errors = [Object.assign(Error('已取消生成。'), { code:'DECLINED' }),
        Object.assign(Error('接口拒绝了 reasoning 参数。'), { code:'RESPONSES_REASONING' })];
    const h = await setup(t, { preSend() { if (errors.length) throw errors.shift(); } });
    await h.click('open-assistant');
    await h.click('generate');
    const cancelled = h.get('request-notice');
    assert.equal(cancelled.getAttribute('role'), 'status');
    assert.ok(!cancelled.classList.contains('error'));
    assert.match(cancelled.textContent,/未发送/u);
    assert.ok(h.get('default-character-0').checked && h.get('default-persona-0').checked);
    await h.click('generate');
    assert.equal(h.get('request-notice').getAttribute('role'), 'alert');
    assert.match(h.get('result').textContent,/reasoning/u);
    assert.doesNotMatch(h.get('result').textContent,/取消/u);
    assert.equal(h.sends.length, 0);
    await h.click('tab-view');
    assert.equal(h.get('generation').dataset.aminOffpage, 'status-tab-generate');
    assert.doesNotMatch(h.get('home').textContent,/取消|reasoning/u);
    await h.click('tab-generate');
    await h.click('generate');
    assert.match(h.get('new-preview').textContent,/天气/u);
    assert.equal(h.get('request-notice'), null);
    assert.doesNotMatch(h.get('result').textContent,/取消|reasoning/u);
    assert.deepEqual(h.notices, []);
    assert.equal(h.sends.length, 1);
    assert.equal(h.changes.length, 0);
});

check('状态排版写入失败后下拉框与显示一并回滚', async t => {
    const h = await setup(t, {value:sample(), reject:true});
    await h.click('tab-settings');
    h.get('layout').value = 'profile';
    h.get('layout').onchange();
    await settle();
    assert.equal(h.get('layout').value, 'cards');
    await h.click('tab-view');
    assert.ok(!h.get('group-0').classList.contains('status-profile'));
    assert.match(h.notices.at(-1),/未保存/u);
});

check('更新仅默认附上最新发言，选择列表与快捷开关同步，不重复发送', async t => {
    const h = await setup(t, { value:sample() });
    await h.click('tab-generate');
    assert.equal(h.get('include-latest').checked,true);
    assert.equal((await h.prompt()).split('不自动附加聊天').length,2);
    h.get('recent').open = true;
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(h.get('recent-0').checked,true);
    assert.equal((await h.prompt()).split('不自动附加聊天').length,2);
    await h.click('recent-0');
    assert.equal(h.get('include-latest').checked,false);
    h.get('instructions').value='仅按指定说明';
    assert.doesNotMatch(await h.prompt(),/不自动附加聊天/u);
});

check('无名称的角色不会用头像文件名代替供模型使用的角色名', async t => {
    const h = await setup(t, { init(ctx) { delete ctx.characters[0].name; } });
    await h.click('tab-generate');
    const text = await h.prompt();
    assert.match(text,/人物简介/u);
    assert.doesNotMatch(text,/unrelated-file|\.png/u);
});

const cast = ['林岚','阿澈','季秋'];
const freshCard = ctx => {
    ctx.characters[0].name = '夜班候车室';
    ctx.characters[0].data.description = '林岚是检票员，阿澈来接她。';
    ctx.name1 = '季秋';
};
const group = title => ({ title, fields: [{ name:'近况', type:'text', value:title+'留在站台' }] });
const grouped = names => JSON.stringify({groups:names.map(group)});
const storedCast = () => ({ groups:cast.map((title,i) => ({
    title, id:'g'+i, fields:[{ ...group(title).fields[0], id:'f'+i }],
})) });
const payload = prompt => JSON.parse(prompt.split('\n').at(-1));
async function fill(h, key, value) {
    const node = h.get(key);
    node.value = value;
    node.dispatchEvent(new node.ownerDocument.defaultView.Event(node.tagName === 'SELECT' ? 'change' : 'input'));
    await settle();
}

check('多人卡首次默认自动识别，保留同级用户，采用前可排除分组，不把卡名存成人物', async t => {
    const h = await setup(t,{ init:freshCard, reply:grouped(cast) });
    await h.click('open-assistant');
    assert.equal(h.get('audience').value,'main');
    assert.equal(h.get('theme').value,'adaptive');
    const preview = await h.prompt();
    const p = payload(preview);
    assert.equal(p.角色,'夜班候车室');
    assert.equal(p.用户,'季秋');
    assert.deepEqual(p.名单,[]);
    assert.equal(p.跟踪对象,'主要人物');
    assert.match(preview,/一张角色卡可包含多人.*地位相同/u);
    assert.equal(h.sends.length + h.changes.length + h.records.length,0);
    await h.click('generate');
    assert.equal(h.sends[0],preview);
    assert.equal(h.changes.length,0);
    for (const i of [0,1,2]) await h.click('pick-group-'+i);
    assert.ok(h.get('apply').disabled);
    for (const i of [0,2]) await h.click('pick-group-'+i);
    assert.doesNotMatch(h.get('new-preview').textContent,/阿澈/u);
    await h.click('apply');
    assert.deepEqual(h.changes.at(-1).groups.map(g => g.title),['林岚','季秋']);
});

check('对象和内容可自由组合，名单临时生效，用户快捷键不重复添加，返回乱序照名单整理', async t => {
    const h = await setup(t,{ init:freshCard, reply:grouped([...cast].reverse()) });
    await h.click('tab-generate');
    await fill(h, 'theme', 'daily');
    await fill(h, 'audience', 'all');
    assert.equal(payload(await h.prompt()).跟踪对象,'资料全员');
    await fill(h, 'audience', 'named');
    for (const bad of ['','林岚、林岚','Ａ, a','同名， 同\u200b名']) {
        await fill(h, 'roster', bad);
        await h.click('generate');
        assert.match(h.get('request-notice').textContent,/重名|填写/u);
        assert.equal(h.sends.length,0);
    }
    await fill(h, 'roster', '林岚， 阿澈\n');
    await h.click('include-user');
    await h.click('include-user');
    const info = payload(await h.prompt());
    assert.deepEqual(info.名单, cast);
    assert.equal(info.内容预设,'日常生活');
    assert.equal(h.records.at(-1).generationTheme, 'daily');
    assert.doesNotMatch(JSON.stringify(h.records),/林岚|阿澈|季秋|夜班候车室/u);
    await h.click('generate');
    await h.click('apply');
    assert.deepEqual(h.changes.at(-1).groups.map(g => g.title),cast);
    const next = await setup(t, {pref:h.records.at(-1)});
    await next.click('tab-generate');
    assert.equal(next.get('theme').value, 'daily');
    assert.equal(next.get('audience').value,'main');
    assert.equal(next.get('roster').value,'');
    const failure = await setup(t, {reject:true});
    await failure.click('tab-generate');
    await fill(failure, 'theme', 'adventure');
    assert.equal(failure.get('theme').value,'adaptive');
});

check('指定名单严格匹配，缺人、额外公共组、同组重名字段或空组不能挤进草稿', async t => {
    const both = cast.slice(0,2);
    const repeated = group('林岚');
    repeated.fields.push({...repeated.fields[0],name:' 近况 '});
    for (const groups of [[group('林岚')],[...both.map(group),group('公共')],[...both.map(group),group('阿澈')],
        [repeated,group('阿澈')],[group('林岚'),{ title:'阿澈',fields:[] }]]) {
        const h = await setup(t, { reply:JSON.stringify({groups}) });
        await h.click('tab-generate');
        await fill(h,'audience','named');
        await fill(h,'roster',both.join('、'));
        await h.click('generate');
        assert.match(h.get('request-notice').textContent,/指定名单|重复|没有状态项/u);
        assert.equal(h.get('apply'),null);
        assert.equal(h.changes.length,0);
    }
});

check('更新默认不读取人设或绑定书，只有指定分组的现值和规则，勾选额外设定后也不带别人的专属规则', async t => {
    const pref = { locked:['f0'], rules:cast.concat('夜班候车室').map(role => ({
        title:'记录', role, mode:'update', enabled:true, body:'限{{char}}本人的规则',
    })) };
    const h = await setup(t,{ init:freshCard, value:storedCast(), pref, reply:JSON.stringify({
        edits:[{index:1,type:'text',value:'车已到站',reason:'到站'}],
    }) });
    await h.click('tab-generate');
    await fill(h,'audience','named');
    await h.click('target-0');
    await h.click('all');
    assert.equal(await h.prompt(),undefined);
    await h.click('target-1');
    const first = payload(await h.prompt());
    assert.deepEqual(first.名单,['阿澈']);
    assert.deepEqual(first.已选字段.map(r => [r.group,r.name,r.value]),[['阿澈','近况','阿澈留在站台']]);
    assert.equal(first.规则[0].要求,'限阿澈本人的规则');
    assert.equal(first.角色 + first.用户,'');
    assert.equal(first.参考资料.length,1);
    assert.deepEqual(h.reads,[]);
    await h.click('include-settings');
    assert.deepEqual(payload(await h.prompt()).规则,first.规则);
    await h.click('include-settings');
    await h.click('generate');
    assert.deepEqual(payload(h.sends[0]),first);
    await h.click('suggestion-0');
    await h.click('apply');
    assert.deepEqual(h.changes.at(-1).groups.map(g=>g.fields[0].value),
        ['林岚留在站台','车已到站','季秋留在站台']);
});

check('从补缺切回更新后不继承设定，变更名单、重名和确认期间改选均不串写', async t => {
    const h = await setup(t,{ init:freshCard, value:storedCast() });
    await h.click('tab-generate');
    await fill(h,'mode','fill');
    assert.match(await h.prompt(),/人物简介|检票员/u);
    await fill(h,'mode','update');
    assert.doesNotMatch(await h.prompt(),/检票员|夜班候车室|纸笔与香料/u);
    const duplicate = storedCast();
    duplicate.groups[1].title = ' 林岚 ';
    const d = await setup(t,{value:duplicate});
    await d.click('tab-generate');
    await d.click('generate');
    assert.match(d.get('request-notice').textContent,/重名/u);
    assert.equal(d.sends.length,0);
    await fill(d,'audience','named');
    await d.click('target-1');
    assert.equal(payload(await d.prompt()).已选字段.length,1);

    let alter;
    const e = await setup(t,{reply:grouped(cast),onConfirm:() => alter()});
    await e.click('tab-generate');
    await e.click('generate');
    alter = () => e.get('pick-group-1').click();
    await e.click('apply');
    assert.equal(e.changes.length,0);
    await fill(e,'audience','named');
    assert.equal(e.get('apply'),null);
    await fill(e,'roster',cast.join('、'));
    await e.click('generate');
    await fill(e,'roster','阿澈');
    assert.equal(e.get('apply'),null);
    assert.equal(e.changes.length,0);
});

test('状态建议按分组身份和字段身份回写，同名字段换组或改名后失效', async () => {
    const { selectedFields, applySuggestions } = await import('../apps/status/suggestions.js');
    const value = storedCast(), [before] = selectedFields(value,new Set(['f0']),[]);
    const edit = {before, type:'text',value:'到站'};
    for (const change of [g => { g.id='another'; }, g => { g.title='另一人'; },
        g => { g.fields[0].name='心情'; },g => { g.fields[0].id='new'; }]) {
        const changed = structuredClone(value);
        change(changed.groups[0]);
        assert.throws(()=>applySuggestions(changed,[edit],[]),/已改变/);
    }
    assert.throws(()=>applySuggestions(value,[edit],['f0']),/已改变/);
    assert.equal(applySuggestions(value,[edit],[]).groups[0].fields[0].value,'到站');
});
