import {linkKinds,validateLinks} from './model.js';

const equal=(a,b)=>a.kind===b.kind && a.id===b.id && a.label===b.label;

export function linkedRecords(parent,record,ui,options,filter){
    const {active,add,ask,button,linkedAction,mark,note,page,row}=ui;
    const {references:refs,readOnly,saved,notice}=options;
    if(!record.links?.length && (readOnly||!refs?.pickLinks))return;
    const panel=add(parent,'div','','stack','links');
    const base=saved?.records.find(r=>r.id===record.id);

    function replace(links){
        options.assertActive?.();
        validateLinks(links);
        const prior=record.links??[];
        if(prior.length===links.length && prior.every((link,i)=>equal(link,links[i])))return;
        if(links.length)record.links=structuredClone(links);
        else delete record.links;
        mark();
        filter();
        render();
        notice('关联已在本条草稿中更新，请保存。');
    }
    async function pick(signal){
        const current=structuredClone(record.links??[]);
        const result=await refs.pickLinks({current,signal});
        if(!result || signal.aborted || !active() || !page.contains(panel))return;
        result.verify();
        replace(result.links);
    }
    function render(){
        panel.replaceChildren();
        const links=record.links??[];
        const bar=row(panel);
        if(!readOnly && refs?.pickLinks)
            button(bar,links.length?'编辑关联 · '+links.length:'关联人物、地点、物品','links-pick',()=>linkedAction(pick),'quiet');
        else if(links.length)add(bar,'strong','关联资料 · '+links.length);
        if(!links.length)return;
        note(panel,'显示关联时的名称，仅用于查找，不会随档案加入正文或 AI 取材。');
        let pending=false;
        for(const [i,link] of links.entries()){
            const line=row(panel);
            const sameName=links.some(other=>other!==link && other.kind===link.kind && other.label===link.label);
            const title=linkKinds[link.kind]+' · '+link.label;
            add(line,'span',title+(sameName?' · 编号 '+link.id:''),'stretch','link-'+i);
            if(readOnly)continue;
            const stored=base?.links?.some(prev=>equal(prev,link));
            if(!stored)pending=true;
            if(stored && refs?.openLink)button(line,'定位来源','link-open-'+i,()=>linkedAction(signal=>{
                options.assertActive?.();
                return refs.openLink({...link},{signal,recordId:record.id});
            }),'quiet');
            button(line,'解除关联','link-remove-'+i,async()=>{
                if(!await ask('解除此关联？',title,'解除',false,'只修改本条档案草稿，原人物、地点或物品保留。'))return;
                if(record.links===links && page.contains(line))replace(links.filter(other=>other!==link));
            },'quiet');
        }
        if(pending)note(panel,'新增或更改的关联保存后可定位来源。');
    }
    render();
}
