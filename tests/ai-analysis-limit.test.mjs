import test from 'node:test';
import assert from 'node:assert/strict';
import { authorization, confirmRule, makeRule } from '../services/analysis.js';
import { emptyRecord, validateRecord } from '../core/storage.js';

const owner='amin.status', app='amin.linkage', id='water';
const route={ stamp:'a'.repeat(64), label:'模拟连接' };
const preset={ fixed:8, preview:'模拟固定文字', missing:[] };
function fixture() {
    const state=emptyRecord('synthetic');
    for (const key of [owner,app]) state.apps[key]={enabled:true,instance:key};
    const tx={ assertActive(){}, owners:[{id:owner,name:'状态',targets:[{id,title:'水',kind:'number'}]}] };
    const make=options=>makeRule(tx,{includeUser:false,fields:[{owner,id,mode:'review'}],...options},{state,route});
    const reload=rule=>{
        state.apps[app].analysis=rule;
        validateRecord(state,state.key);
        const copy=JSON.parse(JSON.stringify(state));
        return validateRecord(copy,copy.key).apps[app].analysis;
    };
    return {state,make,reload};
}

test('自动授权从写入到重开区分历史缺项、显式按上下文和数值上限',()=>{
    const {state,make,reload}=fixture();
    const old=make({limit:null});
    delete old.limit;
    const cases=[[old,24000],[make({}),24000]];
    for (const limit of [null,1000,24000,78000,100001,1000000]) cases.push([make({limit}),limit]);
    for (const [initial,expected] of cases) {
        const saved=reload(initial);
        assert.deepEqual(saved,initial);
        assert.equal(authorization(saved,state,route,()=>[]).limit,expected);
        const {preview}=confirmRule(saved,'模拟聊天',preset);
        assert.match(preview,/含 AminOS 固定预设 8 字符/);
        if (expected===null) {
            assert.match(preview,/按连接上下文发送，不另设字符上限/);
            assert.doesNotMatch(preview,/24000/);
        } else assert.ok(preview.includes('每次最多 '+expected+' 个字符'));
        assert.doesNotMatch(JSON.stringify(saved),/模拟固定文字/);
    }
});

test('非整数、越界或伪装成不限的自动授权在创建、存储、使用时均被拒绝',()=>{
    const {state,make,reload}=fixture();
    for(const limit of [undefined,false,0,999,1000.5,1000001,NaN,Infinity,'null','100000']) {
        assert.throws(()=>make({limit}),{code:'DENIED'});
        const broken={...make({limit:1000}),limit};
        assert.throws(()=>reload(broken),{code:'CORRUPT'});
        assert.throws(()=>authorization(broken,state,route,()=>[]),{code:'EXPIRED'});
    }
});
