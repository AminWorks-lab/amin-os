import test from 'node:test';
import assert from 'node:assert/strict';
import { mount } from './scene-harness.mjs';
import { mountEditor } from '../apps/status/index.js';

function sample(value = '12') {
    return { groups: [
        { id:'a', title:'甲', fields:[{ id:'n', name:'余额', type:'number', value },
            { id:'b', name:'请假', type:'boolean', value:false }] },
        { id:'c', title:'乙', fields:[{ id:'d', name:'行李', type:'list', value:['车票'] }] },
    ] };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup({ prefs = {}, ...options } = {}) {
    const app = mount('status', (root, context) => {
        const doc = root.ownerDocument, create = doc.createElement;
        doc.createElement = tag => Object.assign(create(tag), {
            focus() {}, select() {},
            querySelector(selector) {
                if (selector === '[data-testid="' + this.dataset.testid + '"]') return this;
                for (const child of this.children) {
                    const match = child.querySelector(selector);
                    if (match) return match;
                }
            },
        });
        return mountEditor(root, context);
    }, sample(), {
        preferences: { read: () => ({value:prefs,version:0}), async write(next,version) {
            prefs = next;
            return {version:version+1};
        } },
        ...options,
    });
    return { ...app, prefs: () => prefs, press: async id => { await app.click(id); await tick(); } };
}

test('逐楼查看按需加载，乱序返回不串楼，失效清屏，保留未保存输入', async () => {
    for (const readOnly of [true,false]) {
        let lists = 0, stale = false;
        const older = Promise.withResolvers();
        const app = setup({readOnly, floor:{index:2}, floorRecords:{
            list() { lists++; return [0,2,3].map(index => ({index,key:'k'+index,label:'记录'+index})); },
            async read(key) {
                if (key === 'k0') return older.promise;
                return { value: key === 'k2' ? null : sample('300'), verify() { if (stale) throw Error('已过期'); } };
            },
        }});
        if (!readOnly) app.fill('value-0-0','90');
        const changes = app.changes.length;
        const panel = app.el('floor-records');
        assert.equal(lists,0);
        panel.open = true;
        await panel.ontoggle();
        assert.equal(app.el('record-label').textContent,'记录2');
        assert.match(app.el('record-body').children[0].textContent,/还没有/u);
        const pending = app.click('record-previous');
        await app.press('record-latest');
        older.resolve({value:sample('1'),verify() {}});
        await pending;
        assert.equal(app.el('record-label').textContent,'记录3');
        assert.match(app.el('record-body').children[0].children[1].textContent,/300/u);
        stale = true;
        await app.press('record-previous');
        assert.equal(app.el('record-body').children.length,0);
        assert.match(app.el('record-label').textContent,/重新核对/u);
        await app.press('record-reload');
        assert.equal(lists,2);
        assert.equal(app.changes.length,changes);
        assert.equal(app.value.groups[0].fields[0].value,readOnly?'12':'90');
    }
});

test('复制分组产生新标识，更新模板只取已存值且权限不随副本扩散', async () => {
    const app = setup({prefs:{locked:['n'],remind:['b'],templates:[{name:'常用',data:sample('9')}]}});
    await app.press('duplicate-group-0');
    const copy = app.value.groups[1];
    assert.notEqual(copy.id,'a');
    assert.notEqual(copy.fields[0].id,'n');
    assert.notEqual(copy.fields[1].id,'b');
    app.fill('value-1-0','300');
    assert.equal(app.value.groups[0].fields[0].value,'12');
    await app.press('open-templates');
    assert.equal(app.el('templates').open,true);
    await app.press('template-update');
    assert.deepEqual(app.prefs().templates[0].data,sample());
    assert.deepEqual(app.prefs().locked,['n']);
    assert.deepEqual(app.prefs().remind,['b']);
});

test('复制角色规则默认停用，切换角色、近三条和按组选择只在明确预览时组装', async () => {
    let reads = 0;
    const app = setup({prefs:{locked:['b'],rules:[{role:'甲',title:'出行',mode:'both',enabled:true,body:'检查{{char}}的余额'}]},
        floor:{index:5},host:{recent(limit,end){
            reads++;
            assert.equal(end,5);
            return ['排除','第一条','第二条','最后一条'].map(text=>({text,name:'姓名'}));
        }}});
    await app.press('rule-copy-0');
    assert.equal(app.el('rule-enabled').checked,false);
    app.fill('rule-role','乙');
    await app.press('rule-save');
    app.fill('rule-filter','2');
    assert.equal(app.el('rule-copy-0'),undefined);
    assert.ok(app.el('rule-copy-1'));
    await app.press('open-assistant');
    app.fill('role-pick','0');
    assert.equal(reads,0);
    await app.press('recent-last-3');
    await app.press('source-group-0');
    assert.equal(app.el('source-1').checked,false);
    await app.press('prompt');
    assert.match(app.el('prompt-text').value,/检查甲的余额.*第一条.*最后一条/su);
    assert.doesNotMatch(app.el('prompt-text').value,/排除|请假|行李/u);
    app.fill('role-pick','1');
    assert.equal(app.el('prompt-text'),undefined);
    await app.press('prompt');
    assert.doesNotMatch(app.el('prompt-text').value,/检查甲|检查乙/u);
});

test('批量选建议排除改型，手改的值先校验再核对，确认期间修改拒绝应用', async () => {
    for (const alter of [true,false]) {
        const app = setup({host:{generate:async()=>JSON.stringify({edits:[
            {index:1,type:'number',value:'11',reason:'车资'},
            {index:2,type:'text',value:'未定',reason:'待核对'},
            {index:3,type:'list',value:['车票','雨伞'],reason:'添加'},
        ]})},confirm:async({preview})=>{
            assert.match(preview,/10.*雨伞/su);
            if (alter) app.fill('suggested-value-0','5');
            return true;
        }});
        app.fill('instructions','核对');
        app.fill('allow-type',true);
        await app.press('all');
        await app.press('generate');
        await app.press('suggestions-all');
        assert.equal(app.el('suggestion-1').checked,false);
        app.fill('suggested-value-0','错误值');
        await app.press('apply');
        assert.match(app.notices.at(-1).s,/整数或小数/u);
        app.fill('suggested-value-0','10');
        await app.press('apply');
        assert.equal(app.value.groups[0].fields[0].value,alter?'12':'10');
        assert.equal(app.value.groups[0].fields[1].type,'boolean');
        assert.equal(app.changes.length,alter?0:1);
    }
});
