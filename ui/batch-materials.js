// Retained only for this editor and this batch. The host already limits recent
// messages to the selected floor. An original card is always re-read by ID.
export function batchMaterials({host,signal,floor},ui,invalidate=()=>{}) {
    const {el,note,body,button,row,input,page,fresh,draw}=ui;
    const sources=new Map();
    let version=0;
    const recent=()=>host.recent(20,floor?.index);
    const cards=ids=>host.listSources('character',ids);
    function reset(){sources.clear();version++;}
    function retain(key,items,old){
        if(!old?.picked.size)return new Set();
        // A message has no durable ID here. Keep its position only when the
        // entire source range is identical, never just by speaker or text.
        if(key==='recent')return JSON.stringify(items)===JSON.stringify(old.items)?new Set(old.picked):new Set();
        const prior=new Map([...old.picked].map(i=>[old.items[i].id,old.items[i]]));
        const next=new Set();
        items.forEach((item,i)=>{
            const saved=prior.get(item.id);
            if(saved && sameCard(saved,item))next.add(i);
        });
        return next;
    }
    const sameCard=(a,b)=>['id','source','title','text'].every(k=>a[k]===b[k]);
    function render(parent){
        function section(key,label,load){
            const data=sources.get(key);
            const caption=key==='character'?'原卡':'发言';
            const tools=row(parent);
            button(tools,'bulk-load-'+key,(data?'重新读取':'选择')+label,async()=>{
                const check=fresh(), stamp=version;
                check();
                const items=structuredClone(await load());
                check();
                if(signal?.aborted||stamp!==version)throw Error('选择已变化，请重新读取。');
                if(key==='character' && (items.some(item=>!item.id)||new Set(items.map(v=>v.id)).size!==items.length))
                    throw Error('角色卡编号异常，原选择已保留。');
                const picked=retain(key,items,data);
                const removed=(data?.picked.size??0)-picked.size;
                sources.set(key,{items,picked,removed,query:data?.query??'',expanded:true});
                version++;invalidate();draw();
            });
            if(!data)return;
            const {items,picked}=data;
            button(tools,'bulk-clear-'+key,'收起并清除'+caption,()=>{
                sources.delete(key);version++;invalidate();draw();
            });
            if(data.removed)note(parent,'重新读取后取消了 '+data.removed+' 项无法核对的'+caption+'，请重新勾选。');
            if(!items.length){note(parent,'暂无可选的'+label+'。');return;}
            const box=el(parent,'details','','','bulk-list-'+key);
            box.open=data.expanded;
            box.ontoggle=()=>{if(page.contains(box))data.expanded=box.open;};
            const summary=el(box,'summary','','','bulk-count-'+key);
            const normalize=text=>text.normalize('NFKC').trim().toLowerCase();
            const names=items.map((item,i)=>title(key,item,items.length-i));
            const search=items.map((item,i)=>normalize(names[i]+' '+item.text));
            if(items.length>1)input(box,'bulk-filter-'+key,'筛选'+caption+'和正文',data.query,v=>{data.query=v;filter();});
            else data.query='';
            const actions=row(box), count=note(box,'');
            const boxes=[];
            let matches=[];
            function refresh(){
                const size=[...picked].reduce((n,i)=>n+items[i].text.length,0);
                summary.textContent=label+' · 已选 '+picked.size+' / '+items.length+' 项 · 正文 '+size+' 字符';
                const selected=matches.filter(i=>picked.has(i)).length;
                count.textContent=normalize(data.query)?'匹配 '+matches.length+' 项 · 其中已选 '+selected+' 项':'';
                count.hidden=!count.textContent;
                all.hidden=selected===matches.length;
                none.hidden=!selected;
                if(last)last.hidden=!!normalize(data.query);
                const group=normalize(data.query)?'匹配的':'';
                all.textContent='全选'+group+matches.length+' 项';
                none.textContent='取消'+group+selected+' 项';
            }
            function filter(){
                const term=normalize(data.query);
                matches=[];
                boxes.forEach(({wrap,preview},i)=>{
                    const visible=search[i].includes(term);
                    wrap.hidden=preview.hidden=!visible;
                    if(visible)matches.push(i);
                });
                refresh();
            }
            function select(indices,checked){
                if(signal?.aborted||!page.contains(box))return;
                fresh()();
                for(const i of indices){
                    boxes[i].tick.checked=checked;
                    if(checked)picked.add(i);else picked.delete(i);
                }
                version++;invalidate();refresh();
            }
            const all=button(actions,'bulk-all-'+key,'全选',()=>select(matches,true));
            const none=button(actions,'bulk-none-'+key,'取消勾选',()=>select(matches,false));
            const last=key==='recent' && items.length>3 &&
                button(actions,'bulk-last-three','加选最近 3 条',()=>select(matches.slice(-3),true));
            for(const [i,item] of items.entries()){
                const wrap=el(box,'label','','check');
                const tick=el(wrap,'input','','','bulk-'+key+'-'+i);
                tick.type='checkbox';tick.checked=picked.has(i);
                el(wrap,'span',names[i]+' · '+item.text.slice(0,68)+(item.text.length>68?'…':''));
                tick.onchange=()=>{
                    if(!page.contains(tick)||signal?.aborted)return;
                    try {select([i],tick.checked);} catch {tick.checked=picked.has(i);}
                };
                const preview=el(box,'details');
                el(preview,'summary','查看原文');body(preview,item.text);
                boxes.push({tick,wrap,preview});
            }
            filter();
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
                if(matches.length!==1||!sameCard(matches[0],item))
                    throw Error('所选角色原卡已变化，请重新读取。');
            }
        }
        return {items,verify,assertActive};
    }
    return {reset,render,capture,get open(){return !!sources.size;}};
}
