// The desktop and the last visible floor share the receipt for one session.
// Never store callbacks or roll text in chat preferences.
const actions = [
    { id:'d20', owner:'amin.dice', label:'掷 d20' },
    { id:'shortRest', owner:'amin.scene', label:'短休' },
    { id:'longRest', owner:'amin.scene', label:'长休' },
    { id:'advance10', owner:'amin.scene', label:'推进 10 分钟' },
];
export function quickChoices(items, selected, floor = false) {
    return actions.filter(action => (!selected || selected.includes(action.id)) &&
        items.some(m => m.id===action.owner && m.enabled && m.compatible && (!floor || m.floorVisible)));
}
export function quickPreferences(value) {
    return actions.filter(a=>Array.isArray(value) && value.includes(a.id)).map(a=>a.id);
}
export function editFloorTools(ui, parent, draft, items) {
    const {element,button,label}=ui;
    function checkbox(title,id,initial,change) {
        const row=element('label','check'), input=element('input');
        input.type='checkbox';input.dataset.testid=id;input.checked=initial;
        input.onchange=()=>change(input.checked);
        row.append(input,label(title));return row;
    }
    parent.append(checkbox('在消息内展开面板，再点一次收起','desktop-inline',draft.floorWindows,
        value=>{draft.floorWindows=value;draft.floorMode=value?'inline':'window';}));
    parent.append(element('p','muted','楼层按钮可长按拖动，或按 Alt + 方向键调整顺序。未单独排序时，常用优先，其余按桌面排列。'));
    const reset=button('desktop-reset-floor','恢复跟随桌面排序',()=>{
        draft.floorOrder=[];reset.disabled=true;
    },'quiet');
    reset.disabled=!draft.floorOrder.length;
    parent.append(reset);
    const available=quickChoices(items);
    if (!available.length) return;
    const wrap=element('details','desk-latest-options'), grid=element('div','desk-options');
    wrap.append(element('summary','','快捷动作 · 首页和最新楼层'),
        element('p','muted','点击就会保存本候选的骰点或推进剧情时间。休息按场景中的同名活动计时。隐藏应用的楼层入口也会隐藏它的楼层快捷动作。'),grid);
    for (const action of available) {
        grid.append(checkbox(action.label,'desktop-quick-'+action.id,draft.quickActions.includes(action.id),checked=>{
            draft.quickActions=quickPreferences(checked ? [...draft.quickActions,action.id] :
                draft.quickActions.filter(id=>id!==action.id));
        }));
    }
    parent.append(wrap);
}

const states = new WeakMap();
function shared(session) {
    if (!states.has(session)) states.set(session,{busy:false,receipt:null,updates:new Set()});
    return states.get(session);
}
export function quickPanel(parent,session,choices,readFloor) {
    if (!session?.quick || !choices.length) return ()=>{};
    const doc=parent.ownerDocument;
    const state=shared(session);
    const bar=doc.createElement('div'), result=doc.createElement('div');
    bar.className=readFloor?'amin-floor-quick':'row';
    result.className=readFloor?'amin-floor-result':'row sub';
    result.setAttribute('aria-live','polite');
    const prefix=readFloor?'floor-quick-':'home-quick-';
    const refresh=()=>{for (const update of state.updates) update();};
    const controls=[];
    function button(container,key,title,run) {
        const el=doc.createElement('button');
        el.textContent=title;el.type='button';el.dataset.testid=prefix+key;
        el.onclick=async()=>{
            if (state.busy || !el.isConnected) return;
            state.busy=true;refresh();
            try {await run();}
            catch (error) { state.error=error.message || '快捷操作未完成。'; }
            finally {state.busy=false;refresh();}
        };
        container.append(el);
        return el;
    }
    for (const item of choices) {
        controls.push(button(bar,item.id,item.label,async()=>{
            state.error='';
            state.receipt=null;
            const floor=readFloor?.();
            floor?.assertActive();
            const receipt=await session.quick(item.owner,item.id,{floor});
            state.receipt={...receipt,id:item.id};
        }));
    }
    function update() {
        for (const el of controls) el.disabled=state.busy;
        result.replaceChildren();
        try { state.receipt?.check?.(); }
        catch { state.receipt=null; }
        const receipt=state.receipt;
        const visible=receipt && choices.some(c=>c.id===receipt.id);
        const text=state.busy?'正在处理…':state.error || (visible ? receipt.message : '');
        result.hidden=!text;
        if (!text) return;
        const message=doc.createElement('span');
        message.textContent=text;
        result.append(message);
        if (!visible || state.busy) return;
        if (receipt.append) button(result,'append','追加到输入框',async()=>{
            state.error='';
            readFloor?.().assertActive();
            await receipt.append();
            receipt.append=null;
            receipt.message+=' · 已追加，尚未发送';
        });
        if (receipt.undo) button(result,'undo','撤销时间变化',async()=>{
            state.error='';
            readFloor?.().assertActive();
            if (await receipt.undo()) state.receipt={id:receipt.id,check:receipt.check,message:'已撤销时间变化。'};
        });
    }
    state.updates.add(update);
    parent.append(bar,result);
    update();
    return ()=>state.updates.delete(update);
}
