import assert from 'node:assert/strict';
class Element {
    constructor(doc, tag) {
        this.classList={toggle(){}};
        Object.assign(this,{ownerDocument:doc,tag,children:[],dataset:{},style:{},isConnected:true,textContent:''});
    }
    append(...nodes) { for(const n of nodes){ this.children.push(n);n.parent=this; } }
    replaceChildren(...nodes) { this.children=[];this.append(...nodes); }
    contains(node) { return node===this||this.children.some(n=>n.contains(node)); }
    setAttribute(k,v){ this[k]=v; }
    remove(){ if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this); }
    *walk(){ yield this; for(const child of this.children) yield* child.walk(); }
}
export function setup(id,mount,value,extra={}) {
    const doc={createElement(tag){ return new Element(this,tag); }};
    const root=doc.createElement('div'), controller=new AbortController();
    const errors=[],snapshots=[],dialogs=[];
    let n=0, settings=null,version=0;
    const preferences={
        read:()=>({value:structuredClone(settings),version}),
        async write(next,expected){assert.equal(expected,version);settings=structuredClone(next);return {version:++version};},
    };
    const stop=mount(root,{
        value,signal:controller.signal,preferences,newId:()=>id+(++n),
        change(next){assert.equal(next,value);snapshots.push(structuredClone(next));},
        notice(message,error){if(error)errors.push(message);}, async confirm(question){dialogs.push(question);return true;},
        ...extra,
    });
    const all=()=>[...root.walk()];
    const get=key=>all().find(node=>node.dataset.testid===id+'-'+key);
    function find(k){const node=get(k);assert.ok(node,'Missing '+k);return node;}
    const set=(key,v)=>{const node=find(key);assert.ok(!node.disabled);node.value=v;(node.oninput??node.onchange)();};
    const click=async key=>{const node=find(key);assert.ok(!node.disabled);await node.onclick();};
    return {root,get,set,click,errors,snapshots,dialogs,preferences,abort:()=>controller.abort(),stop,
        text:()=>all().map(x=>x.textContent).join('\n')};
}
