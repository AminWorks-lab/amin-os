import { address, identity, matches, validateLinks } from './model.js';

export function linkDirectory(options, ui) {
    const { value, saved, readOnly, references, floor, signal, newId }=options;
    const { page, el, section, note, body, input, button, changed, ask, fresh }=ui;
    let draft='', expanded=false;
    async function ensureCurrent(result,check) {
        await result.verify();
        result.assertActive();
        check();
    }
    async function add() {
        const check=fresh(), picked=await references.pick({floor,signal});
        if(!picked) return;
        await ensureCurrent(picked,check);
        if(picked.items.length!==2) throw Error('请一次勾选两个已保存的来源。');
        const [left,right]=picked.items.map(identity);
        const links=[...(value.links??[]),{id:newId(),left,right,note:draft}];
        validateLinks(links);
        const preview=picked.items.map(item=>item.title+'\n'+address(item)).join('\n↔\n');
        if(!await ask('建立关联',preview+'\n说明 '+draft,'建立')) return;
        await ensureCurrent(picked,check);
        value.links=links;
        draft='';
        expanded=true;
        changed();
    }
    async function resolve(link,target) {
        target.replaceChildren();
        const check=fresh(), keys=[link.left,link.right];
        const result=await references.resolve(keys.map(identity),{signal});
        if(!result) return;
        await ensureCurrent(result,check);
        for(const key of keys) {
            const rows=result.items.filter(item=>matches(item,key));
            if(rows.length!==1 || rows[0].missing!==false) {
                note(target,'缺失或不可用 · '+address(key));
                continue;
            }
            const item=rows[0];
            body(target,item.title+'\n'+address(key)+'\n'+item.text);
            button(target,'open-'+link.id+'-'+(key===link.left?'left':'right'),'定位原资料 · '+item.title,async()=>{
                try {
                    await ensureCurrent(result,check);
                    await result.open(key.owner,key.ref);
                } catch(error) {
                    target.replaceChildren();
                    throw error;
                }
            });
        }
        button(target,'hide-'+link.id,'收起检查结果',()=>target.replaceChildren());
    }
    return function renderDirectory(parent=page) {
        const list=value.links??[];
        const box=el(parent,'details','','panel');
        box.open=!!options.pages||expanded;
        box.ontoggle=()=>{if(page.contains(box)) expanded=box.open;};
        el(box,'summary','关联目录 · '+list.length);
        note(box,'只保存来源标识与说明。改名仍按标识查找，解除关联不删除原件。');
        if(!readOnly && references?.pick) {
            input(box,'link-note','新关联说明（选填）',draft,v=>{draft=v;},true).maxLength=1000;
            button(box,'link-add','勾选两份资料建立关联',add);
        } else if(!readOnly) note(box,'需先启用本地资料选择。');
        for(const link of list) {
            const card=section(box,'stack');
            body(card,address(link.left)+' ↔ '+address(link.right));
            if(readOnly) {body(card,link.note);continue;}
            const result=section(card,'stack');
            input(card,'link-note-'+link.id,'关联说明',link.note,v=>{
                result.replaceChildren();
                link.note=v;changed(false);
            },true).maxLength=1000;
            const stored=saved?.links?.some(s=>s.id===link.id && matches(s.left,link.left) && matches(s.right,link.right));
            if(!stored) note(card,'保存进度后可检查来源。');
            else if(references?.resolve) button(card,'check-'+link.id,'检查来源及缺失项',()=>resolve(link,result));
            else note(card,'当前未提供来源检查权限。');
            button(card,'unlink-'+link.id,'解除关联',async()=>{
                if(!await ask('只解除这条关联',address(link.left)+' ↔ '+address(link.right)+'\n'+link.note,'解除',true)) return;
                value.links=list.filter(l=>l!==link);
                changed();
            });
        }
    };
}
