import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { bindServices } from '../host/tavern.js';
import { selection } from '../host/selection.js';
import { openSession } from '../core/session.js';
import { checkCommit, emptyRecord } from '../core/storage.js';
import { createDirectory } from '../core/directory.js';
import { catalog, contracts } from '../catalog.js';
import { apply, emptyGraph, encode } from '../services/progress/model.js';
import * as status from '../apps/status/model.js';
import { planRequest } from '../apps/linkage/selection.js';
import { automaticPlan, fieldsOf } from '../apps/linkage/analysis.js';

const S = 'amin.status', L = 'amin.linkage';
const rule = { role:'', mode:'both', enabled:true, title:'通用规则', body:'专用规则正文' };
const prefs = { rules:[rule, { ...rule, role:'甲', mode:'update', body:'核对{{char}}与{{user}}' },
    { ...rule, role:'乙', body:'另一角色' }, { ...rule, mode:'create', body:'初建内容' },
    { ...rule, enabled:false, body:'关闭内容' }], templates:[{ private:'不分享' }] };

test('规则只返回通用及同名角色的更新指令，计入预算，不能给只读字段增加权限', () => {
    const rows = status.analysisRules(prefs, {role:'甲',user:'本人'});
    assert.deepEqual(rows.map(row=>row.要求), ['专用规则正文','核对甲与本人']);
    assert.equal(status.analysisRules(prefs).length,1);
    assert.throws(()=>status.analysisRules({ rules:[{...rule, enabled:'false'}] }));
    const field = { owner:S, id:'v', key:'v', name:'状态', title:'人数', value:'2', kind:'number', mode:'review' };
    const plan = (opts,mode='review')=>planRequest({floor:1,reply:'人数=3'},[field],[{...field,mode}],opts);
    const base = plan({});
    const included = plan({statusRules:rows});
    assert.match(included.rules,/核对甲与本人/u);
    assert.doesNotMatch(included.data,/核对甲与本人/u);
    assert.doesNotMatch(base.prompt,/专用规则正文/u);
    assert.ok(included.total>base.total);
    assert.throws(()=>plan({statusRules:rows},'read'),/允许核对/u);
    const large = status.analysisRules({rules:[{...rule,body:'测'.repeat(3000)}]});
    assert.ok(plan({statusRules:large,budget:true,limit:1500}).issues.some(s=>s.includes('超出上限')));
});

const dom = await import('jsdom').catch(error=>{ if(error.code!=='ERR_MODULE_NOT_FOUND') throw error; });
const ui = dom ? test : test.skip;

async function setup(t, onModelConfirm) {
    const key = 'status-rules', sent = [], approvals = [];
    const chat = [{ is_user:true, mes:'出发', name:'旅客' }, { mes:'行程 · 人数=3', name:'甲' }];
    const data = { chat, aminPreview:true, mainApi:'mock', async generateRaw(arg) {
        sent.push(arg.prompt);
        return '{"events":[]}';
    } };
    const scope = { key, label:'甲', context:()=>data, assertActive(){} };
    const models = new Map([[S,{...status,schema:1}]]);
    const value = { groups:[{ id:'trip', title:'行程', fields:[{id:'v',name:'人数',value:'2',type:'number'}] }] };
    const graph = apply(emptyGraph(key), selection(scope).tokens.slice(0,-1), S, models, {type:'edit',value,head:-1});
    const initial = encode(graph,key,models);
    let record = emptyRecord(key);
    record.token = 'initial';
    record.revision++;
    record.progress = initial.meta;
    record.preferences = { [S]:{ version:1, value:{rules:prefs.rules} } };
    for (const id of [S,L]) record.apps[id] = {instance:'instance-'+id,enabled:true};
    const storage = {
        async load(){return structuredClone(record);}, async raw(){return structuredClone(record);},
        async rawProgress(){return initial.raw;},
        async commit(old,next,verify) {checkCommit(old,next,record);verify();record=structuredClone(next);},
    };
    const win = new dom.JSDOM('<main></main>').window;
    const root = win.document.querySelector('main');
    let ctx, session, life;
    const directory = createDirectory(catalog.map(pkg=>pkg.manifest.id!==L ? pkg : {
        ...pkg, load:async()=> {
            const {activate} = await import('../apps/linkage/index.js');
            return { activate(api){ctx=api;return activate(api);} };
        },
    }),contracts);
    const get = id=>root.querySelector('[data-testid="'+(id==='automatic'?'linkage-tab-automatic':'link-'+id)+'"]');
    const click = async id=>{assert.ok(get(id),id);get(id).click();await tick();};
    async function open(completed=false) {
        life?.abort();
        root.replaceChildren();
        life = new AbortController();
        session = await openSession({scope:{...scope,completed},storage,directory,contracts,drafts:new Map(),
            signal:life.signal,changed(){},report(){},confirm:async request=>{
                approvals.push(request);
                if (request.title==='交给酒馆模型') onModelConfirm?.(record);
                return true;
            },bindServices});
        await session.mount(L,root);
        return session;
    }
    t.after(()=>{life?.abort();win.close();});
    await open();
    await click('start');
    await click('all');
    return {get,click,open,sent,session,ctx,chat,data,approvals,record:()=>record};
}

test('自动预算按实际序列化字符数计量，边界相等可用，拒绝无效上限',()=>{
    const fields=[{owner:S,id:'v',mode:'review',kind:'number',title:'人数',name:'状态',value:'2'}];
    const source={floor:2,reply:'引号"、换行\n及🚄'+'车'.repeat(1200),user:'本人'};
    const {prompt,total}=automaticPlan(source,fields);
    assert.equal(total,prompt.length);
    assert.equal(automaticPlan(source,fields,total).overflow,0);
    assert.equal(automaticPlan(source,fields,total-1).overflow,1);
    for (const limit of [null,999,1000.5,78001,'2000',Infinity]) assert.throws(()=>automaticPlan(source,fields,limit));
});

ui('真实授权预算试算等于模拟宿主请求，修改需要重新授权，超限时一次也不发送',async t=>{
    const {get,click,sent,chat,data,open,approvals,record}=await setup(t);
    data.chatMetadata={world_info:'单次参考书'};
    data.readPreviewWorld=()=>({entries:{0:{uid:0,comment:'私人条目',content:'临时选材正文'}}});
    await click('load-world');
    await click('book-0');
    chat[1].mes='火车🚄\n'+'山'.repeat(1600);
    await click('status-load');
    await click('status-include');
    get('extra').value='仅手动的补充和临时密钥 sk-'+'x'.repeat(24);
    await click('automatic');
    await click('start');
    await click('all');
    const estimate=()=>Number(/试算 (\d+) /u.exec(get('auto-estimate').textContent)[1]);
    const without=estimate();
    await click('input');
    const total=estimate();
    assert.ok(total>without);
    const set=limit=>{get('auto-limit').value=String(limit);get('auto-limit').oninput();};
    set(999);
    await click('authorize');
    assert.equal(record().apps[L].analysis,undefined);
    set(total);
    await click('authorize');
    const rule=record().apps[L].analysis;
    assert.equal(rule.limit,total);
    assert.match(approvals.at(-1).preview,new RegExp(String(total)));
    assert.doesNotMatch(JSON.stringify(rule),/专用规则正文|单次参考书|临时选材正文|临时密钥|sk-x|火车|出发/u);
    await click('start');
    set(total-1);
    assert.match(get('auto-estimate').textContent,/超出 1 字符/u);
    assert.equal(record().apps[L].analysis.limit,total);
    await (await open(true)).afterReply();
    assert.equal(sent.length,1,get('notice').textContent);
    assert.equal(sent[0].length,total);
    assert.match(sent[0],/出发/u);
    assert.doesNotMatch(sent[0],/专用规则正文|单次参考书|临时选材正文|临时密钥|sk-x/u);
    await click('automatic');
    await click('start');
    set(total-1);
    await click('authorize');
    assert.notEqual(record().apps[L].analysis.id,rule.id);
    assert.equal(record().apps[L].analysis.limit,total-1);
    await (await open(true)).afterReply();
    assert.equal(sent.length,1);
    assert.match(get('notice').textContent,/超出 1 字符.*未向模型发送/u);
});

ui('旧自动授权无上限时界面提示按 24000 字符执行，超过保守上限不外发',async t=>{
    const {get,click,sent,record,open,chat}=await setup(t);
    await click('automatic');
    await click('start');
    await click('all');
    await click('authorize');
    delete record().apps[L].analysis.limit;
    chat[1].mes='长'.repeat(24000);
    const session=await open(true);
    await session.afterReply();
    assert.equal(sent.length,0);
    assert.match(get('notice').textContent,/24000 字符/u);
    await click('automatic');
    assert.match(get('auto-current').textContent,/旧授权.*24000/u);
});

ui('真实会话中手动预览不会发送，规则按次附加，不写入选项或自动分析', async t=>{
    const e = await setup(t);
    const {get,click,sent} = e;
    assert.equal(get('status-include').checked,false);
    get('status-role').value='甲';
    get('status-user').value='本人';
    await click('status-load');
    assert.match(get('status-preview').textContent,/核对甲与本人/u);
    await click('preview');
    assert.doesNotMatch(get('prompt').textContent,/专用规则正文/u);
    await click('status-include');
    await click('preview');
    assert.match(get('prompt').textContent,/专用规则正文/u);
    assert.equal(sent.length,0);
    await click('analyze');
    assert.equal(sent.length,1,get('notice').textContent);
    assert.match(sent[0],/核对甲与本人/u);
    assert.doesNotMatch(sent[0],/另一角色|初建内容|关闭内容/u);
    await click('done');
    await click('start');
    await click('all');
    await click('status-load');
    await click('status-include');
    await click('template');
    assert.doesNotMatch(JSON.stringify(e.record().preferences[L]),/专用规则正文|statusRules/u);
    await click('automatic');
    await click('start');
    assert.equal(get('status-rules'),null);
    const tx = await e.ctx.batch.open();
    const fields = fieldsOf(tx).map(field=>({...field,mode:'review'}));
    await e.ctx.analysis.enable({fields,includeUser:false},tx,e.ctx.signal);
    const next = await e.open(true);
    await next.afterReply();
    assert.equal(sent.length,2);
    assert.doesNotMatch(sent[1],/专用规则正文|核对甲与本人/u);
});

ui('真实会话中撤销状态范围或停用应用后，原已勾规则不得出现在请求',async t=>{
    const {click,get,session,sent} = await setup(t);
    await click('status-load');
    await click('status-include');
    await click('none');
    assert.equal(get('status-include').checked,false);
    assert.equal(get('status-preview').textContent,'');
    await click('all');
    await click('status-load');
    await click('status-include');
    await session.manage(S,'disable');
    if (get('analyze')) await click('analyze');
    assert.equal(sent.length,0);
});

ui('模型确认期间另一窗口撤掉规则，即使回复和候选未变也不发送旧请求',async t=>{
    let confirmed = false;
    const {click,get,sent} = await setup(t, record=>{
        confirmed=true;
        record.token='another-window';
        record.revision++;
        record.preferences[S]={version:2,value:{rules:[]}};
    });
    await click('status-load');
    await click('status-include');
    await click('analyze');
    assert.equal(confirmed,true);
    assert.equal(sent.length,0);
    assert.equal(get('status-include').checked,false);
    assert.equal(get('status-preview').textContent,'');
});
