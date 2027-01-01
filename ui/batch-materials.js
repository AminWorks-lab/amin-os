// Retained only for this editor and this batch. The host already limits recent
// messages to the selected floor. An original card is always re-read by ID.
export function batchMaterials({host,signal,floor},ui,invalidate=()=>{}) {
    const {el,note,body,button,row,page,fresh,draw}=ui;
    const sources=new Map();
    let version=0;
    const recent=()=>host.recent(20,floor?.index);
    const cards=ids=>host.listSources('character',ids);
    function reset(){sources.clear();version++;}
    function render(parent){
        function section(key,label,load){
            const data=sources.get(key);
            const tools=row(parent);
            button(tools,'bulk-load-'+key,(data?'重新读取并清空勾选 · ':'选择')+label,async()=>{
                const check=fresh(), items=await load();
                check();
                sources.set(key,{items:structuredClone(items),picked:new Set()});
                version++;invalidate();draw();
            });
            if(!data)return;
            const {items,picked}=data;
            if(!items.length){note(parent,'暂无可选的'+label+'。');return;}
            const count=note(parent,'');
            const refresh=()=>{count.textContent=label+' · 已选 '+picked.size+' / '+items.length+' 项';};
            refresh();
            const boxes=[];
            function change(){
                version++;invalidate();refresh();
            }
            button(tools,'bulk-all-'+key,'全选',()=>{
                boxes.forEach((box,i)=>{box.checked=true;picked.add(i);});change();
            });
            button(tools,'bulk-clear-'+key,'收起并清除',()=>{
                sources.delete(key);version++;invalidate();draw();
            });
            for(const [i,item] of items.entries()){
                const wrap=el(parent,'label','','check');
                const tick=el(wrap,'input','','','bulk-'+key+'-'+i);
                boxes.push(tick);tick.type='checkbox';tick.checked=picked.has(i);
                el(wrap,'span',title(key,item,items.length-i)+' · '+item.text.slice(0,68)+(item.text.length>68?'…':''));
                tick.onchange=()=>{
                    if(!page.contains(tick)||signal?.aborted)return;
                    if(tick.checked)picked.add(i);else picked.delete(i);
                    change();
                };
                const preview=el(parent,'details');
                el(preview,'summary','查看原文');body(preview,item.text);
            }
        }
        if(host?.listSources)section('character','角色原卡',()=>cards());
        if(host?.recent)section('recent','最近 20 条非系统发言',recent);
    }
    function title(key,item,n){
        if(key==='character')return '原卡 · '+item.title+' · '+item.source;
        return '发言 · 倒数第 '+n+' 条 · '+(item.name||(item.isUser?'本人':'角色'));
    }
    function capture(local){
        const stamp=version,items=[],originals=[],messages=[];
        for(const [key,{items:rows,picked}] of sources){
            rows.forEach((item,i)=>{
                if(!picked.has(i))return;
                const n=rows.length-i;
                items.push({title:title(key,item,n),text:item.text});
                if(key==='character')originals.push(item);
                else messages.push({item,n});
            });
        }
        const assertActive=()=>{
            if(signal?.aborted||stamp!==version)throw Error('所选资料已变化，请重新生成。');
            local?.assertActive?.();
            if(messages.length){
                const rows=recent();
                if(messages.some(({item,n})=>JSON.stringify(rows.at(-n))!==JSON.stringify(item)))
                    throw Error('所选发言已变化，请重新读取。');
            }
        };
        async function verify(guard=()=>{}){
            guard();assertActive();
            await local?.verify?.();
            guard();assertActive();
            if(!originals.length)return;
            const rows=await cards(originals.map(item=>item.id));
            guard();assertActive();
            for(const item of originals){
                const matches=rows.filter(v=>v.id===item.id);
                if(matches.length!==1||['source','title','text'].some(key=>matches[0][key]!==item[key]))
                    throw Error('所选角色原卡已变化，请重新读取。');
            }
        }
        return {items,verify,assertActive};
    }
    return {reset,render,capture,get open(){return !!sources.size;}};
}
