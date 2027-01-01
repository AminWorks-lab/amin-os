import test from 'node:test';
import assert from 'node:assert/strict';
import { mountGeneration, parseGeneration } from '../apps/linkage/generation.js';
import { transaction } from '../services/progress/batch.js';
import { createProgress } from '../services/progress/index.js';
import { timeline } from '../host/selection.js';

const models = new Map();
for (const name of ['scene','journal','characters','relationships','inventory','map','information','organizations']) {
    models.set('amin.'+name,await import('../apps/'+name+'/model.js'));
}
const owners = Array.from(models,([id,m])=>({id,name:id,generation:m.generationSpec(m.empty())}));
const items = owners.map(o=>({owner:o.id,data:o.generation.example}));

function fixture(realBatch=false, initial={}, prefs=()=>({})) {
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
        source:'amin.linkage',list:owners,prefs,assertActive(){},caller:abort.signal,
        frame:{
            entries:new Map([...models].map(([id,model])=>[id,{model,value:initial[id]??model.empty()}])),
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
                items:state.references ?? [{title:'乙',text:'仅供一次参考'}],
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

const characters = 'amin.characters', scene = 'amin.scene', journal = 'amin.journal', inventory = 'amin.inventory';
const personDraft = name => ({owner:characters,data:{name}});
const itemDraft = owner => ({owner:inventory,data:{owner,name:'票',quantity:'1'}});
const change = (owner,id,before,after,mode='fill') => ({
    owner,method:'applyGeneration',arg:{id,mode,before,after,source:[]},
});

test('journal fields displace only their own composite reference, maintain exact budgets and recheck the grant',async()=>{
    const model=models.get(journal), v=model.empty();
    v.records=['private-a','private-b'].map((id,i)=>({
        ...model.record(id,'task','同行'),body:i?'另一个同名任务':'等车票',analysis:true,deadline:i?'明天':'未附加的期限',
    }));
    const {click,check,get,state}=fixture(true,{[journal]:v});
    state.references=model.references(v,{},'analysis').map(({id,title,text})=>({
        owner:journal,ref:id,title:journal+' · '+title,text,
    }));
    state.references.push({...state.references[1]});
    await click('open');
    check(journal);
    check('chat');
    get('mode').value='update';
    get('mode').onchange();
    await click('references');
    await click('preview');
    assert.match(get('prompt').value,/未附加的期限/);
    check('field-F1');
    await click('preview');
    const prompt=get('prompt').value, budget=get('budget').textContent;
    assert.equal(prompt.split('等车票').length,2);
    assert.equal(prompt.split('另一个同名任务').length,2);
    assert.doesNotMatch(prompt,/private-[ab]|未附加的期限|同一剧情档案/);
    assert.match(budget,/同一剧情档案/);
    assert.match(budget,/同一参考已提供/);
    assert.equal(budget.split('\n')[1].split(' · ').reduce((n,p)=>n+Number(p.split(' ')[1]),0),prompt.length);
    state.items=[{owner:journal,field:'F1',value:'已到站'}];
    await click('generate');
    assert.deepEqual(state.prompts,[prompt]);
    assert.match(get('omitted').textContent,/同一剧情档案/);
    state.duringConfirmation=()=>{state.revoked=true;};
    await click('commit');
    assert.deepEqual(state.writes,[]);
    assert.ok(get('open'));
});

test('identical titled field is not independent evidence, changing selection restores the reference',async()=>{
    const p={...models.get(characters).person('private-id','阿城'),age:'约八十岁'};
    const {click,check,get,state,tx}=fixture(true,{[characters]:{people:[p]}});
    const field=tx.owners.find(o=>o.id===characters).targets.find(t=>t.id==='age:private-id');
    state.references=[{owner:characters,ref:'private-id',title:characters+' · '+field.title,text:p.age}];
    await click('open');
    check(characters);
    get('mode').value='update';
    get('mode').onchange();
    check('field-F1');
    await click('references');
    await click('preview');
    assert.match(get('budget').textContent,/应用参考 0/);
    assert.match(get('budget').textContent,/标题和正文与字段相同/);
    await click('generate');
    assert.match(get('status').textContent,/独立的建档依据/);
    assert.equal(state.prompts.length,0);
    get('field-F1').checked=false;
    await click('preview');
    assert.doesNotMatch(get('budget').textContent,/未另附/);
    assert.match(get('prompt').value,/约八十岁/);
    check('field-F1');
    state.revoked=true;
    await click('preview');
    assert.ok(get('open'));
    assert.equal(get('prompt'),undefined);
});

test('fill uses only explicitly checked stable fields, previews a mixed batch, and preserves 0 and false',async()=>{
    const p = {...models.get(characters).person('alice','小齐'),age:'0',skills:'不发送的原文'};
    const {click,get,state,check,tx} = fixture(true,{[characters]:{people:[p]}});
    await click('open');
    check(characters);
    check(scene);
    get('mode').value='fill';
    get('mode').onchange();
    check('field-F1');
    get('instruction').value='填身份，新增场景。';
    state.items=[{owner:characters,field:'F1',value:'船员'},items[0]];
    await click('generate');
    assert.doesNotMatch(state.prompts[0],/alice|不发送的原文/);
    await click('check');
    assert.match(get('summary').textContent,/船员/);
    assert.equal(state.writes.length,0);
    for (const cmd of [change(characters,'age:alice','0','1'),change(characters,'lead:alice',false,'1'),
        change(characters,'age:alice','','1'),change(characters,'identity:alice','','1','add')]){
        assert.throws(()=>tx.validate([cmd]));
    }
    await click('commit');
    const saved=state.writes[0].values;
    assert.deepEqual(saved[characters].people,[{...p,identity:'船员'}]);
    assert.equal(saved[scene].places.length,1);
    assert.equal(state.writes[0].claims[characters].length,1);
});

test('update binds same-name people by stable field, rejects extra actions, and checks privileges again',async()=>{
    const people=['a','b'].map(id=>({...models.get(characters).person(id,'同名'),age:'10'}));
    const {click,get,state,check,tx} = fixture(true,{[characters]:{people}});
    await click('open');
    check(characters);
    get('mode').value='update';
    get('mode').onchange();
    check('field-F1');
    const update={owner:characters,field:'F1',value:'11'};
    for(const item of [{...update,field:'F2'},{...update,source:[]},{...update,mode:'update'}]){
        get('json').value=JSON.stringify({items:[item]});
        await click('import');
        assert.equal(get('commit'),undefined);
    }
    get('json').value=JSON.stringify({items:[update]});
    await click('import');
    const edit=change(characters,'age:a','10','11','update');
    assert.throws(()=>tx.validate([edit,edit]));
    assert.throws(()=>tx.validate([edit,change(characters,'identity:b','','12')]));
    assert.throws(()=>tx.validate([{...edit,arg:{...edit.arg,by:'冒用'}}]));
    await click('commit');
    assert.deepEqual(state.writes[0].values[characters].people.map(p=>p.age),['11','10']);
    assert.equal(state.prompts.length,0);
});

test('item and directed relationship depend on a later person, survive a rename and require rebinding after cancellation',async()=>{
    const {click,check,get,state}=fixture(true);
    await click('open');
    for(const id of [characters,inventory,'amin.relationships']) check(id);
    state.items=[itemDraft('小齐'),items[3],personDraft('小齐'),personDraft('阿城')];
    get('instruction').value='整理车票持有人';
    await click('generate');
    get('edit-2-name').value='小琪';
    await click('check');
    assert.equal(get('edit-0-owner').value,'小琪');
    assert.equal(get('edit-1-from').value,'小琪');
    get('keep-2').checked=false;
    await click('commit');
    assert.match(get('status').textContent,/已取消/);
    assert.equal(state.writes.length,0);
    get('bind-0-owner').value=get('bind-0-owner').children.at(-1).value;
    await click('commit');
    assert.equal(state.writes.length,0);
    get('keep-1').checked=false;
    state.accept=false;
    await click('commit');
    state.accept=true;
    await click('commit');
    assert.deepEqual(state.writes[0].values,state.writes[1].values);
    assert.equal(state.writes[1].values[inventory].items[0].owner,'阿城');
    assert.equal(state.prompts.length,1);
});

test('per-item source correction, chronicle draft and journal update use actual selected candidates',async()=>{
    const v=models.get(journal).empty();
    v.records.push({...models.get(journal).record('j','fact','出发'),body:'旧',analysis:true});
    const {click,check,get,state}=fixture(true,{[journal]:v});
    state.timeline.push({...state.timeline[0],floor:2,candidate:'next',revision:'rev2'});
    await click('open');
    check(journal);
    check('chat');
    get('mode').value='update';
    get('mode').onchange();
    check('field-F1');
    state.items=[items[1],{owner:journal,field:'F1',value:'新'}];
    await click('generate');
    get('source-0-1').checked=false;
    get('source-1-2').checked=false;
    get('source-1-1').checked=false;
    await click('commit');
    assert.match(get('status').textContent,/来源楼层/);
    check('source-1-1');
    await click('commit');
    const [chronicle,fact]=state.writes[0].values[journal].records;
    assert.equal(chronicle.draft,true);
    assert.deepEqual(chronicle.source,[{floor:2,candidate:'next',revision:'rev2'}]);
    assert.equal(fact.body,'新');
    assert.deepEqual(fact.source,[{floor:1,candidate:'first',revision:'rev1'}]);
});

test('skipping missing journal input is explicit and old controls cannot submit an abandoned review',async()=>{
    const {click,check,get,state}=fixture(true);
    await click('open');
    check(scene);check(journal);
    get('instruction').value='车站';
    await click('generate');
    assert.equal(state.prompts.length,0);
    check('skip-journal');
    await click('generate');
    assert.doesNotMatch(state.prompts[0],/amin.journal/);
    const old=get('commit');
    await click('back');
    await old.onclick();
    assert.equal(state.writes.length,0);
});

test('cancelled people in a scene list must be corrected before accepting the scene',async()=>{
    const {click,check,get,state}=fixture(true);
    await click('open');
    check(scene);check(characters);
    get('json').value=JSON.stringify({items:[personDraft('林兰'),{owner:scene,data:{name:'站台',people:'小齐、林兰'}}]});
    await click('import');
    get('keep-0').checked=false;
    await click('commit');
    assert.equal(state.writes.length,0);
    get('edit-1-people').value='小齐';
    await click('commit');
    assert.equal(state.writes[0].values[scene].places[0].people,'小齐');
});

test('manual journal additions require a live citation and can never run as normal fields or in background',async()=>{
    const model=models.get(journal), source={floor:4,candidate:'real',revision:'rev4'};
    const writes=[];
    const create=({background=false,locked=[],receipts=new Map()}={})=>transaction({
        source:'amin.linkage',list:[{id:journal,name:'档案'}],prefs:()=>({locked}),
        assertActive(){},background,mayAuto:()=>true,
        frame:{
            entries:new Map([[journal,{model,value:model.empty()}]]),head:0,key:'s',receipts,
            check(){},verify(){},submit(task){writes.push(task);return true;},
            cite(at,quote){assert.equal(at,0);assert.equal(quote,'找车票');return source;},
        },
    });
    const witness={at:0,quote:'找车票'};
    const cmd={owner:journal,method:'appendJournal',arg:{kind:'task',title:'车票',body:'找车票'},witness};
    const tx=create();
    assert.deepEqual(tx.owners[0].generation.fields,[]);
    for(const c of [{...cmd,witness:undefined},{...cmd,arg:{...cmd.arg,id:'外来'}},
        {...cmd,arg:{...cmd.arg,source:[source]}},{...cmd,arg:{...cmd.arg,kind:'chronicle'}},
        {...cmd,method:'applyTarget',arg:{id:'add-task',before:'',after:'找车票'}},
        change(journal,'add-task','','找车票')]) assert.throws(()=>tx.validate([c]));
    assert.throws(()=>tx.validate([cmd,cmd]));
    assert.throws(()=>create({locked:['add-task']}).validate([cmd]));
    const bg=create({background:true});
    assert.deepEqual(bg.owners[0].targets,[]);
    assert.throws(()=>bg.validate([cmd]));
    await assert.rejects(bg.applyAutomatic([cmd]));
    await tx.commit([cmd]);
    const saved=writes[0];
    assert.equal(saved.evidence.length,1);
    assert.deepEqual(saved.values[journal].records[0].source,[source]);
    assert.throws(()=>create({receipts:new Map([[journal,new Set(saved.claims[journal])]])}).validate([cmd]));
});

test('real progress binds manual additions to the current reply and its ancestry, then refuses replay',async()=>{
    const chat=[{mes:'请出发',is_user:true},{mes:'旁白',is_system:true},{mes:'先找船票'}];
    const scope={key:'synthetic',label:'模拟',context:()=>({chat}),assertActive(){}};
    const signal=new AbortController().signal;
    let raw,meta,checks=0;
    const progress=createProgress({
        scope,signal,drafts:new Map(),current:()=>meta,
        storage:{rawProgress:async()=>raw,load:async()=>({progress:meta})},
        directory:new Map([[journal,{manifest:{name:'档案',stores:['progress'],dataVersion:1},
            loadModel:async()=>models.get(journal)}]]),
        confirm:async()=>{checks++;return true;},
        commit:async(next,ready,done)=>{ready();({raw,meta}=next);done();},
    });
    const open=async()=>transaction({source:'amin.linkage',list:[{id:journal,name:'档案'}],
        prefs:()=>({}),assertActive(){},caller:signal,frame:await progress.inspect([journal],()=>{})});
    const cmd={owner:journal,method:'appendJournal',arg:{kind:'clue',title:'线索',body:'寻找船票'},
        witness:{at:1,quote:'找船票'}};
    const tx=await open();
    assert.throws(()=>tx.validate([{...cmd,witness:{at:0,quote:'找船票'}}]));
    assert.equal(await tx.commit([cmd]),true);
    assert.equal(checks,1);
    const frame=await progress.inspect([journal],()=>{});
    const {floor,candidate,revision}=timeline(scope).at(-1);
    assert.equal(floor,3);
    assert.deepEqual(frame.entries.get(journal).value.records[0].source,[{floor,candidate,revision}]);
    const reopened=await open();
    assert.equal(reopened.applied(journal,'add-clue'),true);
    assert.throws(()=>reopened.validate([cmd]),/已经新增/);
});
