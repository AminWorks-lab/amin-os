// Fresh, isolated preview context only. Generate the raster locally.
async () => {
    const assert = (ok,why) => { if (!ok) throw Error('磁贴验收失败 · '+why); };
    async function wait(fn,name) {
        const end = performance.now()+6500;
        while (performance.now()<end) {
            const result=fn();
            if (result) return result;
            await new Promise(done=>setTimeout(done,35));
        }
        throw Error('磁贴验收超时 · '+name);
    }
    const root=await wait(()=>document.querySelector('#amin-platform')?.shadowRoot,'工作台');
    const room=id=>document.querySelector('[data-room="'+id+'"]');
    assert(root.querySelector('.heading .badge')?.textContent==='预览' && room('t') && room('b'),'仅限独立预览');
    const find=id=>root.querySelector('[data-testid="'+id+'"]');
    const ready=id=>wait(()=>{
        const node=find(id);
        return node && node.getClientRects().length && !node.disabled && node;
    },id);
    const click=async id=>(await ready(id)).click();
    async function set(id,value) {
        const el=await ready(id);
        el.value=value;
        assert(el.value===String(value),'可选值 '+id);
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
    }
    async function settle() {
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
        for (const el of root.querySelectorAll('.content,.desk-app,.desk-options,.desk-tile-colors,.desktop-grid')) {
            if (el.getClientRects().length) assert(el.scrollWidth<=el.clientWidth+1,el.className+' 横向溢出');
        }
        for (const grid of root.querySelectorAll('.desktop-grid')) {
            const previous=[];
            for (const child of grid.children) {
                const rect=child.getBoundingClientRect();
                for (const other of previous) {
                    assert(rect.top>=other.bottom || rect.left>=other.right || rect.right<=other.left || rect.bottom<=other.top,
                        '相邻磁贴重叠');
                }
                previous.push(rect);
            }
        }
    }
    function upload(file) {
        const data = new DataTransfer();
        data.items.add(file);
        const field=find('tile-image-file');
        field.files=data.files;
        field.dispatchEvent(new Event('change'));
        return ready('desktop-save');
    }
    const canvas=document.createElement('canvas');
    canvas.width=1000;
    canvas.height=500;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='rgb(97 115 87)';
    ctx.fillRect(0,0,1000,500);
    const data=await new Promise(done=>canvas.toBlob(done,'image/png'));
    const image=new File([data],'sample.png',{type:'image/png'});
    const photo=id=>wait(()=>{
        const img=find(id)?.querySelector('.desk-tile-photo');
        return img?.naturalWidth && img;
    }, '本地图片 '+id);
    const scale=id=>find(id).style.getPropertyValue('--tile-scale');
    const positions=()=>['open-writing','open-status','shortcut-0','shortcut-1'].map(id=>{
        const node=find(id);
        return [node.offsetLeft,node.offsetTop,node.offsetWidth,node.offsetHeight].join(',');
    }).join('|');
    function count() {
        return new Promise((resolve,reject)=>{
            const req=indexedDB.open('amin-desktop-backgrounds-v1',1);
            req.onsuccess=()=>{
                const db=req.result;
                const cursor=db.transaction('media').objectStore('media').count();
                cursor.onsuccess=()=>{ db.close(); resolve(cursor.result); };
                cursor.onerror=()=>{ db.close(); reject(cursor.error); };
            };
            req.onerror=()=>reject(req.error);
        });
    }

    await ready('install-writing');
    room('t').click();
    await ready('open-status');
    await click('desktop-edit');
    await set('desktop-zoom','120');
    await set('desktop-columns','6');
    await click('shortcut-add');
    await set('shortcut-name-0','很长的快捷方式名称用于验证内容不会越过相邻入口');
    await set('shortcut-row-0','1');
    await set('shortcut-column-0','2');
    await click('shortcut-look-0');
    await upload(new File(['https://example.invalid/view'],'fake.png',{type:'image/png'}));
    assert(!find('tile-image-remove').getClientRects().length,'拒绝伪装图片');
    await upload(image);
    await ready('tile-image-remove');
    await click('shortcut-copy-0');
    await set('shortcut-size-1','small');
    await click('desktop-save');
    const first=await photo('shortcut-0'), second=await photo('shortcut-1');
    assert(first.naturalWidth===640 && first.naturalHeight===320,'只保留缩图');
    assert(first.src===second.src && first.src.startsWith('blob:') && await count()===1,'复制共用同一份图片');
    await settle();
    const before=positions();
    await click('desktop-edit');
    assert(!first.hasAttribute('src') && !second.isConnected,'退出桌面释放预览资源');
    await set('tile-target','app:amin.writing');
    await set('tile-scale-all',85);
    await set('tile-scale',125);
    await set('tile-icon','pin');
    for (const [key,value] of [['fill','#324672'],['ink','#f0fff0'],['glyph','#105236']]) {
        await click('tile-custom-'+key);
        await set('tile-color-'+key,value);
    }
    await upload(image);
    await click('shortcut-look-0');
    await set('tile-scale',70);
    await click('shortcut-look-1');
    await set('tile-scale',125);
    await settle();
    await click('desktop-save');
    const primary=await photo('open-writing');
    await photo('shortcut-1');
    await settle();
    assert(before===positions(),'缩放没有改变相邻磁贴位置');
    assert(scale('open-writing')==='1.25' && scale('open-status')==='0.85','本块缩放覆盖统一值');
    assert(scale('shortcut-0')==='0.7' && scale('shortcut-1')==='1.25','两个入口互不影响');
    assert(getComputedStyle(find('open-writing')).backgroundColor==='rgb(50, 70, 114)','独立底色');
    assert(getComputedStyle(find('open-writing').querySelector('.desk-tile-copy')).color==='rgb(240, 255, 240)','独立字色');
    assert(getComputedStyle(find('open-writing').querySelector('.app-icon')).color==='rgb(16, 82, 54)','独立图标色');
    assert(await count()===2,'各入口的图片预算按不同引用计数');
    await click('minimize');
    assert(!primary.hasAttribute('src'),'收起释放本机图片');
    await click('launcher');
    await photo('open-writing');
    room('b').click();
    await click('install-writing');
    await ready('writing-draft');
    await click('nav-home');
    await ready('open-writing');
    assert(scale('open-writing')==='1' && !root.querySelector('.desk-tile-photo'),'切聊天不共享外观和背景');
    room('t').click();
    await photo('open-writing');
    await click('desktop-edit');
    await set('tile-target','app:amin.writing');
    assert(find('tile-icon').value==='pin','自选图标重开保留');
    await click('tile-reset');
    await click('desktop-cancel');
    await photo('open-writing');
    await click('desktop-edit');
    await set('tile-target','app:amin.writing');
    await click('tile-reset');
    await click('shortcut-remove-0');
    await click('desktop-save');
    await photo('shortcut-0');
    assert(scale('open-writing')==='0.85' && !find('open-writing').querySelector('img'),'单独重置跟随统一值');
    await new Promise(done=>setTimeout(done,150));
    assert(await count()===1,'只删未被使用的本机图片');
    await click('desktop-edit');
    await click('tile-clear-all');
    await click('consent-yes');
    await click('desktop-save');
    await ready('shortcut-0');
    await new Promise(done=>setTimeout(done,150));
    assert(await count()===0 && !root.querySelector('.desk-tile-photo'),'最后引用移除后清理完成');
    return '磁贴通过 · 内容缩放、独立图标配色、本机缩图、共享引用、复位与释放、聊天隔离';
}
