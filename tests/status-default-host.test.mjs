import test from 'node:test';
import assert from 'node:assert/strict';
import { bindServices } from '../host/tavern.js';
import { statusContext } from '../host/sources.js';

const file = name => JSON.stringify(['world', name]);
const card = avatar => JSON.stringify(['embedded', avatar]);
const forbid = () => assert.fail('本次不应读取此来源');

async function services(ctx, id = 'amin.status', permissions = ['sources']) {
    const control = new AbortController();
    const scope = { context:() => ctx, signal:control.signal, assertActive(){} };
    const {host} = await bindServices({id, permissions},scope,scope);
    return {host, control};
}

test('status defaults are opt-in per app and do not broaden the ordinary card projection', async () => {
    const ctx = { aminPreview:true, characterId:0, characters:[{avatar:'one.png', data:{
        name:'甲', description:'车站', first_mes:'{{char}} 问候 {{user}}', mes_example:'<START>\n你好',
        get system_prompt(){return forbid();}, get alternate_greetings(){return forbid();},
        get post_history_instructions(){return forbid();}, get creator_notes(){return forbid();},
    }}], get chat(){return forbid();}, get extensionSettings(){return forbid();} };
    assert.equal((await services(ctx,'amin.writing')).host.statusContext,undefined);
    assert.equal((await services(ctx,'amin.status',[])).host.statusContext,undefined);
    const {host} = await services(ctx);
    const normal = await host.listSources('character');
    assert.equal(normal[0].text,'描述\n车站');
    const result = await host.statusContext();
    assert.equal(result.group,false);
    assert.deepEqual(result.personas,[]);
    assert.equal(result.characters[0].id,normal[0].id);
    assert.equal(result.characters[0].text,'描述\n车站\n\n开场白\n{{char}} 问候 {{user}}\n\n对话示例\n<START>\n你好');
    assert.deepEqual(await host.listSources('character'),normal);
});

test('group directory labels every binding without reading any entry, global book or unbound card', async () => {
    const calls = [];
    const ctx = {
        aminPreview:true, groupId:0,
        groups:[{id:0,members:['a.png','b.png','c.png']}],
        name1:'同名', userAvatar:'private-avatar', chatMetadata:{integrity:'private-chat',world_info:'共用'},
        powerUserSettings:{persona_description:'当前描述', persona_description_lorebook:'共用', get persona_descriptions(){return forbid();}},
        getWorldInfoSettings:()=>({world_info:{charLore:[{name:'a',extraBooks:['附录','共用']}],globalSelect:['全局书']}}),
        characters:[
            {name:'甲',avatar:'a.png',data:{extensions:{world:'共用'}, first_mes:'开场', get character_book(){return forbid();}}},
            ...['b.png','c.png'].map(avatar=>({name:'甲',avatar,mes_example:'一问一答',data:{
                character_book:{name:'内嵌',get entries(){calls.push(avatar);return [{uid:0,content:avatar}];}},
            }})),
            {avatar:'other.png',get data(){return forbid();}},
        ],
        get worldNames(){return forbid();},
        readPreviewWorld(name){calls.push(name);return {entries:[{uid:0,content:name}]};},
    };
    const {host} = await services(ctx);
    const defaults = await host.statusContext();
    assert.equal(defaults.group,true);
    assert.deepEqual(defaults.characters.map(row=>row.text),['开场白\n开场','对话示例\n一问一答','对话示例\n一问一答']);
    assert.equal(defaults.personas[0].text,'当前描述');
    assert.doesNotMatch(JSON.stringify(defaults),/private-avatar|private-chat|全局书/);
    assert.deepEqual(defaults.books.map(({key,kind,labels})=>[key,kind,labels]),[
        [file('共用'),'world',['本聊天','主书','附加','当前人设']],
        [file('附录'),'world',['附加']],
        [card('b.png'),'world',['卡内']],
        [card('c.png'),'world',['卡内']],
    ]);
    assert.notEqual(defaults.books[2].name,defaults.books[3].name);
    assert.deepEqual(await host.statusContext(),defaults);
    assert.deepEqual(calls,[]);
    for(const {key,kind} of defaults.books) await host.listSources(kind,undefined,key);
    assert.deepEqual(calls,['共用','附录','b.png','c.png']);
});

test('identical content cannot hide changes to persona, group membership or same-book owner', async () => {
    const ctx = {
        aminPreview:true, groupId:1, groups:[{id:1,members:['a.png','b.png']}],
        characters:['a.png','b.png'].map(avatar=>({avatar,name:'同名',data:{description:'相同',extensions:{}}})),
        name1:'同名',user_avatar:'a-user',powerUserSettings:{persona_description:'相同', persona_description_lorebook:'个人'},
        readPreviewWorld:name=>({entries:[{uid:0,content:name}]}),
    };
    ctx.characters[0].data.extensions.world='资料';
    const {host} = await services(ctx);
    const a = await host.statusContext();
    assert.equal(a.books[1].kind,'world-persona');
    assert.equal((await host.listSources(a.books[1].kind,undefined,a.books[1].key))[0].text,'个人');
    ctx.user_avatar='b-user';
    const b = await host.statusContext();
    assert.notEqual(a.personas[0].binding,b.personas[0].binding);
    assert.notEqual(a.books[1].binding,b.books[1].binding);
    assert.deepEqual(a.characters,b.characters);
    assert.deepEqual(a.books[0],b.books[0]);
    delete ctx.characters[0].data.extensions.world;
    ctx.characters[1].data.extensions.world='资料';
    const c = await host.statusContext();
    assert.notEqual(b.books[0].binding,c.books[0].binding);
    ctx.characters[0].data.description='未选角色内容改变';
    const d = await host.statusContext();
    assert.deepEqual(c.books,d.books);
    assert.deepEqual(c.characters[1],d.characters[1]);
    ctx.groups[0].members.shift();
    const e = await host.statusContext();
    assert.notEqual(d.characters[1].binding,e.characters[0].binding);
    assert.notEqual(d.books[0].binding,e.books[0].binding);
    ctx.groups[0].members.unshift('a.png');
    assert.notEqual((await host.statusContext()).books[0].binding,d.books[0].binding);
});

test('unsafe and empty fields never create filler material; combined limits and cancellation fail closed', async () => {
    const data = {name:'甲', description:'<script>no</script>', first_mes:'/echo nope', mes_example:'{{run::bad}}'};
    const ctx = {aminPreview:true,characterId:0,characters:[{avatar:'a.png',data}],
        powerUserSettings:{persona_description:'   '}};
    const {host,control} = await services(ctx);
    assert.deepEqual(await host.statusContext(),{characters:[],personas:[],group:false,books:[]});
    data.mes_example='纯文本';
    assert.equal((await host.statusContext()).characters[0].text,'对话示例\n纯文本');
    data.first_mes='甲'.repeat(1_000_000);
    data.mes_example='乙'.repeat(1_000_000);
    const over = await host.statusContext();
    assert.deepEqual(over.characters,[]);
    assert.match(over.notices[0],/角色资料.*超出/);
    assert.doesNotMatch(over.notices[0],/甲|乙/);
    control.abort();
    await assert.rejects(host.statusContext(),{code:'EXPIRED'});
    await assert.rejects(statusContext({context:forbid,assertActive(){throw Error('候选已变更');}}),/候选已变更/);
});

test('long character and persona sources preserve the tail and detect edits there', async () => {
    const content = '原'.repeat(119999) + '尾';
    const data = {description:content};
    const ctx = {aminPreview:true,characterId:0,characters:[{avatar:'a.png',data}],
        name1:'当前人设',userAvatar:'person.png',powerUserSettings:{persona_description:content}};
    const {host} = await services(ctx);
    const result = await host.statusContext();
    assert.equal(result.characters[0].text,'描述\n'+content);
    assert.equal(result.personas[0].text,content);
    data.description = content.slice(0,-1)+'改';
    assert.throws(()=>result.assertCurrent({characters:[result.characters[0].id]}),/重读/);
});

test('oversize cards or persona do not suppress other choices; existing source APIs stay strict', async () => {
    const ctx = {
        aminPreview:true, groupId:1, groups:[{id:1,members:['large.png','small.png']}],
        characters:[
            {avatar:'large.png',name:'超长姓名',data:{description:'甲'.repeat(1_980_000),personality:'乙'.repeat(40000),extensions:{world:'书'}}},
            {avatar:'small.png',description:'可用'},
        ],
        name1:'隐藏用户名',userAvatar:'person.png',powerUserSettings:{persona_description:'当前人设'},
        readPreviewWorld:forbid,
    };
    const {host} = await services(ctx);
    const first = await host.statusContext();
    assert.deepEqual(first.characters.map(row=>row.text),['描述\n可用']);
    assert.equal(first.personas[0].text,'当前人设');
    assert.equal(first.books[0].key,file('书'));
    assert.doesNotMatch(first.notices.join(''),/超长姓名|large|甲|乙/);
    await assert.rejects(host.listSources('character'),{code:'SOURCE_LIMIT'});
    ctx.powerUserSettings.persona_description='丙'.repeat(2_000_001);
    const next = await host.statusContext();
    assert.deepEqual(next.personas,[]);
    assert.equal(next.notices.length,2);
    assert.doesNotMatch(next.notices.join(''),/隐藏用户名|person|丙/);
    assert.deepEqual(next.books,first.books);
    first.assertCurrent({characters:[first.characters[0].id],books:[file('书')]});
    assert.throws(()=>first.assertCurrent({personas:[first.personas[0].id]}),/重读/);
    await assert.rejects(host.listSources('persona'),{code:'SOURCE_LIMIT'});
});

test('the synchronous final check compares only selected text, not unselected bodies or world entries', async () => {
    const data={description:'原文',character_book:{name:'内嵌',get entries(){return forbid();}}};
    const ctx = {
        aminPreview:true, characterId:0, characters:[{name:'角色',avatar:'card.png',data}],
        name1:'当前人设',userAvatar:'person.png',powerUserSettings:{persona_description:'描述'},
        readPreviewWorld:forbid,
    };
    const {host,control} = await services(ctx);
    const dir = await host.statusContext();
    const {assertCurrent} = dir;
    assert.equal(typeof assertCurrent,'function');
    assert.equal(Object.hasOwn(structuredClone(dir),'assertCurrent'),false);
    assert.deepEqual(JSON.parse(JSON.stringify(dir)),dir);
    const ids={characters:[dir.characters[0].id],personas:[dir.personas[0].id],books:[dir.books[0].key]};
    assert.equal(assertCurrent(ids),undefined);
    const checkChanged=fn=>assert.throws(fn,{code:'SOURCE_CHANGED',message:/重读/});
    checkChanged(()=>assertCurrent({characters:['unknown']}));
    checkChanged(()=>assertCurrent({books:ids.characters}));
    // The host snapshot must not trust mutable rows passed to UI code.
    data.description='已改';
    dir.characters[0].text='描述\n已改';
    checkChanged(()=>assertCurrent({characters:ids.characters}));
    data.description='原文';
    checkChanged(()=>assertCurrent({characters:ids.characters}));
    Object.defineProperty(data,'description',{get:forbid});
    assertCurrent({personas:ids.personas,books:ids.books});
    ctx.powerUserSettings.persona_description='新描述';
    checkChanged(()=>assertCurrent({personas:ids.personas}));
    Object.defineProperty(ctx.powerUserSettings,'persona_description',{get:forbid});
    assertCurrent({books:ids.books});
    data.character_book.name='新名称';
    checkChanged(()=>assertCurrent({books:ids.books}));
    control.abort();
    assert.throws(()=>assertCurrent({}),{code:'EXPIRED'});
});

test('a late persona change during an async file read and an observed switch back invalidate earlier choices', async () => {
    const pending=Promise.withResolvers(), started=Promise.withResolvers();
    const ctx={
        aminPreview:true, name1:'同名', userAvatar:'one.png',chatMetadata:{world_info:'普通书'},
        powerUserSettings:{persona_description:'同文',persona_description_lorebook:'人设书'},
        readPreviewWorld(){started.resolve();return pending.promise;},
    };
    const {host}=await services(ctx);
    const dir=await host.statusContext();
    const persona={personas:[dir.personas[0].id]}, book={books:[file('人设书')]};
    const loading=host.listSources('world',undefined,file('普通书'));
    await started.promise;
    ctx.userAvatar='two.png';
    pending.resolve({entries:[{uid:0,content:'条目'}]});
    await loading;
    assert.throws(()=>dir.assertCurrent(persona),/重读/);
    assert.throws(()=>dir.assertCurrent(book),/重读/);
    ctx.userAvatar='one.png';
    const latest=await host.statusContext();
    assert.throws(()=>dir.assertCurrent(persona),/重读/);
    assert.throws(()=>dir.assertCurrent(book),/重读/);
    latest.assertCurrent(persona);
    latest.assertCurrent(book);
    dir.assertCurrent({books:[file('普通书')]});
});

test('a member switch invalidates a surviving selected member; unbinding and rebinding the same file cannot revive old choices', async () => {
    const ctx = {
        aminPreview:true,groupId:0,groups:[{id:0,members:['a.png','b.png']}],
        characters:['a.png','b.png'].map(avatar=>({avatar,name:'同名',description:'同文'})),
        chatMetadata:{world_info:'一本书'},readPreviewWorld:forbid,
    };
    const {host}=await services(ctx);
    const first=await host.statusContext();
    const selected={characters:[first.characters[0].id]}, book={books:[file('一本书')]};
    ctx.groups[0].members.pop();
    assert.throws(()=>first.assertCurrent(selected),/重读/);
    const second=await host.statusContext();
    second.assertCurrent(selected);
    delete ctx.chatMetadata.world_info;
    assert.throws(()=>second.assertCurrent(book),/重读/);
    ctx.chatMetadata.world_info='一本书';
    assert.throws(()=>second.assertCurrent(book),/重读/);
    second.assertCurrent(selected);
    ctx.characters[0].name='新名字';
    assert.throws(()=>second.assertCurrent(selected),/重读/);
});
