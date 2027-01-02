import test from 'node:test';
import assert from 'node:assert/strict';
import {deferred,fixture,prefs} from './characters-dom.mjs';
import {mountEditor} from '../apps/dice/index.js';
import {empty,makeRoll,savePreset,validateSharedLibrary} from '../apps/dice/model.js';

const idle = () => new Promise(resolve => setImmediate(resolve));
const definitions = (name='常用',id='rule') => savePreset([],name,{formula:'3d6kh1'},()=>id);
const links = [{id:'r0',floor:7,candidate:'私有候选',revision:'私有版本'}];
function store(initial=null) {
    let value=initial, version='';
    const writes=[];
    return {
        writes,
        async read(signal) {
            assert.equal(signal.aborted,false);
            return structuredClone({value,version});
        },
        async write(next,expected,signal) {
            if(signal.aborted) throw Error('过期');
            if(version!==expected) throw Error('共用库版本冲突');
            validateSharedLibrary(next);
            value=structuredClone(next);
            writes.push(value);
            version='v'+writes.length;
            return {version};
        },
    };
}
let sequence=0;
function dice(sharedLibrary,options={}) {
    const value=options.value??empty();
    return fixture('dice',mountEditor,value,{
        sharedLibrary,preferences:prefs(),newId:()=>'id-'+(++sequence),...options,
    });
}

test('共用库只接受完整命名规则，拒绝关联、历史、角色信息和未选规则的多余字段',()=>{
    const [row]=definitions();
    assert.equal(validateSharedLibrary({presets:[]}),true);
    assert.equal(validateSharedLibrary({presets:[row]}),true);
    for(const value of [null,{},[],{presets:[row],links:[]},{presets:[row],rolls:[]},
        {presets:[row],authorization:true},{presets:[row,row]},{presets:[{...row,faces:[2]}]},
        {presets:[{...row,settings:{...row.settings,skill:13}}]},
        {presets:[{...row,settings:{...row.settings,owner:'私有角色'}}]},
        {presets:[{...row,settings:{...row.settings,formula:'d0'}}]},
        {presets:[{...row,name:'  '}]}])assert.throws(()=>validateSharedLibrary(value));
});

test('A 默认共用，B 可直接选用，原消息与骰点、草稿和授权不离开 A，选用不掷骰',async()=>{
    const lib=store(), value=empty();
    value.rolls.push(makeRoll(value,{formula:'1d4'},'r0',()=>2,123));
    const prior=structuredClone(value), preferences=prefs({presets:[],links});
    const a=dice(lib,{preferences,value});
    await idle();
    assert.equal(a.get('preset-scope').value,'shared');
    a.fill('formula','2d8kl1');
    a.fill('preset-name','游历');
    await a.click('save-preset');
    assert.equal(a.confirmations.length,1);
    assert.match(a.confirmations[0].description,/所有聊天/u);
    assert.match(a.confirmations[0].preview,/2d8kl1/u);
    assert.equal(lib.writes.length,1);
    assert.deepEqual(lib.writes[0],{presets:[{
        id:lib.writes[0].presets[0].id,name:'游历',settings:{mode:'generic',label:'',batch:1,formula:'2d8kl1'},
    }]});
    assert.deepEqual(preferences.read(),{value:{presets:[],links},version:0});
    assert.deepEqual(value,prior);
    const b=dice(lib);
    await idle();
    b.fill('preset-picker','shared:'+lib.writes[0].presets[0].id);
    assert.equal(b.get('formula').value,'2d8kl1');
    assert.deepEqual(b.value,empty());
    assert.deepEqual(a.changes,[]);
    assert.deepEqual(b.changes,[]);
});

test('本聊专用保持原消息关联，复制使用已保存定义和新编号，重名不覆盖或隐式合并',async()=>{
    const lib=store(),preferences=prefs({presets:[],links});
    const a=dice(lib,{preferences});
    await idle();
    a.fill('preset-scope','local');
    a.fill('preset-name','本地规则');
    a.fill('mode','dnd');
    a.fill('modifier','3');
    await a.click('save-preset');
    assert.equal(lib.writes.length,0);
    const local=preferences.read().value;
    assert.deepEqual(local.links,links);
    a.fill('modifier','15');
    await a.click('copy-shared-0');
    const [shared]=lib.writes[0].presets;
    assert.notEqual(shared.id,local.presets[0].id);
    assert.deepEqual(shared.settings,local.presets[0].settings);
    assert.equal(a.get('modifier').value,'15');
    assert.equal(a.get('preset-picker').children.length,3);
    await a.click('copy-shared-0');
    assert.equal(lib.writes.length,1);
    assert.match(a.last(),/同名/u);
    await a.click('shared-load-0');
    assert.equal(a.get('modifier').value,'3');
    a.fill('preset-name','共用改名');
    a.fill('modifier','9');
    await a.click('update-preset');
    assert.equal(lib.writes[1].presets[0].name,'共用改名');
    assert.equal(lib.writes[1].presets[0].id,shared.id);
    await a.click('remove-shared-0');
    assert.match(a.confirmations.at(-1).description,/所有聊天/u);
    assert.equal(a.confirmations.at(-1).dangerous,true);
    assert.deepEqual(lib.writes[2],{presets:[]});
    assert.deepEqual(preferences.read().value,local);
});

test('过期窗口不能覆盖其他聊天的更改，刷新保留手动编辑并读取最新版',async()=>{
    const lib=store({presets:definitions()});
    const a=dice(lib), b=dice(lib);
    await idle();
    for(const ui of [a,b])await ui.click('shared-load-0');
    a.fill('preset-name','甲的修改');
    await a.click('update-preset');
    b.fill('preset-name','乙的修改');
    b.fill('formula','1d12');
    await b.click('update-preset');
    assert.equal(lib.writes.length,1);
    assert.match(b.last(),/冲突/u);
    assert.equal(b.find('shared-load-0'),undefined);
    await b.click('refresh-shared');
    assert.equal(b.get('shared-load-0').textContent,'甲的修改');
    assert.equal(b.get('formula').value,'1d12');
    assert.equal(b.get('preset-name').value,'乙的修改');
    assert.equal(b.get('update-preset').hidden,true);
});

test('迟到的读取不能覆盖更晚的刷新、本聊选择、手填内容或已关闭窗口',async()=>{
    const first=deferred(), second=deferred(),last=deferred();
    const queue=[first,second,last],signals=[];
    const ui=dice({read:signal=>{signals.push(signal);return queue.shift().promise;}},{
        preferences:prefs({presets:definitions('本聊','local')}),
    });
    await ui.click('load-0');
    ui.fill('formula','1d100');
    const refresh=ui.click('refresh-shared');
    second.resolve({value:{presets:definitions('新')},version:'new'});
    await refresh;
    first.resolve({value:{presets:definitions('旧')},version:'old'});
    await idle();
    assert.equal(ui.get('shared-load-0').textContent,'新');
    assert.equal(ui.get('formula').value,'1d100');
    assert.equal(ui.get('preset-name').value,'本聊');
    assert.equal(ui.get('preset-scope').value,'local');
    const pending=ui.click('refresh-shared');
    ui.dispose();
    assert.ok(signals.at(-1).aborted);
    last.resolve({value:null,version:''});
    await pending;
    assert.equal(ui.find('editor'),undefined);
});

test('取消、确认中修改、切换聊天或来源变动时不写入共用库',async()=>{
    for(const mode of ['cancel','changed','abort','copy']){
        const lib=store(), answer=deferred(),preferences=prefs({presets:definitions()});
        const ui=dice(lib,{preferences,confirm:()=>answer.promise});
        await idle();
        ui.fill('preset-name','常用骰');
        const action=ui.click(mode==='copy'?'copy-shared-0':'save-preset');
        if(mode==='changed')ui.fill('formula','2d12');
        if(mode==='abort')ui.controller.abort();
        if(mode==='copy')await preferences.write({presets:[]},0);
        answer.resolve(mode!=='cancel');
        await action;
        assert.equal(lib.writes.length,0);
        assert.equal(ui.changes.length,0);
    }
});

test('共用库不可读时不默默改存本聊天，可主动改用本聊，历史页不读写共用库',async()=>{
    let reads=0;
    const lib={async read(){reads++;return {version:'bad',value:{presets:[],links}};}};
    const preferences=prefs(),ui=dice(lib,{preferences});
    await idle();
    assert.match(ui.get('shared-status').textContent,/无法读取/u);
    ui.fill('preset-name','规则');
    await ui.click('save-preset');
    assert.equal(preferences.read().version,0);
    ui.fill('preset-scope','local');
    await ui.click('save-preset');
    assert.equal(preferences.read().value.presets.length,1);
    const history=dice(lib,{readOnly:true});
    assert.equal(history.find('presets'),undefined);
    assert.equal(reads,1);
});
test('共用库管理收起长列表时仍可直接选最后一项，不掷骰',async()=>{
    const presets=Array.from({length:9},(_,i)=>definitions('预设'+i,'rule'+i)[0]);
    const ui=dice(store({presets}));
    await idle();
    ui.fill('preset-picker','shared:rule8');
    assert.equal(ui.get('formula').value,'3d6kh1');
    await ui.click('more-shared-presets');
    assert.equal(ui.get('shared-load-8').textContent,'预设8');
    assert.deepEqual(ui.changes,[]);
});

test('关闭编辑器中断尚在保存的共用请求',async()=>{
    const started=deferred(), gate=deferred();
    const ui=dice({...store(),write(_payload,_version,signal){started.resolve(signal);return gate.promise;}});
    await idle();
    ui.fill('preset-name','离开前');
    const job=ui.click('save-preset');
    const signal=await started.promise;
    ui.dispose();
    assert.equal(signal.aborted,true);
    gate.resolve({version:'v1'});
    await job;
    assert.deepEqual(ui.changes,[]);
});
