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
import { blank } from '../services/ai/config.js';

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

async function setup(t, onModelConfirm, {autostart=true, confirm=()=>true, extra=[]}={}) {
    const key = 'status-rules', sent = [], approvals = [];
    const chat = [{ is_user:true, mes:'出发', name:'旅客' }, { mes:'行程 · 人数=3', name:'甲' }];
    const data = { chat, aminPreview:true, mainApi:'mock', async generateRaw(arg) {
        sent.push(arg.prompt);
        return '{"events":[]}';
    } };
    const scope = { key, label:'甲', context:()=>data, assertActive(){} };
    const models = new Map([[S,{...status,schema:1}]]);
    const value = { groups:[{ id:'trip', title:'行程', fields:[{id:'v',name:'人数',value:'2',type:'number'},...extra] }] };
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
    const get = id=>root.querySelector('[data-testid="'+(id==='automatic'?'linkage-tab-automatic':
        id==='manual'?'linkage-tab-view':'link-'+id)+'"]');
    const click = async id=>{assert.ok(get(id),id);get(id).click();await tick();};
    async function open(completed=false) {
        life?.abort();
        root.replaceChildren();
        life = new AbortController();
        session = await openSession({scope:{...scope,completed},storage,directory,contracts,drafts:new Map(),
            signal:life.signal,changed(){},report(){},confirm:async request=>{
                approvals.push(request);
                if (request.title==='交给酒馆模型') onModelConfirm?.(record);
                return confirm(request);
            },bindServices});
        await session.mount(L,root);
        return session;
    }
    t.after(()=>{life?.abort();win.close();});
    await open();
    if (autostart) {
        await click('start');
        await click('all');
    }
    return {get,click,open,sent,session,ctx,chat,data,approvals,record:()=>record};
}

test('自动预算按实际序列化字符数计量，边界相等可用，拒绝无效上限',()=>{
    const fields=[{owner:S,id:'v',mode:'review',kind:'number',title:'人数',name:'状态',value:'2'}];
    const source={floor:2,reply:'引号"、换行\n及🚄'+'车'.repeat(1200),user:'本人'};
    const {prompt,total}=automaticPlan(source,fields);
    assert.equal(total,prompt.length);
    assert.equal(automaticPlan(source,fields,total).overflow,0);
    assert.equal(automaticPlan(source,fields,total-1).overflow,1);
    for (const limit of [0,999,1000.5,1000001,'2000',Infinity]) assert.throws(()=>automaticPlan(source,fields,limit));
});

test('十万字符原文仅按主动设置的上限拦截，空值授权与旧授权行为不同',()=>{
    const fields=[{owner:S,id:'v',key:'key',mode:'review',kind:'number',title:'人数',name:'状态',value:'2'}];
    const source={floor:2,reply:'长'.repeat(100001)+'尾'};
    const plan=planRequest(source,fields,fields);
    assert.equal(plan.cap,null);
    assert.deepEqual(plan.issues,[]);
    assert.ok(plan.prompt.includes(source.reply));
    assert.deepEqual(planRequest(source,fields,fields,{budget:true,limit:1000000}).issues,[]);
    assert.ok(planRequest(source,fields,fields,{budget:true,limit:0}).issues.length);
    assert.match(planRequest(source,fields,fields,{budget:true,limit:plan.total-1}).issues.join(),/超出上限 1 字符/u);
    assert.equal(automaticPlan(source,fields,null).overflow,0);
    assert.equal(automaticPlan(source,fields,1000000).overflow,0);
    assert.equal(automaticPlan(source,fields).overflow,plan.total-24000);
});

ui('长回复手动核对可按需拦截，取消限制后提示预览和发送保留完整内容',async t=>{
    const {get,click,open,chat,sent}=await setup(t);
    chat[1].mes='长'.repeat(100001)+'尾';
    await open();
    await click('start');
    await click('all');
    assert.equal(get('limit-enabled').checked,false);
    await click('limit-enabled');
    get('limit').value='100000';
    await click('analyze');
    assert.match(get('notice').textContent,/超出上限/u);
    assert.equal(sent.length,0);
    await click('limit-enabled');
    await click('preview');
    const preview=get('prompt').textContent;
    assert.ok(preview.includes(chat[1].mes));
    await click('analyze');
    assert.equal(sent.length,1,get('notice').textContent);
    assert.ok(preview.endsWith(sent[0]) && sent[0].includes(chat[1].mes));
});

function separate(get) {
    const delivery=get('delivery');
    delivery.value='separate';
    delivery.onchange();
}

ui('状态栏快捷授权只确认一次，取消无改动，不含长文本，手动再分析复用授权只确认模型发送',async t=>{
    let accept=false;
    const {get,click,record,sent,approvals}=await setup(t,undefined,{
        autostart:false,confirm:()=>accept,extra:[{id:'memo',name:'长备注',value:'私人'.repeat(60),type:'text'}],
    });
    const original=structuredClone(record());
    assert.ok(get('quick-status'));
    assert.equal(approvals.length,0);
    await click('quick-status');
    assert.equal(approvals.length,1);
    assert.deepEqual(record(),original);
    assert.equal(sent.length,0);
    await click('automatic');
    accept=true;
    await click('enable-status');
    assert.equal(approvals.length,2,get('notice').textContent);
    assert.match(approvals[1].preview,/行程 · 人数/u);
    assert.doesNotMatch(approvals[1].preview,/长备注|私人|出发/u);
    const grant=record().apps[L].analysis;
    assert.equal(grant.delivery,'inline');
    assert.equal(grant.includeUser,false);
    assert.equal(grant.limit,null);
    assert.deepEqual(grant.fields.map(f=>[f.owner,f.title,f.mode]),[[S,'行程 · 人数','auto']]);
    assert.equal(sent.length,0);
    assert.equal(get('enable-status'),null);
    assert.ok(get('start'));
    assert.match(get('current-delivery').textContent,/同次生成/u);
    await click('manual');
    assert.equal(get('quick-status'),null);
    assert.match(get('view-delivery').textContent,/同次生成/u);
    await click('reanalyze');
    assert.equal(approvals.length,3,get('notice').textContent);
    assert.equal(approvals[2].title,'交给酒馆模型');
    assert.equal(sent.length,1);
    assert.doesNotMatch(sent[0],/长备注|私人|出发/u);
});

ui('真实会话默认同次授权，确认预览不含固定预设，手动再分析才单独发出本楼',async t=>{
    const {get,click,record,open,chat,sent,approvals}=await setup(t);
    const config=blank();
    config.presets[0].blocks.unshift({type:'text',role:'system',text:'额外固定设定',enabled:true});
    record().apps['amin.ai']={instance:'instance-ai',enabled:true};
    record().data['amin.ai']={schema:1,version:1,value:config};
    await open();
    await click('automatic');
    await click('start');
    assert.equal(get('delivery').value,'inline');
    await click('auto-status');
    assert.equal(get('field-0').value,'auto');
    assert.equal(record().apps[L].analysis,undefined);
    await click('authorize');
    assert.equal(record().apps[L].analysis?.delivery,'inline',get('notice').textContent);
    assert.equal(record().apps[L].analysis.includeUser,false);
    assert.match(approvals.at(-1).preview,/AMINOS:/u);
    assert.doesNotMatch(approvals.at(-1).preview,/额外固定设定|出发|行程 · 人数=3/u);
    await open();
    assert.equal(sent.length,0);
    await click('reanalyze');
    assert.equal(sent.length,1,get('notice').textContent);
    assert.ok(sent[0].includes(chat[1].mes));
    assert.doesNotMatch(sent[0],/额外固定设定|出发|专用规则正文/u);
    assert.equal(approvals.at(-1).title,'交给酒馆模型');
    assert.ok(get('review'));
});

ui('独立分析新授权默认按连接上下文，保存明确空值，打开后仍不另设字符限制',async t=>{
    const {get,click,record,open,chat,sent,approvals}=await setup(t);
    await click('automatic');
    await click('start');
    await click('all');
    separate(get);
    assert.equal(get('auto-limit-enabled').checked,false);
    assert.equal(get('auto-limit').disabled,true);
    assert.match(get('auto-estimate').textContent,/按连接上下文/u);
    await click('authorize');
    assert.equal(record().apps[L].analysis.limit,null);
    assert.match(approvals.at(-1).preview,/按连接上下文/u);
    chat[1].mes='长'.repeat(100001)+'尾';
    await (await open(true)).afterReply();
    assert.equal(sent.length,1,get('notice').textContent);
    assert.ok(sent[0].includes(chat[1].mes));
    await click('automatic');
    assert.match(get('auto-current').textContent,/按连接上下文/u);
    await click('start');
    assert.equal(get('auto-limit-enabled').checked,false);
});

ui('既有数值授权重开和修改后保存仍保留上限，输入 0 不会取消限制',async t=>{
    const {get,click,record,open}=await setup(t);
    await click('automatic');
    await click('start');
    await click('all');
    separate(get);
    await click('auto-limit-enabled');
    get('auto-limit').value='78000';
    await click('authorize');
    delete record().apps[L].analysis.delivery;
    await open();
    await click('automatic');
    assert.match(get('auto-current').textContent,/78000 字符/u);
    await click('start');
    assert.equal(get('auto-limit-enabled').checked,true);
    assert.equal(get('delivery').value,'separate');
    assert.equal(get('auto-limit').disabled,false);
    assert.equal(get('auto-limit').value,'78000');
    get('auto-limit').value='0';
    await click('authorize');
    assert.equal(record().apps[L].analysis.limit,78000);
    assert.match(get('notice').textContent,/1000 到 1000000/u);
    get('auto-limit').value='78000';
    await click('input');
    await click('authorize');
    assert.equal(record().apps[L].analysis.includeUser,true);
    assert.equal(record().apps[L].analysis.limit,78000);
    await click('start');
    await click('auto-limit-enabled');
    await click('authorize');
    assert.equal(record().apps[L].analysis.limit,null);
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
    separate(get);
    const estimate=()=>Number(/试算 (\d+) /u.exec(get('auto-estimate').textContent)[1]);
    const without=estimate();
    await click('input');
    const total=estimate();
    assert.ok(total>without);
    await click('auto-limit-enabled');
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

ui('静态预设和角色标记计入试算与实际发送，授权可核对但规则不留正文，超一字符整次跳过',async t=>{
    const {get,click,sent,record,open,chat,approvals}=await setup(t);
    const config=blank(), text='固定提示🚄\n仅作测试';
    config.presets[0].blocks.unshift(
        {type:'text',role:'system',text,enabled:true},
        {type:'books',role:'user',text:'',enabled:true},
        {type:'text',role:'system',text:'未启用内容',enabled:false});
    record().apps['amin.ai']={instance:'instance-ai',enabled:true};
    record().data['amin.ai']={schema:1,version:1,value:config};
    chat[1].mes='车'.repeat(1800);
    await open();
    await click('automatic');
    await click('start');
    await click('all');
    separate(get);
    const prefix='[system]\n'+text+'\n\n[user]\n';
    const total=Number(/试算 (\d+) /u.exec(get('auto-estimate').textContent)[1]);
    assert.ok(get('auto-estimate').textContent.includes('固定预设 '+prefix.length+' 字符'));
    await click('auto-limit-enabled');
    get('auto-limit').value=String(total);
    await click('authorize');
    const preview=approvals.at(-1).preview;
    assert.ok(preview.includes(prefix));
    assert.match(preview,/已略过 世界书/);
    assert.doesNotMatch(preview,/未启用内容/);
    assert.doesNotMatch(JSON.stringify(record().apps[L].analysis),/固定提示/);
    await (await open(true)).afterReply();
    assert.equal(sent.length,1,get('notice').textContent);
    assert.ok(sent[0].startsWith(prefix));
    assert.equal(sent[0].length,total);
    chat[1].mes+='站';
    await (await open(true)).afterReply();
    assert.equal(sent.length,1);
    assert.match(get('notice').textContent,/含预设.*超出 1 字符.*未向模型发送/);
});

ui('旧自动授权无上限时界面提示按 24000 字符执行，超过保守上限不外发',async t=>{
    const {get,click,sent,record,open,chat}=await setup(t);
    await click('automatic');
    await click('start');
    await click('all');
    separate(get);
    await click('authorize');
    delete record().apps[L].analysis.limit;
    chat[1].mes='长'.repeat(24000);
    const session=await open(true);
    await session.afterReply();
    assert.equal(sent.length,0);
    assert.match(get('notice').textContent,/24000 字符/u);
    await click('automatic');
    assert.match(get('auto-current').textContent,/旧授权.*24000/u);
    await click('start');
    assert.equal(get('auto-limit-enabled').checked,true);
    assert.equal(get('auto-limit').value,'24000');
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
