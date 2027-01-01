import { byId, check, visible } from './model.js';

function valid(row) {
    return Number.isFinite(row?.x) && Math.abs(row.x)<=100000 &&
        Number.isFinite(row.y) && Math.abs(row.y)<=100000 &&
        Number.isFinite(row.z) && row.z>=.06 && row.z<=215;
}

// View bookmarks live in chat preferences. They cannot select a hidden map or
// change the atlas' actual location, including after a restore or import.
export function readViews(value, prefs) {
    const cameras=new Map(), selections=new Map();
    if (!Array.isArray(prefs?.views)) return { cameras, selections };
    for (const row of prefs.views.slice(-64)) {
        const m=byId(value.maps,row?.id);
        if (!m || row.mode!==m.mode || !valid(row) || !visible(value,m)) continue;
        cameras.set(m.id,{x:row.x,y:row.y,z:row.z});
        selections.set(m.id,byId(m.nodes,row.selected)?.found ? row.selected : '');
    }
    return { cameras, selections };
}

export function saveView(prefs,m,camera,selected) {
    check(valid(camera),'请在画布显示后调整视野再保存。');
    const {x,y,z}=camera;
    const rows=Array.isArray(prefs?.views) ? prefs.views : [];
    const current={id:m.id,mode:m.mode,x,y,z,selected:byId(m.nodes,selected)?.found ? selected : ''};
    return {...prefs,views:[...rows.filter(row=>row?.id!==m.id).slice(-63),current]};
}
