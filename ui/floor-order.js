export function movedFloorOrder(order,source,target) {
    const next=[...order], a=next.indexOf(source), b=next.indexOf(target);
    if (a<0 || b<0 || a===b) return next;
    next.splice(a,1);
    next.splice(b,0,source);
    return next;
}

// Pointer capture keeps the drag on its initial button even over wrapped rows.
// Do not turn a cancelled drag into a delayed click on a different application.
export function floorSort(node,{order,reveal,save,report}) {
    const win=node.ownerDocument.defaultView;
    let drag, busy=false;
    function clear() {
        if (!drag) return;
        win.clearTimeout(drag.timer);
        drag.start.removeAttribute('data-moving');
        drag.target?.removeAttribute('data-drop');
        drag=null;
    }
    async function move(source,target) {
        if (busy || !target || source===target) return;
        busy=true;
        try {await save(movedFloorOrder(order,source,target),source);}
        catch(error){report(error);}
        finally {busy=false;}
    }
    function bind(button,id) {
        let suppress=false;
        button.title='长按拖动排序，或按 Alt + 方向键。';
        button.setAttribute('aria-keyshortcuts','Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown');
        const click=button.onclick;
        button.onclick=event=>{
            const allowed=!suppress || event?.detail===0;
            suppress=false;
            if (allowed) return click(event);
        };
        button.onkeydown=event=>{
            if (event.key==='Escape' && drag) {clear();event.stopPropagation();return;}
            if (!event.altKey || event.ctrlKey || event.metaKey) return;
            const index=order.indexOf(id);
            const at={ArrowLeft:index-1,ArrowUp:index-1,ArrowRight:index+1,ArrowDown:index+1,Home:0,End:order.length-1};
            if (!Object.hasOwn(at,event.key)) return;
            event.preventDefault();event.stopPropagation();
            void move(id,order[at[event.key]]);
        };
        button.onpointerdown=event=>{
            if (busy || drag || event.button!==0 || event.isPrimary===false) return;
            suppress=false;
            const current=drag={start:button,pointer:event.pointerId,x:event.clientX,y:event.clientY};
            button.setPointerCapture?.(event.pointerId);
            current.timer=win.setTimeout(()=>{
                if (drag!==current || !node.isConnected) return;
                current.started=true;
                suppress=true;
                button.dataset.moving='true';
                reveal();
            },430);
        };
        button.oncontextmenu=event=>{if (drag) event.preventDefault();};
        button.onpointermove=event=>{
            if (!drag || drag.pointer!==event.pointerId || drag.start!==button) return;
            if (!drag.started) {
                if (Math.hypot(event.clientX-drag.x,event.clientY-drag.y)>9) {suppress=true;clear();}
                return;
            }
            event.preventDefault();
            drag.target?.removeAttribute('data-drop');
            drag.target=[...node.querySelectorAll('button[data-amin-app]')].find(el=>{
                const box=el.getBoundingClientRect();
                return box.width>0 && event.clientX>=box.left && event.clientX<=box.right &&
                    event.clientY>=box.top && event.clientY<=box.bottom;
            });
            if (drag.target) drag.target.dataset.drop='true';
        };
        button.onpointerup=event=>{
            if (!drag || event.pointerId!==drag.pointer || drag.start!==button) return;
            const target=drag.started && drag.target?.dataset.aminApp;
            clear();
            if (target) void move(id,target);
        };
        button.onpointercancel=button.onlostpointercapture=event=>{
            if (drag?.pointer===event.pointerId) clear();
        };
    }
    return {bind,dispose:clear};
}
