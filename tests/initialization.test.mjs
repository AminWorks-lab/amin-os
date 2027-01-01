import test from 'node:test';
import assert from 'node:assert/strict';
import { mountGeneration, parseGeneration } from '../apps/linkage/generation.js';
import { transaction } from '../services/progress/batch.js';

const models = new Map();
for (const name of ['scene','journal','characters','relationships','inventory','map','information','organizations']) {
    models.set('amin.'+name,await import('../apps/'+name+'/model.js'));
}
const owners = Array.from(models,([id,m])=>({id,name:id,generation:m.generationSpec(m.empty())}));
const items = owners.map(o=>({owner:o.id,data:o.generation.example}));

function fixture(realBatch=false) {
    const doc = {createElement:tagName=>({
        ownerDocument:doc,tagName,dataset:{},children:[],
        append(node){this.children.push(node);node.parent=this;},
        replaceChildren(){this.children=[];},
        remove(){this.parent.children.splice(this.parent.children.indexOf(this),1);},
        *all(){yield this;for(const node of this.children)yield*node.all();},
    })};
    const root=doc.createElement('main');
    const abort=new AbortController();
    const state={
        prompts:[], writes:[], notes:[], accept:true, items:items.slice(0,1),
        timeline:[{floor:1,candidate:'first',revision:'rev1',name:'站长',text:'站台',isUser:false}],
        card:'手表', persona:'列车长',lookups:[],
    };
    const tx=realBatch ? transaction({
        source:'amin.linkage',list:owners,prefs:()=>({}),assertActive(){},caller:abort.signal,
        frame:{
            entries:new Map([...models].map(([id,model])=>[id,{model,value:model.empty()}])),
            check(){},verify(){},head:0,key:'story',receipts:new Map(),
            async submit(task){
                state.duringConfirmation?.();
                if(state.accept)await task.verifySources();
                state.writes.push(task);
                return state.accept;
            },
        },
    }) : {
        owners:[...owners,{id:'other',generation:null}],assertActive(){},verify(){},
        async commit(commands,title,{verify}) {
            state.duringConfirmation?.();
            await verify();
            state.writes.push({commands,title});
            return state.accept;
        },
    };
    const ctx={
        assertActive(){},batch:{open:()=>tx},
        references:{
            available:()=>true,
            pick:async()=>({
                items:[{title:'乙',text:'仅供一次参考'}],
                assertActive(){},
                async verify(){if(state.revoked)throw Object.assign(Error(),{code:'EXPIRED'});},
            }),
        },
        host:{
            timeline:()=>structuredClone(state.timeline),
            listSources:async (kind,ids)=>{
                state.lookups.push([kind,ids]);
                return [{kind,title:'卡',id:kind+'-id',text:kind==='persona'?state.persona:state.card}];
            },
            async generate(prompt,options) {
                options.assertActive();
                await options.verify();
                state.prompts.push(prompt);
                state.afterSend?.();
                return JSON.stringify({items:state.items});
            },
        },
    };
    mountGeneration(root,{ctx,signal:abort.signal,notice:message=>state.notes.push(message)});
    const get=id=>[...root.all()].find(n=>n.dataset.testid==='init-'+id);
    const click=id=>get(id).onclick();
    const check=id=>{get(id).checked=true;};
    return {state,get,click,check,abort,root,tx};
}

test('preview does not generate, keeps explicit selection private and accounts for every character',async()=>{
    const {click,check,get,state}=fixture();
    await click('open');
    check('amin.scene');
    check('chat');
    get('instruction').value='家中\n"你好"';
    await click('character');
    await click('persona');
    await click('references');
    await click('preview');
    assert.doesNotMatch(get('prompt').value,/手表|列车长/);
    check('persona-0');
    await click('preview');
    const prompt=get('prompt').value;
    assert.match(prompt,/用户人设/);
    assert.match(prompt,/列车长/);
    assert.match(prompt,/仅供一次参考/);
    assert.doesNotMatch(prompt,/手表|persona-id/);
    assert.equal(state.prompts.length,0);
    const detail=get('budget').textContent;
    assert.ok(detail.includes(prompt.length+' / 80000'));
    assert.equal(detail.split('\n')[1].split(' · ').reduce((n,part)=>n+Number(part.split(' ')[1]),0),prompt.length);
    assert.deepEqual(state.lookups.at(-1),['persona',['persona-id']]);
    await click('generate');
    assert.deepEqual(state.prompts,[prompt]);
});

test('oversize preview keeps full text with advice and refuses generation until reduced',async()=>{
    const {click,check,get,state}=fixture();
    await click('open');
    check('amin.scene');
    get('instruction').value='长'.repeat(80000)+'最后';
    await click('preview');
    assert.match(get('budget').textContent,/超出.*分批/);
    assert.match(get('prompt').value,/最后/);
    await click('generate');
    assert.equal(state.prompts.length,0);
    get('instruction').value='精简';
    await click('generate');
    assert.equal(state.prompts.length,1);
});

test('paste through real batch rejects unknown owners, keeps edits on cancellation and never sends',async()=>{
    const {click,check,get,state}=fixture(true);
    await click('open');
    check('amin.scene');
    get('json').value=JSON.stringify({items:[items[1]]});
    await click('import');
    assert.equal(get('commit'),undefined);
    get('json').value=JSON.stringify({items:[items[0]]});
    await click('import');
    get('edit-0-name').value='东门';
    state.accept=false;
    await click('commit');
    state.accept=true;
    await click('commit');
    assert.deepEqual(state.writes[0].values,state.writes[1].values);
    assert.equal(state.writes[1].values['amin.scene'].places.at(-1).name,'东门');
    assert.deepEqual(state.prompts,[]);
});

test('a persona edited during final authorization prevents writes from pasted results',async()=>{
    const {click,check,get,state}=fixture(true);
    await click('open');
    check('amin.scene');
    await click('persona');
    check('persona-0');
    get('json').value=JSON.stringify({items:[items[0]]});
    await click('import');
    state.duringConfirmation=()=>{state.persona='检票员';};
    await click('commit');
    assert.deepEqual(state.writes,[]);
    assert.ok(get('open'));
});

test('real batch accepts two new people together with scene, rejects a duplicate without partial writes',async()=>{
    const {click,check,get,state}=fixture(true);
    await click('open');
    check('amin.scene');
    check('amin.characters');
    get('instruction').value='两人在场';
    state.items=[items[0],items[2],items[2]];
    await click('generate');
    await click('commit');
    assert.equal(state.writes.length,0);
    assert.ok(get('commit'));
    get('edit-2-name').value='晓明';
    await click('commit');
    assert.equal(state.writes.length,1,state.notes.join(' '));
    const [{values,label}]=state.writes;
    assert.equal(label,'联合初始化');
    assert.equal(values['amin.characters'].people.length,2);
    assert.equal(values['amin.scene'].places.length,models.get('amin.scene').empty().places.length+1);
});

test('real batch validates all eight owner models in one submit',async()=>{
    const {click,check,state}=fixture(true);
    await click('open');
    for(const o of owners)check(o.id);
    check('chat');
    state.items=items;
    await click('generate');
    await click('commit');
    assert.equal(state.writes.length,1,state.notes.join(' '));
    assert.deepEqual(Object.keys(state.writes[0].values),owners.map(o=>o.id));
});

test('all eight applications accept reviewed example drafts with local IDs and selected source',async()=>{
    const {click,check,get,state}=fixture();
    await click('open');
    assert.equal(get('other'),undefined);
    for(const o of owners)check(o.id);
    check('chat');
    state.items=items;
    await click('generate');
    assert.equal(state.writes.length,0);
    assert.doesNotMatch(state.prompts[0],/first|rev1/);
    get('edit-0-name').value='北站';
    await click('commit');
    assert.equal(state.writes.length,1);
    const [{commands,title}]=state.writes;
    assert.equal(title,'联合初始化');
    assert.equal(commands.length,8);
    assert.equal(new Set(commands.map(c=>c.arg.id)).size,8);
    assert.equal(commands[0].arg.data.name,'北站');
    for(const {owner,method,arg} of commands) {
        assert.equal(method,'applyGeneration');
        assert.deepEqual(arg.source,[{floor:1,candidate:'first',revision:'rev1'}]);
        const model=models.get(owner);
        const before=model.empty();
        const next=model.applyGeneration(before,arg.data,arg);
        assert.notDeepEqual(next,before);
        assert.deepEqual(before,model.empty());
        model.validate(next);
    }
});

test('inputs opt in, draft deselection, commit cancellation and retry retain IDs',async()=>{
    const {state,get,click,check}=fixture();
    await click('open');
    check('amin.scene');
    check('amin.journal');
    get('instruction').value='城市';
    await click('generate');
    assert.equal(state.prompts.length,0);
    get('amin.journal').checked=false;
    await click('character');
    state.items=[items[0],items[0]];
    await click('generate');
    assert.doesNotMatch(state.prompts[0],/站长".*站台".*isUser|手表|amin.journal|rev1/);
    get('keep-0').checked=false;
    state.accept=false;
    await click('commit');
    assert.equal(state.writes[0].commands.length,1);
    assert.deepEqual(state.writes[0].commands[0].arg.source,[]);
    state.accept=true;
    await click('commit');
    assert.deepEqual(state.writes[0],state.writes[1]);
    assert.equal(state.prompts.length,1);
});

test('candidate switch while generating or source change during review discards draft',async()=>{
    const {state,click,check,get,root}=fixture();
    await click('open');
    check('amin.scene');
    check('chat');
    state.afterSend=()=>{state.timeline[0].candidate='second';};
    await click('generate');
    assert.ok(get('open'));
    assert.equal(get('commit'),undefined);
    await click('open');
    check('amin.scene');
    await click('character');
    check('character-0');
    await click('generate');
    assert.match(state.prompts.at(-1),/手表/);
    state.card='袖扣';
    await click('commit');
    assert.ok(get('open'));
    assert.equal(state.writes.length,0);
});

test('app references must be picked again after a generation and remain valid through review',async()=>{
    const {state,click,check,get}=fixture();
    await click('open');
    check('amin.scene');
    await click('references');
    await click('generate');
    assert.match(state.prompts[0],/仅供一次参考/);
    await click('back');
    await click('generate');
    assert.equal(state.prompts.length,1);
    await click('references');
    await click('generate');
    state.revoked=true;
    await click('commit');
    assert.ok(get('open'));
    assert.equal(state.writes.length,0);
});

test('close during the model call prevents late review or write',async()=>{
    const {state,click,check,abort,root}=fixture();
    await click('open');
    check('amin.scene');
    check('chat');
    state.afterSend=()=>abort.abort();
    await click('generate');
    assert.equal(root.children.length,0);
    assert.deepEqual(state.writes,[]);
    assert.deepEqual(state.notes,[]);
});

test('reject unsolicited owners, commands, IDs, surplus fields, broken JSON and oversize batches',()=>{
    for(const item of [items[1],{...items[0],method:'delete'}, {...items[0],id:'foreign'},
        {...items[0],data:{...items[0].data,mode:'update'}}]){
        assert.throws(()=>parseGeneration(JSON.stringify({items:[item]}),owners.slice(0,1)));
    }
    assert.throws(()=>parseGeneration('{"items":[',owners));
    assert.throws(()=>parseGeneration(JSON.stringify({items:Array(21).fill(items[0])}),owners));
    assert.deepEqual(parseGeneration('```json\n{"items":[]}\n```',owners),[]);
});
