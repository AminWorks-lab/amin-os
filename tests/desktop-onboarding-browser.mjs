// A fresh isolated preview, never a real account or a populated preview.
async () => {
    const ensure = (ok, label) => { if (!ok) throw Error('首次使用验收失败 · ' + label); };
    async function wait(check, label) {
        const end = performance.now()+8000;
        while (performance.now()<end) {
            const result = check();
            if (result) return result;
            await new Promise(done=>setTimeout(done,30));
        }
        throw Error('首次使用验收超时 · ' + label);
    }
    const root = await wait(()=>document.querySelector('#amin-platform')?.shadowRoot,'桌面');
    const room = id => document.querySelector('[data-room="'+id+'"]');
    ensure(root.querySelector('.heading .badge')?.textContent==='预览' && room('t') && room('a') && room('b'),'只供隔离预览');
    const find = id => root.querySelector('[data-testid="'+id+'"]');
    const ready = id => wait(()=>{
        const node = find(id);
        return node?.getClientRects().length && !node.disabled && node;
    },id);
    const click = async id => (await ready(id)).click();
    function records(inspect = false) {
        return new Promise((resolve,reject)=>{
            const request=indexedDB.open('amin-os-platform-preview-v1',1);
            request.onerror=()=>reject(request.error);
            request.onsuccess=()=>{
                const db=request.result;
                const store=db.transaction('chats').objectStore('chats');
                const count=store.count();
                count.onsuccess=()=>{
                    if (!inspect || count.result!==1) { db.close(); resolve({count:count.result}); return; }
                    const first=store.openCursor();
                    first.onsuccess=()=>{ db.close(); resolve({count:1,value:first.result.value}); };
                    first.onerror=()=>{ db.close(); reject(first.error); };
                };
            };
        });
    }
    await ready('desktop-later');
    ensure((await records()).count===0,'打开空桌面不产生记录，请使用全新预览');
    ensure(!find('desktop-history'),'空聊天隐藏进度');
    const host = window.SillyTavern.getContext();
    const original = JSON.stringify([host.chat,host.chatMetadata]);
    await click('desktop-later');
    await ready('desktop-market');
    const {count,value} = await records(true);
    ensure(count===1 && JSON.stringify(value.appearance)==='{"deferSetup":true}','只保存本聊天的稍后选择');
    ensure(!value.progress && ['apps','data','grants','preferences'].every(key=>!Object.keys(value[key]||{}).length),
        '空聊天无业务数据和授权');
    ensure(JSON.stringify([host.chat,host.chatMetadata])===original,'酒馆消息和元数据保持不变');
    ensure(!find('install-writing') && !find('desktop-history'),'收起首启选装');
    await click('desktop-market');
    await ready('install-writing');
    await click('nav-home');
    await ready('desktop-reselect');
    room('b').click();
    await ready('desktop-later');
    ensure((await records()).count===1,'其他聊天不受影响');
    room('a').click();
    await click('desktop-reselect');
    await ready('desktop-later');
    await click('install-writing');
    await ready('writing-draft');
    await click('nav-home');
    await ready('open-writing');
    ensure(!find('desktop-history'),'仅写作不显示进度入口');
    room('t').click();
    await ready('desktop-history');
    const floorHistory = ()=>document.querySelectorAll('#chat [data-testid="floor-history"]');
    await wait(()=>floorHistory().length===1,'仅最新楼的历史入口');
    await click('minimize');
    const key=floorHistory()[0];
    const row=key.closest('.mes');
    ensure(row===Array.from(document.querySelectorAll('#chat .mes')).at(-1),'历史入口在最新消息');
    key.click();
    const panel=await wait(()=>row.querySelector('.amin-floor-stack > [data-floor-window="history"]'),'楼内历史面板');
    await wait(()=>panel.shadowRoot.querySelector('[data-testid="progress-history"]')?.getClientRects().length,'楼内历史记录');
    ensure(!row.querySelector('.mes_text').contains(panel) && !find('progress-history'),'历史独立于正文及主窗');
    ensure(find('launcher').getAttribute('aria-expanded')==='false','打开历史不唤起桌面');
    key.click();
    ensure(panel.hidden && key.getAttribute('aria-expanded')==='false','再次点击收起历史');
    key.click();
    ensure(!panel.hidden && panel.isConnected,'重新展开同一个历史面板');
    await click('launcher');
    await click('desktop-edit');
    ensure(find('desktop-floor-saves').checked,'楼层存档默认显示');
    await click('desktop-floor-saves');
    await click('desktop-save');
    await ready('desktop-history');
    await wait(()=>floorHistory().length===0 && !panel.isConnected,'楼层入口关闭并释放面板');
    await click('desktop-history');
    await ready('progress-history');
    await click('nav-home');
    await click('desktop-edit');
    ensure(!find('desktop-floor-saves').checked,'楼层偏好保留');
    await click('desktop-floor-saves');
    await click('desktop-save');
    await wait(()=>floorHistory().length===1,'楼层入口恢复');
    return '首次使用通过 · 延后选装、空聊天不写入、按聊隔离、桌面和最新楼存档入口';
}
