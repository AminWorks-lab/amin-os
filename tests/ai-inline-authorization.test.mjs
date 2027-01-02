import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyRecord, validateRecord } from '../core/storage.js';
import { authorization, canAutoStatus, confirmRule, makeRule, sameStatusPermissions } from '../services/analysis.js';
import * as status from '../apps/status/model.js';
import { transaction } from '../services/progress/batch.js';
import { evaluate, selectedActions } from '../apps/linkage/analysis.js';

const owner='amin.status', app='amin.linkage';
const route={label:'正文连接', stamp:'1'.repeat(64)};
const actor={id:'a',title:'阿林',fields:[
    {id:'hp',name:'体力',type:'number',value:'8'},
    {id:'mood',name:'心情',type:'text',value:'平静'},
    {id:'place',name:'位置',type:'text',value:'村口'},
    {id:'on',name:'开关',type:'boolean',value:false},
    {id:'bag',name:'背包',type:'list',value:[]},
    {id:'locked',name:'锁定',type:'number',value:'2'},
]};
function setup(){
    const state=emptyRecord('local');
    state.apps[app]={enabled:true,instance:app};
    state.apps[owner]={enabled:true,instance:owner};
    const rows=status.targets({groups:[actor]},{locked:['locked']});
    const tx={owners:[{id:owner,name:'状态',targets:rows}],assertActive(){},applied(){return false;}};
    const fields=rows.map(t=>({owner,id:t.id,mode:t.id==='bag'?'review':'auto'}));
    const make=opts=>makeRule(tx,{delivery:'inline',includeUser:false,limit:null,fields,...opts},{state,route});
    const reply={text:'',isUser:false};
    const auth=rule=>authorization(rule,state,route,()=>[reply]);
    function command(id,after,quote) {
        return {owner,method:'applyTarget',arg:{id,before:rows.find(t=>t.id===id)?.value,after},
            witness:{at:reply.text.indexOf(quote),quote}};
    }
    return {state,reply,auth,make,fields,command,tx,rows};
}

test('同次授权预览不留附加正文，旧授权缺少发送方式保持单独请求和原有明文限制',()=>{
    const {state,make,fields,auth,command,reply}=setup();
    const inline=make();
    const consent=confirmRule(inline,'测试',null,'临时附加文字');
    assert.match(consent.description,/不自动发起第二次/);
    assert.match(consent.preview,/撤销本聊天授权.*\n[\s\S]*阿林 · 位置[\s\S]*临时附加文字/);
    assert.doesNotMatch(JSON.stringify(inline),/临时附加文字/);
    assert.throws(()=>confirmRule(inline,'测试',null,''),{code:'DENIED'});
    state.apps[app].analysis=inline;
    const stored=validateRecord(JSON.parse(JSON.stringify(state)),state.key);
    assert.equal(auth(stored.apps[app].analysis).delivery,'inline');
    const one={fields:fields.slice(0,1)};
    const legacy=make({...one,delivery:'separate',includeUser:true});
    delete legacy.delivery;
    state.apps[app].analysis=legacy;
    validateRecord(state,state.key);
    assert.equal(auth(legacy).delivery,'separate');
    reply.text='阿林 · 体力=3';
    const c=command('hp','3',reply.text);
    assert.ok(auth(legacy).mayAuto([c]));
    reply.text+='。';
    assert.equal(auth(legacy).mayAuto([c]),false);
    assert.throws(()=>make({delivery:'separate'}),{code:'DENIED'});
    for(const options of [{includeUser:true},{delivery:'other'},{delivery:null}]) {
        assert.throws(()=>make(options),{code:'DENIED'});
        state.apps[app].analysis={...inline,...options};
        assert.throws(()=>validateRecord(state,state.key),{code:'CORRUPT'});
        assert.throws(()=>auth(state.apps[app].analysis),{code:'EXPIRED'});
    }
});

test('同次自动限状态简单目标，禁用列表、长文本、锁定及歧义字段',()=>{
    const {make,auth,tx,fields,rows}=setup();
    const check=t=>canAutoStatus({...t,owner},'inline');
    assert.deepEqual(rows.map(check),[true,true,true,true,false]);
    for(const patch of [{locked:true},{manualOnly:true},{value:'长'.repeat(81)},{value:'多\n行'}])
        assert.equal(check({...rows[1],...patch}),false);
    for(const id of ['locked','bag'])assert.throws(()=>make({fields:[{owner,id,mode:'auto'}]}),{code:'DENIED'});
    const permission=auth(make());
    assert.equal(permission.fields(tx).length,fields.length);
    assert.equal(permission.permitted(owner,{...rows[1],value:'长'.repeat(81)}),false);
    tx.owners[0].targets.push({...rows[0],id:'dup'});
    assert.throws(()=>make(),{code:'DENIED'});
});

test('只改排版、折叠和手动生成主题不会丢授权，改锁定、提醒、规则或模板仍需复核',()=>{
    const defaults = {locked:[],remind:[],rules:[],templates:[]};
    const view = {...defaults,layout:'compact',folded:['group'],generationTheme:'daily'};
    assert.ok(sameStatusPermissions(undefined,view));
    assert.ok(sameStatusPermissions(view,{...defaults,generationTheme:'adventure'}));
    for (const key of [...Object.keys(defaults),'other']) {
        const changed = {...view,[key]:['target']};
        assert.equal(sameStatusPermissions(view,changed),false,key);
        assert.equal(sameStatusPermissions(changed,view),false,key);
    }
    assert.equal(sameStatusPermissions(view,null),false);
});

test('本楼逐句核对人物、字段与完整新值，任意一条不满足就整批转人工',()=>{
    const {make,auth,command,reply}=setup();
    const {mayAuto}=auth(make());
    reply.text='车到站了。阿林来到车站。阿林的心情变得很好。阿林体力剩下3点。阿林的开关=true。';
    const list=[command('place','车站','阿林来到车站'),command('mood','很好','阿林的心情变得很好。'),
        command('hp','3','阿林体力剩下3点'),command('on','true','阿林的开关=true')];
    assert.ok(mayAuto(list));
    assert.equal(mayAuto([...list,list[0]]),false);
    for(const edit of [{owner:'amin.scene'},{method:'other'},{witness:{...list[0].witness,at:0}},
        {arg:{...list[0].arg,by:'甲'}},{arg:{...list[0].arg,after:'站'}},{arg:{...list[0].arg,id:'bag'}}])
        assert.equal(mayAuto([{...list[0],...edit},list[1]]),false);
    for (const verb of ['已恢复到','回升至','下降至','增加到','减少至','目前只剩下']) {
        reply.text='阿林的体力'+verb+'6点。';
        assert.ok(mayAuto([command('hp','6',reply.text)]),verb);
    }
    reply.text='阿林的体力有望恢复到6点。';
    assert.equal(mayAuto([command('hp','6',reply.text)]),false);
    reply.isUser=true;
    assert.equal(mayAuto(list),false);
    reply.isUser=false;
    reply.text='阿林在车站。';
    assert.ok(mayAuto([command('place','车站','阿林在车站')]));
    reply.text='阿林 · 体力=-3.25。';
    assert.ok(mayAuto([command('hp','-3.25','阿林 · 体力=-3.25')]));
});

test('不能凭计划、否定、示例、其他人物、截断的小数、尾段或缺失的证据自动保存',()=>{
    const {make,auth,command,reply}=setup();
    const {mayAuto}=auth(make());
    const q='阿林体力剩下3';
    for(const text of ['没有证据','小'+q,'如果'+q+'就休息。','计划：\n'+q,'示例：\n'+q,
        '并非'+q,q+'点吗？',q+'0点。',q+'.5点。',q+'点是假设。',q+'？',
        '正文。\n<!--AMINOS:'+'a'.repeat(32)+'\n'+q+'\n-->']) {
        reply.text=text;
        assert.equal(mayAuto([command('hp','3',q)]),false,text);
    }
    reply.text=q+'.5点。';
    assert.equal(mayAuto([command('hp','3',q+'.')]),false);
    reply.text='阿林在车站旁。';
    assert.equal(mayAuto([command('place','车站','阿林在车站')]),false);
});

test('实用链路：解析带证据的多项变化，提交前再次检查原句，锁定字段不参与',async()=>{
    const {reply,make,auth}=setup();
    const permission=auth(make()), writes=[];
    const source={reply:'阿林在车站。阿林体力剩下3点。'};
    reply.text=source.reply;
    const frame={
        entries:new Map([[owner,{model:status,value:{groups:[actor]}}]]),receipts:new Map(),
        key:'current',head:0,check(){},async verify(){},
        cite(at,quote){assert.ok(reply.text.startsWith(quote,at));return {at,quote};},
        async submit(data){writes.push(data);return true;},
    };
    const tx=transaction({frame,list:[{id:owner,name:'状态'}],source:app,
        prefs:()=>({locked:['locked']}),assertActive(){},background:true,...permission});
    const fields=permission.fields(tx);
    assert.equal(fields.some(f=>f.id==='locked'),false);
    const model=JSON.stringify({events:[
        {quote:'阿林在车站',reason:'已抵达',changes:[{field:'F3',after:'车站'}]},
        {quote:'阿林体力剩下3点',reason:'已消耗',changes:[{field:'F1',after:'3'}]},
    ]});
    const {commands}=selectedActions(evaluate(model,source,fields,tx));
    assert.ok(tx.canApplyAutomatic(commands));
    reply.text='本楼已切换。';
    await assert.rejects(tx.applyAutomatic(commands),{code:'DENIED'});
    assert.equal(writes.length,0);
    reply.text=source.reply;
    await tx.applyAutomatic(commands);
    assert.equal(writes.length,1);
    assert.equal(writes[0].evidence.length,2);
    assert.equal(writes[0].auto,true);
    const result=writes[0].values[owner].groups[0].fields;
    assert.equal(result[0].value,'3');
    assert.equal(result[2].value,'车站');
});
