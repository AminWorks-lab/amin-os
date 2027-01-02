import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor } from '../apps/copies/index.js';
import { empty } from '../apps/copies/model.js';
import { selection } from '../host/selection.js';
import { bindServices } from '../host/tavern.js';
import { bindSourcePicker } from '../services/progress/index.js';

const dom=await import('jsdom').catch(error=>{if(error.code!=='ERR_MODULE_NOT_FOUND')throw error;});
const ui=dom?test:test.skip;
async function fixture(t,{floor,role='world'}={}) {
    const win=new dom.JSDOM('<main></main>').window;
    const root=win.document.querySelector('main');
    const sent=[],reads=[],warnings=[];
    const value=empty(), task=new AbortController();
    const book={entries:{0:{uid:0,comment:'同名条目',content:'灯塔白天开放'},
        1:{uid:1,comment:'同名条目',content:'未选条目'}}};
    const data={aminPreview:true,groupId:0,groups:[{id:0,members:['private1.png','private2.png']}],
        characters:[{avatar:'private1.png',name:'旅人',description:'旅人甲的特征'},
            {avatar:'private2.png',name:'旅人',description:'旅人乙的特征'}],
        powerUserSettings:{persona_description_lorebook:'私人世界书'},
        chatMetadata:{world_info:'私人世界书'},worldInfoSettings:{selected_world_info:[]},
        readPreviewWorld:file=>{reads.push(['file',file]);return structuredClone(book);},
        chat:Array.from({length:36},(_,i)=>({mes:'片段第'+(i+1)+'行',name:'来宾',is_user:i%2===0}))};
    Object.assign(data.chat[35],{swipe_id:0,swipes:['片段第36行','片段第36行'],
        swipe_info:[{send_date:'one'},{send_date:'two'}]});
    const scope={assertActive:()=>task.signal.throwIfAborted(),context:()=>data,signal:task.signal};
    const ticket=selection(scope,floor);
    const host={...(await bindServices({permissions:['sources','recent']},scope,scope)).host};
    for(const method of ['listSources','listSourceBooks','recent']) {
        const load=host[method];
        host[method]=(...args)=>{reads.push([method,...args]);return load(...args);};
    }
    let beforeSend;
    host.generate=async(prompt,opts)=>{
        beforeSend?.();
        await opts.verify();
        sent.push(prompt);
        return JSON.stringify({title:'资料',text:'地点：灯塔'});
    };
    let n=0;
    const close=mountEditor(root,{value,host,signal:task.signal,assertActive:ticket.assertActive,floor,
        sourcePicker:await bindSourcePicker(host),confirm:async()=>true,newId:()=>String(++n),
        change(){},notice:text=>warnings.push(text)});
    t.after(()=>{task.abort();close();win.close();});
    const get=id=>root.querySelector('[data-testid="copies-'+id+'-0"]');
    const click=async id=>{const node=get(id);assert.ok(node,id);await node.onclick();};
    const fill=(id,text)=>{const node=get(id);node.value=text;node.oninput?.();};
    await root.querySelector('[data-testid="copies-add-'+role+'"]').onclick();
    fill('request','整理资料');
    return {get,click,fill,reads,sent,warnings,value,book,data,task,host,before:fn=>{beforeSend=fn;}};
}

ui('人物面板默认不读原件，原卡按来源区分同名，世界书逐项可选，不复制来源和未选内容',async t=>{
    const f=await fixture(t,{role:'character'});
    assert.deepEqual(f.reads,[]);
    await f.click('materials-characters');
    await f.click('materials-load-world');
    f.get('materials-card-pick-1').click();
    f.get('materials-book-pick-0').click();
    await f.click('generate');
    assert.equal(f.sent.length,1,f.warnings.join());
    assert.match(f.sent[0],/旅人乙的特征/u);
    assert.match(f.sent[0],/灯塔白天开放/u);
    assert.doesNotMatch(f.sent[0],/private|私人世界书|未选条目|旅人甲的特征|片段第/u);
    assert.equal(f.get('materials-card-pick-1'),null);
    assert.equal(f.get('materials-book-pick-0'),null);
    assert.doesNotMatch(JSON.stringify(f.value),/特征|灯塔白天开放/u);
    assert.ok(f.reads.some(([method,kind,ids])=>method==='listSources'&&kind==='character'&&
        ids?.length===1&&ids[0].includes('private2.png')));
    await f.click('use-new');
    assert.ok(f.value.items[0].sheet,f.warnings.join());
});

ui('世界面板摘录按楼层上限选最近 30 条，不含后文、未选发言，成功后清空',async t=>{
    const f=await fixture(t,{floor:{index:32,assertActive(){}}});
    f.fill('materials-older','31');
    await f.click('materials-chat-load');
    assert.match(f.warnings.at(-1),/30/u);
    assert.deepEqual(f.reads,[]);
    f.fill('materials-older','30');
    f.fill('materials-newer','2');
    await f.click('materials-chat-load');
    assert.deepEqual(f.reads[0],['recent',30,32]);
    f.get('materials-chat-pick-0').click();
    f.get('materials-chat-pick-28').click();
    await f.click('generate');
    assert.equal(f.sent.length,1,f.warnings.join());
    assert.match(f.sent[0],/片段第4行.*片段第32行/u);
    assert.doesNotMatch(f.sent[0],/片段第(?:3|5|31|33|36)行/u);
    assert.equal(f.get('materials-chat-pick-0'),null);
    await f.click('generate');
    assert.doesNotMatch(f.sent[1],/片段第/u);
});

ui('切换同文候选或确认期间退出当前聊天会拒绝发送，最近五条快捷勾选仍可用',async t=>{
    for (const abort of [false,true]) {
        const f=await fixture(t);
        f.get('recent').click();
        assert.equal(f.reads[0][1],5);
        f.before(()=>{if(abort) f.task.abort();else f.data.chat.at(-1).swipe_id=1;});
        await f.click('generate');
        assert.equal(f.sent.length,0);
        assert.ok(!f.value.items[0].sheet);
    }
});

ui('确认模型请求时换群成员阻止发送，得到草稿后改世界书或解绑人设仍阻止采用',async t=>{
    const f=await fixture(t);
    await f.click('materials-characters');
    f.get('materials-card-pick-0').click();
    f.before(()=>{f.data.groups[0].members.shift();});
    await f.click('generate');
    assert.equal(f.sent.length,0);
    assert.match(f.warnings.at(-1),/角色卡|群成员/u);
    for(const kind of ['world','world-persona']) {
        const e=await fixture(t);
        await e.click('materials-load-'+kind);
        e.get('materials-book-pick-0').click();
        await e.click('generate');
        assert.equal(e.sent.length,1,e.warnings.join());
        if (kind==='world') e.book.entries[0].content='后来改动';
        else e.data.powerUserSettings.persona_description_lorebook='';
        await e.click('use-new');
        assert.ok(!e.value.items[0].sheet);
        assert.match(e.warnings.at(-1),/绑定|变化/u);
    }
});

ui('原卡、聊天和世界书合计超过十万字符仍完整交给连接，不发送未勾选内容',async t=>{
    const f=await fixture(t);
    const card='甲'.repeat(70000)+'原卡末尾';
    const book='乙'.repeat(60000)+'世界书末尾';
    f.data.characters[0].description=card;
    f.book.entries[0].content=book;
    await f.click('materials-characters');
    f.get('materials-card-pick-0').click();
    f.get('recent').click();
    await f.click('materials-load-world');
    f.get('materials-book-pick-0').click();
    await f.click('generate');
    assert.equal(f.sent.length,1,f.warnings.join());
    const input=JSON.parse(f.sent[0].split('\n').at(-1));
    assert.deepEqual(input.取材.map(row=>row.text),[
        '描述\n'+card,...f.data.chat.slice(-5).map(m=>m.mes),book,
    ]);
    assert.doesNotMatch(f.sent[0],/未选条目|旅人乙的特征|private/u);
    assert.doesNotMatch(JSON.stringify(f.value),/原卡末尾|世界书末尾/u);
});

ui('单份要求超过十万字符不截断，过长模型回复仍拒绝且可重试',async t=>{
    const f=await fixture(t);
    const request='补充'.repeat(51000)+'要求末尾';
    f.fill('request',request);
    const send=f.host.generate;
    f.host.generate=async(...args)=>{
        await send(...args);
        return JSON.stringify({title:'不能采用',text:'地点：'+'甲'.repeat(80001)});
    };
    await f.click('generate');
    assert.equal(JSON.parse(f.sent[0].split('\n').at(-1)).要求,request);
    assert.match(f.warnings.at(-1),/回复过长/u);
    assert.equal(f.get('use-new'),null);
    f.host.generate=send;
    await f.click('generate');
    assert.equal(f.sent[1],f.sent[0]);
    assert.ok(f.get('use-new'));
});

ui('原卡编号重复仍拒绝，不发送歧义资料',async t=>{
    const f=await fixture(t);
    const row={kind:'character',id:'same',text:'甲',source:'原卡',title:'姓名'};
    f.host.listSources=async()=>[row,row];
    await f.click('materials-characters');
    assert.match(f.warnings.at(-1),/重复/u);
    assert.equal(f.sent.length,0);
});
