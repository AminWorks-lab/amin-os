import assert from 'node:assert/strict';
export function mount(name,mountEditor,value,options={}) {
    const changes=[], notices=[], questions=[];
    function* all(node){yield node;for (const ch of node.children)yield* all(ch);}
    const doc={createElement(tag){return {tag,ownerDocument:doc,style:{},dataset:{},children:[],
        append(el){this.children.push(el);el.parent=this;},
        remove(){this.parent.children=this.parent.children.filter(c=>c!==this);},
        contains(el){return [...all(this)].includes(el);},
        replaceChildren(){this.children=[];},
        setAttribute(k,x){this[k]=x;},
    };}};
    const controller=new AbortController(),root=doc.createElement('root');
    let i=0;
    const rows=Array.from({length:12},(_,i)=>({floor:i+1,text:'消息'+(i+1),name:'NPC',candidate:'a'+i,revision:'r'+i}));
    const host={timeline:()=>structuredClone(rows),canGenerate:()=>true,generate:()=>Promise.resolve('示例草稿')};
    const dispose=mountEditor(root,{value,signal:controller.signal,notice:(s,error)=>notices.push({s,error}),
        newId:()=>name+(++i),change:v=>changes.push(structuredClone(v)),confirm:async spec=>{questions.push(spec);return true;},host,...options});
    const el=id=>[...all(root)].find(n=>n.dataset.testid===name+'-'+id);
    const requireEl=id=>{const x=el(id);assert.ok(x,name+' 缺少控件 '+id);return x;};
    function fill(id,input){
        const n=requireEl(id);if(n.type==='checkbox')n.checked=input;else n.value=String(input);
        (n.oninput??n.onchange)();
    }
    const click=id=>requireEl(id).onclick();
    return {value,changes,notices,questions,controller,host,rows,root,dispose,fill,el,click};
}
