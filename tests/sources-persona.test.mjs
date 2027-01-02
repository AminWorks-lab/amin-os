import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listSources } from '../host/sources.js';
import { bindServices } from '../host/tavern.js';

function session(ctx) {
    const task = new AbortController();
    const scope = {context:()=>ctx, assertActive(){}, signal:task.signal};
    return {scope, task, list:(kind,ids)=>listSources(kind,{...scope,ids})};
}

test('人设专属书独立按次读取，与其他入口同一编号，不扩大已有绑定或泄露人设', async () => {
    const reads = [];
    const ctx = {
        aminPreview:true, name1:'旅人', userAvatar:'private.png', chatMetadata:{integrity:'hidden'},
        worldInfoSettings:{selected_world_info:[]},
        powerUserSettings:{ persona_description_lorebook:'私人书',
            get persona_description(){assert.fail('不读人设正文');},
            get personas(){assert.fail('不枚举其他人设');} },
        readPreviewWorld(file) {
            reads.push(file);
            return {entries:{0:{uid:0,comment:'行程',content:'去港口'},1:{uid:1,disable:true,content:'不读'}}};
        },
    };
    const {list} = session(ctx);
    assert.deepEqual(await list('world'),[]);
    assert.deepEqual(await list('world-global'),[]);
    assert.deepEqual(await list('world-persona',['["world","他人","id","0"]']),[]);
    assert.deepEqual(reads,[]);
    const rows = await list('world-persona');
    assert.equal(rows.length,1);
    assert.equal(rows[0].text,'去港口');
    assert.doesNotMatch(JSON.stringify(rows), /private|hidden|旅人/u);
    assert.deepEqual(reads,['私人书']);
    const ids = [rows[0].id];
    assert.deepEqual(await list('world-persona',ids),rows);
    ctx.chatMetadata.world_info = '私人书';
    assert.equal((await list('world'))[0].id,ids[0]);
    ctx.userAvatar = 'another.png';
    assert.notEqual((await list('world-persona',ids))[0].binding,rows[0].binding);
    ctx.powerUserSettings.persona_description_lorebook = '';
    const before = reads.length;
    assert.deepEqual(await list('world-persona',ids),[]);
    assert.equal(reads.length,before);
});

test('人设书异步读取中换人设或解除绑定时丢弃响应', async () => {
    for (const change of [ctx => {ctx.name1 = '乙';}, ctx => {ctx.powerUserSettings.persona_description_lorebook = '';}]) {
        const ctx = { aminPreview:true, name1:'甲', powerUserSettings:{persona_description_lorebook:'书'},
            async readPreviewWorld() { change(ctx); return {entries:{0:{uid:0,content:'过期'}}}; } };
        await assert.rejects(session(ctx).list('world-persona'),{code:'SOURCE_CHANGED'});
    }
});

test('当前用户人设只读当前名称与已激活描述，绝不读取其他人设、角色或书', async () => {
    let reads = 0;
    const ctx = {
        name1:'甲',powerUserSettings:{
            get persona_description(){reads++;return '正在旅行';},
            get personas(){assert.fail('不枚举人设');},
            get persona_descriptions(){assert.fail('不读取其他描述');},
            get persona_description_lorebook(){assert.fail('不读人设绑定书');},
        },
        get characters(){assert.fail('不读角色卡');},
        get worldInfoSettings(){assert.fail('不读世界书');},
        get chat(){assert.fail('不读聊天');},
    };
    const {list,scope,task} = session(ctx);
    const {host} = await bindServices({ permissions:['sources'] },scope,scope);
    assert.equal(reads,0);
    const [item] = await host.listSources('persona');
    assert.equal(reads,1);
    assert.deepEqual(item,{kind:'persona',id:'["persona","甲"]',title:'甲',text:'正在旅行',source:'当前用户人设'});
    item.text='任意修改';
    assert.equal((await list('persona'))[0].text,'正在旅行');
    ctx.name1 = '乙';
    assert.deepEqual(await host.listSources('persona',[item.id]),[]);
    task.abort();
    await assert.rejects(host.listSources('persona'),{code:'EXPIRED'});
});

test('空白、可执行人设不暴露，大人设不静默截断', async () => {
    const ctx = {powerUserSettings:{}};
    const {list} = session(ctx);
    for (const text of [undefined, '  ', '<script>foo()</script>', '/send x', '{{setvar::x}}']) {
        ctx.powerUserSettings.persona_description=text;
        assert.deepEqual(await list('persona'),[]);
    }
    ctx.powerUserSettings.persona_description='x'.repeat(2_000_001);
    await assert.rejects(list('persona'),{code:'SOURCE_LIMIT'});
});

test('按编号复核只重读仍在授权范围内的书，不允许伪造文件路径或添加未选条目', async () => {
    const reads = [];
    const ctx = {
        aminPreview:true,chatMetadata:{world_info:'绑定'},worldInfoSettings:{selected_world_info:['一','二']},
        readPreviewWorld(file) {
            reads.push(file);
            return {entries:{0:{uid:0,content:'甲'},1:{uid:1,content:'乙'}}};
        },
    };
    const {list,scope} = session(ctx);
    const {host} = await bindServices({permissions:['sources']},scope,scope);
    const all = await list('world-global');
    assert.deepEqual(reads,['一','二']);
    reads.length=0;
    assert.deepEqual(await host.listSources('world-global',[all[2].id]),[all[2]]);
    assert.deepEqual(reads,['二']);
    reads.length=0;
    ctx.worldInfoSettings.selected_world_info=['一','三'];
    assert.deepEqual(await list('world-global',[all[2].id]),[]);
    assert.deepEqual(await list('world',[all[2].id]),[]);
    assert.deepEqual(await list('world-global',['["world","../其他","id","0"]']),[]);
    assert.deepEqual(await list('world-global',[]),[]);
    await assert.rejects(list('world-global',['坏编号']),{code:'SOURCE_ID'});
    assert.deepEqual(reads,[]);
});

test('按当前群聊成员过滤编号，复核已选角色时不再读取未选角色正文', async () => {
    const ctx={groupId:0,groups:[{id:0,members:['a.png','b.png']}],characters:[
        {avatar:'a.png',name:'同名',description:'甲'},
        {avatar:'b.png',name:'同名',get description(){assert.fail('不应读取另一角色正文');}},
    ]};
    const {list}=session(ctx);
    const chosen=['["character","a.png"]'];
    assert.equal((await list('character',chosen))[0].text,'描述\n甲');
    ctx.groups[0].members=['b.png'];
    assert.deepEqual(await list('character',chosen),[]);
});

test('确认阶段按编号核对原书，只读取勾选条目的正文', async () => {
    const ctx = {
        aminPreview:true,chatMetadata:{world_info:'原书'},
        readPreviewWorld:()=>({entries:{
            0:{uid:0,content:'需要核对'},
            1:{uid:1,get content(){assert.fail('无需读取同书其他正文');}},
        }}),
    };
    const {list}=session(ctx);
    const rows=await list('world',['["world","原书","id","0"]']);
    assert.deepEqual(rows.map(row=>row.text),['需要核对']);
});
