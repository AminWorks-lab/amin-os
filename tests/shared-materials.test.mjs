import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './information-harness.mjs';
import { controls } from '../apps/information/controls.js';
import { sourcePicker } from '../ui/source-picker.js';

// Use the real editor controls (including their busy/expired guards), with no
// chat session, storage, network, or model.
function fixture(){
    const books=Array.from({length:10},(_,i)=>({key:'book'+i,name:'手册'+i}));
    const items=new Map(books.map((book,i)=>[book.key,Array.from({length:i?2:36},(_,j)=>({
        id:i+'-'+j,source:book.name,title:'条目'+j,text:j===35?'仅此一条':'ＡＢＣ '+j,
    }))]));
    const f={books,items,reads:[],cards:[{id:'p',title:'同名',source:'东岸',text:'船长'},
        {id:'q',title:'同名',source:'西岸',text:'水手'}],
        recent:Array.from({length:6},(_,i)=>({name:i%2?'乙':'甲',text:'发言'+i}))};
    const host={
        async listSourceBooks(){f.reads.push('目录');return books;},
        async listSources(kind,ids,key){
            f.reads.push(kind);
            if(f.failed)throw Error('暂时不可用');
            if(f.wait)await f.wait;
            const rows=kind==='character'?f.cards:key?items.get(key):[...items.values()].flat();
            return structuredClone(rows.filter(item=>!ids||ids.includes(item.id)));
        },
        recent(limit,end){
            assert.equal(limit,20);assert.equal(end,4);
            f.reads.push('近文');
            return f.recent;
        },
    };
    const harness=setup('information',(root,opts)=>{
        const ui=controls(root,opts,()=>{
            f.picker.render(ui.page);
            f.batch.render(ui.page);
        });
        f.picker=sourcePicker(host,ui);
        f.batch=f.picker.materials({signal:opts.signal,floor:{index:4}});
        ui.draw();
        f.redraw=ui.draw;
        return ui.stop;
    },{});
    return Object.assign(f,harness);
}

test('世界书 · 仅批选当前筛选且包含未展开项，跨书保留，清除当前结果不影响另一书',async()=>{
    const f=fixture();
    assert.deepEqual(f.reads,[]);
    await f.click('load-world');
    f.set('book-search','手册0');
    assert.equal(f.get('book-open-1'),undefined);
    await f.click('book-open-0');
    f.set('book-filter','abc');
    assert.match(f.get('book-all').textContent,/35.*含未展开/);
    assert.equal(f.get('book-pick-34'),undefined);
    await f.click('book-all');
    assert.equal(f.get('book-search').value,'手册0');
    assert.equal(f.get('book-filter').value,'abc');
    assert.equal(f.get('books-review').open,false);
    assert.equal(f.picker.capture().bookEntries.length,35);
    await f.click('books-more');
    assert.equal(f.get('book-pick-34').checked,true);
    f.set('book-search','');
    await f.click('book-open-1');
    await f.click('book-all');
    const prior=f.picker.capture();
    assert.equal(prior.bookEntries.length,37);
    f.set('book-filter','条目1');
    await f.click('book-unpick');
    assert.throws(prior.assertActive,/已变化/);
    const next=f.picker.capture();
    assert.equal(next.bookEntries.length,36);
    assert.equal(next.bookEntries.at(-1).source,'手册1');
    assert.doesNotMatch(next.bookText,/仅此一条/);
    assert.deepEqual(f.reads,['目录','world','world']);
    await next.verify();
    assert.deepEqual(f.errors,[]);
    assert.deepEqual(f.snapshots,[]);
});

test('世界书 · 读取失败不动选择，重读后不自动替换改过的条目，按项清理再选',async()=>{
    const f=fixture();
    await f.click('load-world');await f.click('book-open-1');await f.click('book-all');
    const before=f.picker.capture();
    f.failed=true;
    await f.click('book-refresh');
    assert.match(f.errors.at(-1),/暂时不可用/);
    before.assertActive();
    f.failed=false;
    f.items.get('book1')[1].text='更新后的正文';
    await f.click('book-refresh');
    assert.doesNotMatch(f.picker.capture().bookText,/更新后的正文/);
    await assert.rejects(before.verify(),/已变化/);
    await f.click('book-unpick-changed');
    assert.equal(f.picker.capture().bookEntries.length,1);
    await f.click('book-all');
    assert.match(f.picker.capture().bookText,/更新后的正文/);
    await f.picker.capture().verify();
});

test('联合取材 · 原卡和近文分别过滤，重绘后记住收起状态，取消只作用于匹配项',async()=>{
    const f=fixture();
    await f.click('bulk-load-character');
    f.set('bulk-filter-character','西岸');
    await f.click('bulk-all-character');
    const details=f.get('bulk-list-character');
    details.open=false;details.ontoggle();
    await f.click('bulk-load-recent');
    assert.equal(f.get('bulk-list-character').open,false);
    assert.equal(f.get('bulk-filter-character').value,'西岸');
    assert.equal(f.get('bulk-character-1').checked,true);
    await f.click('bulk-last-three');
    f.set('bulk-filter-recent','甲');
    assert.equal(f.get('bulk-last-three').hidden,true);
    await f.click('bulk-all-recent');
    const pick=()=>f.batch.capture().items.map(item=>item.text);
    assert.deepEqual(pick(),['水手','发言0','发言2','发言3','发言4','发言5']);
    await f.click('bulk-none-recent');
    assert.deepEqual(pick(),['水手','发言3','发言5']);
    assert.deepEqual(f.reads,['character','近文']);
    await f.batch.capture().verify();
    assert.deepEqual(f.errors,[]);
});

test('联合取材 · 重读保留未变化原件，原卡重排按身份匹配，发言变化不重用旧位置',async()=>{
    const f=fixture();
    await f.click('bulk-load-character');await f.click('bulk-all-character');
    await f.click('bulk-load-recent');await f.click('bulk-last-three');
    f.cards.reverse();
    f.cards[0].text='新的水手';
    await f.click('bulk-load-character');
    await f.click('bulk-load-recent');
    assert.equal(f.get('bulk-character-0').checked,false);
    assert.equal(f.get('bulk-character-1').checked,true);
    assert.equal(f.batch.capture().items.length,4);
    f.recent[0].text='前文变化';
    await f.click('bulk-load-recent');
    assert.deepEqual(f.batch.capture().items.map(row=>row.text),['船长']);
    const gate=Promise.withResolvers();
    f.wait=gate.promise;
    const loading=f.click('bulk-load-character');
    const tick=f.get('bulk-character-1');
    tick.checked=false;tick.onchange();
    gate.resolve();
    await loading;
    assert.match(f.errors.at(-1),/已变化/);
    assert.deepEqual(f.batch.capture().items,[]);
});
