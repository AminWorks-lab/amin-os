import test from 'node:test';
import assert from 'node:assert/strict';
import { deferred, fixture } from './characters-dom.mjs';
import { mountWorkspace } from '../ui/progress.js';
import { mountEditor as journal } from '../apps/journal/index.js';
import { empty, record, exportFile } from '../apps/journal/model.js';
import { mountEditor as inventory } from '../apps/inventory/index.js';
import { empty as bag, transact } from '../apps/inventory/model.js';

async function excerpt(options = {}) {
    const ui = fixture('journal', journal, empty(), {host: {}, ...options});
    const raw = exportFile({...empty(), records: [
        {...record('t', 'task', '带路'), body:'带她去村庄', reward:'金币', time:'入夜', share:true, tool:true},
        {...record('c', 'clue', '井盖'), taskId:'t'},
        {...record('e', 'hook', '井边人'), body:'回头看', at:3, analysis:true},
    ]});
    await ui.click('tab-files');
    ui.fill('file-text', raw);
    ui.fill('prior-work', '上卷');
    await ui.click('prior-preview');
    return ui;
}

test('按原文次序批量选取前作，仅保留背景及出处', async () => {
    const ui = await excerpt();
    await ui.click('prior-add');
    assert.match(ui.last(), /至少勾选/u);
    ui.fill('prior-row-2', true);
    ui.fill('prior-row-0', true);
    await ui.click('prior-add');
    assert.equal(ui.changes.length, 1);
    assert.deepEqual(ui.value.records.map(({id,...rest})=>rest), [
        {...record(undefined,'prior','带路'),work:'上卷',time:'入夜',body:'带她去村庄'},
        {...record(undefined,'prior','井边人'),work:'上卷',body:'回头看'},
    ].map(({id,...rest})=>rest));
    assert.equal(ui.get('work').value, '上卷');
});

test('前作预览失效、取消或换候选时不追加，整包入口保留关联', async () => {
    const ui = await excerpt();
    const old = ui.get('prior-add');
    ui.fill('prior-row-0', true);
    ui.fill('file-text', '{"format":"amin.journal.v2","records":[]}');
    assert.equal(ui.find('prior-row-0'), undefined);
    await old.onclick();
    assert.equal(ui.changes.length, 0);
    for (const action of ['abort','cancel','work']) {
        const wait = deferred();
        const panel = await excerpt({confirm:()=>wait.promise});
        panel.fill('prior-row-0',true);
        const result=panel.click('prior-add');
        if (action==='abort') panel.controller.abort();
        if (action==='work') panel.fill('prior-work','别的故事');
        wait.resolve(action!=='cancel');
        await result;
        assert.equal(panel.changes.length,0);
    }
    const all=await excerpt();
    await all.click('import');
    const [task,clue,hook]=all.value.records;
    assert.equal(task.kind,'task');
    assert.equal(clue.taskId,task.id);
    assert.equal(hook.at,3);
});

function useItem(mode) {
    let saved=transact(bag(), {type:'add', id:'pass', data:{
        owner:'甲', name:'票', quantity:2, mode:'consume', charges:0, condition:'', damage:'',
        slot:'', layer:'', appearance:'', action:'出示车票',
    }});
    let input='原文', writes=0, saves=0, offline=mode==='offline';
    const view={
        read:()=>({saved, names:[], pins:[], versions:[], head:0, own:true}),
        keep:()=>{}, check:()=>{},
        async run({value}) {
            if (mode==='fail') return false;
            saved=value;
            saves++;
            if (mode==='edited') input='手动修改';
            if (mode==='abort') ui.controller.abort();
            return true;
        },
    };
    const host={
        input:()=>({value:input,token:input}),
        setInput(next,token) {
            assert.equal(saves,1);
            assert.equal(token,input);
            if (offline) throw Error('输入框不可用');
            input=next;
            writes++;
        },
    };
    const ui=fixture('inventory', (root,options)=>mountWorkspace(root,{...options,view,host,mountEditor:inventory}),null);
    ui.fill('item-0-append',true);
    return {...ui, saved:()=>saved, input:()=>input, writes:()=>writes, reconnect:()=>{offline=false;}};
}

test('勾选使用后追加，一次预览授权，平台保存重绘之后才写入并可跳过重复', async()=>{
    const ui=useItem();
    await ui.click('item-0-use');
    assert.equal(ui.confirmations.length,1);
    assert.match(ui.confirmations[0].description,/追加到聊天输入框/u);
    assert.equal(ui.confirmations[0].preview,'出示车票');
    assert.equal(ui.input(),'原文\n出示车票');
    await ui.click('append-1');
    assert.equal(ui.writes(),1);
    assert.equal(ui.saved().items[0].quantity,1);
});

test('保存未成、切聊天或输入变动时不写，写失败可从流水重试且不重复扣库存',async()=>{
    for(const mode of ['fail','abort','edited','offline']) {
        const ui=useItem(mode);
        await ui.click('item-0-use');
        assert.equal(ui.writes(),0);
        assert.equal(ui.saved().items[0].quantity,mode==='fail'?2:1);
        assert.equal(ui.input(),mode==='edited'?'手动修改':'原文');
        if(mode==='offline') {
            ui.reconnect();
            await ui.click('append-1');
            assert.equal(ui.writes(),1);
            assert.equal(ui.saved().items[0].quantity,1);
        }
    }
});
