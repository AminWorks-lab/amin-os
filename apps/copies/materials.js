import { sourcesOf } from './model.js';

const limit = 60000;
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const key = id => 'materials-' + id;

// Only the explicitly selected title and text leave the editor. Keep the
// host's candidate guard and source identities local for review-time checks.
function excerpt(host, floor, older, newer) {
    const rows = host.recent(older,floor?.index);
    if (!Array.isArray(rows) || rows.length>older) throw Error('聊天范围已变化，请重新选取。');
    return rows.slice(0,Math.max(0,rows.length-newer+1)).map((row,i) => {
        const {name,isUser,text} = row;
        if (typeof text!=='string' || !text.trim()) throw Error('聊天摘录无效。');
        const label = '倒数第 ' + (rows.length-i) + ' 条';
        return {title:label + ' · ' + (name || (isUser ? '本人' : '角色')),text,isUser:!!isUser};
    });
}

export function materials(body,ui,invalidate) {
    const {add,button,check,block,guard,host,active,signal,floor} = ui;
    let version=0, cardLoad=0, cards=[], chat=[], range, quick;
    function live() {
        if (signal?.aborted || !active()) throw Error('面板已关闭或聊天已变化。');
        ui.assertActive?.();
        floor?.assertActive();
    }
    function changed() {
        version++;
        invalidate();
    }
    function panel(title,id) {
        const details=add(body,'details',undefined,'panel',key(id));
        add(details,'summary',title);
        return add(details,'div',undefined,'stack');
    }
    function rows(parent,items,kind,checked=false) {
        parent.replaceChildren();
        if (!items.length) add(parent,'small','当前范围内没有可用内容。','muted');
        return items.map((item,i)=>{
            const node=check(parent,item.title,key(kind+'-pick-'+i),checked);
            if (item.source) add(parent,'small',item.source,'muted');
            const detail=add(parent,'details');
            add(detail,'summary','查看原文 · '+item.text.length+' 字符');
            block(detail,item.text);
            node.onchange=()=>{
                if (!active() || !parent.contains(node)) return;
                if (kind==='chat') quick.checked=false;
                changed();
            };
            return {item,node};
        });
    }
    let list, cardList;
    if (host.recent) {
        quick=check(body,'附上最近 5 条聊天','recent',false);
        const box=panel('选择聊天摘录','chat');
        add(box,'small','截至所选楼层，倒数第 1 条为最近的非系统发言。可在最近 30 条内选择范围，载入后逐项勾选。','muted');
        const pair=add(box,'div',undefined,'pair');
        function bound(label,id,n) {
            const input=add(add(pair,'label',label,'field'),'input',undefined,undefined,key(id));
            input.type='number';
            input.min='1';
            input.max='30';
            input.value=String(n);
            input.oninput=()=>{ if(active()) resetChat(); };
            return input;
        }
        const older=bound('从倒数第几条','older',10), newer=bound('至倒数第几条','newer',1);
        function resetChat() {
            quick.checked=false;
            list.replaceChildren();
            chat=[];
            changed();
        }
        function load(start,end,all=false) {
            live();
            resetChat();
            if (![start,end].every(n=>Number.isInteger(n)&&n>=1&&n<=30) || start<end)
                throw Error('范围应在 1 至 30 条内，起点不小于终点。');
            range=[start,end];
            chat=rows(list,excerpt(host,floor,start,end),'chat',all);
        }
        const bar=add(box,'div',undefined,'row');
        button(bar,'载入此范围',key('chat-load'),()=>load(Number(older.value),Number(newer.value)));
        button(bar,'全选已载入发言',key('chat-all'),()=>{
            for (const row of chat) row.node.checked=true;
            changed();
        },'quiet');
        button(bar,'清除聊天摘录',key('chat-clear'),resetChat,'quiet');
        list=add(box,'div',undefined,'stack');
        quick.onchange=()=>{
            if (!active()) return;
            if (!quick.checked) return resetChat();
            try {
                older.value='5';
                newer.value='1';
                load(5,1,true);
                quick.checked=!!chat.length;
                if (!chat.length) throw Error('没有可附上的聊天摘录。');
            } catch (error) {
                quick.checked=false;
                ui.notice?.(error.message,true);
            }
        };
    }
    if (host.listSources) {
        const box=panel('选取角色原卡','cards');
        add(box,'small','只读当前角色或群成员的原卡。请根据来源区分同名角色。','muted');
        button(box,'载入角色列表',key('characters'),async()=>{
            const stamp=++cardLoad, verify=guard();
            changed();
            cards=[];
            cardList.replaceChildren();
            const result=await host.listSources('character');
            if (stamp!==cardLoad || !active()) return;
            verify();
            live();
            cards=rows(cardList,sourcesOf(result,'character'),'card');
        });
        cardList=add(box,'div',undefined,'stack');
    }

    const bookArea=add(body,'div',undefined,'stack');
    let books;
    function newBooks() {
        // A consumed request must still be verifiable. Detach its picker
        // rather than resetting its captured version and selected entries.
        const page=add(bookArea,'div',undefined,'stack');
        const fresh=()=>{
            const verify=guard();
            return ()=>{ live(); verify(); if(!bookArea.contains(page)) throw Error('此次选书已结束。'); };
        };
        const draw=()=>{ page.replaceChildren(); picker.render(page); };
        const picker=ui.sourcePicker?.({
            page, fresh, draw, note:block,
            el:(p,tag,text,css,id)=>add(p,tag,text,css,id && key(id)),
            row:p=>add(p,'div',undefined,'row'),
            button:(p,id,label,action)=>button(p,label,key(id),action,'quiet'),
            input(p,id,label,value,update) {
                const input=add(add(p,'label',label,'field'),'input',undefined,undefined,key(id));
                input.type='search';
                input.value=value;
                input.oninput=()=>{if (active() && page.contains(input)) update(input.value);};
                return input;
            },
        },changed);
        if (picker) draw();
        return picker;
    }
    books=newBooks();
    add(body,'small','追加取材仅本次使用，原卡、聊天和世界书合计最多 60000 字符。','muted');
    function snapshot() {
        live();
        const verifyPanel=guard(), stamp=version;
        const world=books?.capture();
        const selected=cards.filter(row=>row.node.checked).map(row=>row.item);
        const lines=chat.flatMap(({item,node},i)=>node.checked?[{item,i}]:[]);
        const args=range;
        const items=[
            ...selected.map(({title,text},i)=>({title:'角色原卡 '+(i+1)+' · '+title,text})),
            ...lines.map(({item:{title,text}})=>({title,text})),
            ...(world?.bookEntries || []).map(({title,text},i)=>({title:'世界书 '+(i+1)+' · '+title,text})),
        ];
        if (JSON.stringify(items).length>limit) throw Error('追加取材超过 60000 字符，请减少勾选。未截断或发送。');
        function assertActive() {
            live();
            verifyPanel();
            if (stamp!==version) throw Error('选取的材料已变化，请重新生成。');
            world?.assertActive();
            if (lines.length) {
                const current=excerpt(host,floor,...args);
                if (lines.some(({item,i})=>!same(item,current[i]))) throw Error('聊天摘录或候选已变化，请重新选取。');
            }
        }
        async function verify() {
            assertActive();
            if (selected.length) {
                const latest=sourcesOf(await host.listSources('character',selected.map(row=>row.id)),'character');
                assertActive();
                if (selected.some(row=>!same(row,latest.find(item=>item.id===row.id))))
                    throw Error('角色卡或群成员已变化，请重新选取。');
            }
            if (world) await world.verify(assertActive);
            assertActive();
        }
        let consumed=false;
        function used() {
            if (consumed || !items.length) return;
            assertActive();
            consumed=true;
            cardLoad++;
            cards=[];
            chat=[];
            if (quick) quick.checked=false;
            list?.replaceChildren();
            cardList?.replaceChildren();
            bookArea.replaceChildren();
            books=newBooks();
        }
        assertActive();
        return {items,assertActive,verify,used};
    }
    return {snapshot};
}
