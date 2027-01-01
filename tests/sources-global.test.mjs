import test from 'node:test';
import assert from 'node:assert/strict';
import { listSources } from '../host/sources.js';

function fixture(selection) {
    const reads = [];
    const ctx = {
        aminPreview:true, chatMetadata:{ integrity:'A',world_info:'绑定' }, characterId:0,
        worldInfoSettings:{ world_info:{ globalSelect:selection } },
        get worldNames() { assert.fail('不应读取全库'); },
        get getWorldInfoNames() { assert.fail('不应枚举全部书名'); },
        get saveWorldInfo() { assert.fail('不应修改原件'); },
        get generateRaw() { assert.fail('不应调用生成'); },
        readPreviewWorld(name) {
            reads.push(name);
            return { entries:{
                0:{ uid:0,content:name + '原文' }, 1:{ uid:1,content:'禁用',disable:true },
                2:{ uid:2,content:'<script>1</script>' }, 3:{ uid:3,content:'/run x' },
            } };
        },
    };
    return { reads, ctx, list:(kind = 'world-global') => listSources(kind,{ context:()=>ctx,assertActive() {} }) };
}

test('仅单独选取全局启用书才读取，按书名去重、屏蔽禁用与可执行条目，绑定书范围不变', async () => {
    const { reads,list } = fixture(['全局','全局','绑定']);
    const local = await list('world');
    assert.deepEqual(reads,['绑定']);
    const rows = await list();
    assert.deepEqual(reads,['绑定','全局','绑定']);
    assert.deepEqual(rows.map(r=>r.text),['全局原文','绑定原文']);
    assert.equal(rows[1].id,local[0].id);
    assert.equal(rows[0].kind,'world');
    assert.match(rows[0].source,/全局已启用/);
    assert.notEqual(rows[1].source,local[0].source);
});

test('全局空选择优先于旧设置，缺少启用列表、无效文件名和数量超限均不尝试全库', async () => {
    const { ctx,reads,list } = fixture(['旧']);
    ctx.worldInfoSettings.selected_world_info = [];
    assert.deepEqual(await list(),[]);
    ctx.worldInfoSettings = {};
    await assert.rejects(list(),{code:'SOURCE_GLOBAL'});
    ctx.worldInfoSettings.globalSelect = [null];
    await assert.rejects(list(),{code:'SOURCE_ID'});
    ctx.worldInfoSettings.globalSelect = Array.from({length:25},(_,i)=>String(i));
    await assert.rejects(list(),{code:'SOURCE_LIMIT'});
    assert.deepEqual(reads,[]);
});

test('读取期间取消全局启用或切换候选，不返回半份资料，不继续读取后续书', async () => {
    for (const key of ['book','chat']) {
        const { ctx,reads,list } = fixture(['甲','乙']);
        const read = ctx.readPreviewWorld;
        ctx.readPreviewWorld = name => {
            if (key === 'chat') ctx.chatMetadata.integrity = 'B';
            else ctx.worldInfoSettings.world_info.globalSelect.pop();
            return read(name);
        };
        await assert.rejects(list(),{code:'SOURCE_CHANGED'});
        assert.deepEqual(reads,['甲']);
    }
});
