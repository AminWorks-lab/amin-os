// Evaluate in an isolated fresh preview. Only generated color samples are used.
async () => {
    const wait = async (check, why) => {
        const end = performance.now()+8000;
        while (performance.now()<end) {
            const answer = check();
            if (answer) return answer;
            await new Promise(done=>setTimeout(done,25));
        }
        throw Error('桌面验收超时 · ' + why);
    };
    const assert = (ok,why) => { if (!ok) throw Error('桌面验收失败 · ' + why); };
    const host = await wait(()=>document.querySelector('#amin-platform'), '工作台');
    const root = host.shadowRoot;
    const room = key => document.querySelector('[data-room="'+key+'"]');
    assert(root?.querySelector('.heading .badge')?.textContent==='预览' && room('t') && room('b'), '仅限隔离预览');
    const find = id => root.querySelector('[data-testid="'+id+'"]');
    const ready = id => wait(()=>{
        const node = find(id);
        return node && !node.disabled && node.getClientRects().length && node;
    },id);
    const click = async id => (await ready(id)).click();
    const set = async (id,value) => {
        const input = await ready(id);
        input.value = value;
        assert(input.value === String(value),'选项 ' + id);
        input.dispatchEvent(new Event('input',{bubbles:true}));
        input.dispatchEvent(new Event('change',{bubbles:true}));
    };
    const bounds = () => root.querySelector('.window').getBoundingClientRect();
    const fit = async () => {
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
        for (const node of root.querySelectorAll('.bar,.desk-edit-bar,.content,.desk-options,.desk-positioned,.desk-group-strip')) {
            if (!node.getClientRects().length) continue;
            assert(node.scrollWidth <= node.clientWidth+1, node.className + ' 溢出 ' + (node.scrollWidth-node.clientWidth));
        }
        const rect = bounds();
        assert(rect.left>=-1 && rect.top>=-1 && rect.right<=innerWidth+1 && rect.bottom<=innerHeight+1,'可见窗口');
    };
    await ready('install-writing');
    const startGroup = [...root.querySelectorAll('[data-testid^=start-group-]')].find(node=>node.textContent==='写作');
    startGroup.click();
    assert(!find('install-status') && find('install-reading'), '按类别开始');
    await click('install-selected');
    const list = await ready('consent-choices');
    assert(!list.textContent.includes('状态面板') && list.textContent.includes('写作'), '只勾选本组');
    await click('consent-cancel');
    await ready('install-writing');
    room('t').click();
    await ready('open-status');
    const before = bounds();
    await click('maximize');
    await fit();
    assert(bounds().width>=before.width && host.hasAttribute('data-maximized'),'最大化');
    await click('maximize');
    await fit();
    assert(Math.abs(bounds().width-before.width)<=1,'主窗还原');
    await click('desktop-edit');
    await set('desktop-radius','23');
    await set('desktop-opacity','90');
    await set('desktop-blur','6');
    await set('desktop-finish','outline');
    await set('style-app','amin.status');
    await set('app-radius','0');
    await set('live-source','amin.status');
    await set('live-summary-mode','sum');
    await set('live-summary-name','盘点');
    await click('live-pick');
    await click('consent-yes');
    await click('consent-choice-0');
    await click('consent-yes');
    await ready('live-remove-0');
    await click('collection-add');
    await set('collection-name-0','常查');
    await click('collection-member-0-amin.status');
    await click('collection-member-0-amin.writing');
    await set('desktop-columns','3');
    await click('shortcut-add');
    await set('shortcut-row-0','1');
    await set('shortcut-size-0','wide');
    await set('shortcut-icon-0','rose');
    await set('shortcut-tone-0','brand');
    await click('shortcut-copy-0');
    await set('shortcut-size-1','normal');
    await set('shortcut-row-1','1');
    await set('shortcut-column-1','2');
    await click('desktop-save');
    assert(find('shortcut-status')?.textContent.includes('重叠'),'冲突阻止保存');
    await set('shortcut-row-1','2');
    await fit();
    await click('desktop-save');
    await ready('open-status');
    const total = await ready('live-summary');
    assert(total.textContent.includes('70') && total.textContent.includes('盘点'),'授权摘要');
    await fit();
    const a = find('shortcut-0').getBoundingClientRect(), b = find('shortcut-1').getBoundingClientRect();
    assert(a.bottom<=b.top && a.width>=b.width,'定位排布');
    assert(find('shortcut-0').querySelector('.app-icon').classList.contains('rose'),'图标色');
    await click('collection-0');
    assert(!find('open-reading') && find('open-status') && !find('live-0'),'分组筛选');
    await click('open-status');
    await click('status-tab-edit');
    await ready('progress-state');
    assert(host.style.getPropertyValue('--desk-radius')==='0px','局部外观');
    await click('nav-home');
    assert(host.style.getPropertyValue('--desk-radius')==='23px','全局外观');

    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 90;
    const context = canvas.getContext('2d',{willReadFrequently:true});
    function paint(t) {
        context.fillStyle = 'rgb('+t+' 93 98)';
        context.fillRect(0,0,canvas.width,canvas.height);
    }
    paint(50);
    const upload = async (file) => {
        const dt = new DataTransfer();
        dt.items.add(file);
        const input = find('background-file');
        input.files = dt.files;
        input.dispatchEvent(new Event('change'));
        await ready('desktop-save');
    };
    await click('desktop-edit');
    await upload(new File(['https://example.invalid/file'], 'invalid.png',{type:'image/png'}));
    assert(!find('background-clear').getClientRects().length,'拒绝伪装文件');
    const png = await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    await upload(new File([png],'color.png',{type:'image/png'}));
    await ready('background-clear');
    await click('desktop-save');
    const image = await wait(()=>root.querySelector('.desk-wall img'),'本机背景图');
    assert(image.src.startsWith('blob:'),'仅使用本机地址');
    await click('minimize');
    assert(!image.hasAttribute('src') && !image.isConnected,'收起释放图像');
    await click('launcher');
    await wait(()=>root.querySelector('.desk-wall img'),'再次加载');
    room('b').click();
    await ready('install-writing');
    assert(!root.querySelector('.desk-wall img'),'跨聊天隔离背景');
    room('t').click();
    await wait(()=>root.querySelector('.desk-wall img'),'本机恢复图片');
    let testedVideo = false;
    if (globalThis.MediaRecorder?.isTypeSupported('video/webm;codecs=vp8') && canvas.captureStream) {
        canvas.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:2px;pointer-events:none';
        document.body.append(canvas);
        const stream = canvas.captureStream(0);
        try {
            const recorder = new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});
            const parts = [];
            recorder.ondataavailable = event => parts.push(event.data);
            const ended = new Promise(resolve=>{ recorder.onstop=resolve; });
            recorder.start();
            for (let i=1;i<20;i++) {
                paint(i*10);
                context.getImageData(0,0,1,1);
                stream.getVideoTracks()[0].requestFrame();
                await new Promise(done=>setTimeout(done,75));
            }
            recorder.stop();
            await ended;
            await click('desktop-edit');
            await upload(new File(parts,'colors.webm',{type:'video/webm'}));
            assert(find('background-clear').parentElement.textContent.includes('静音视频'),'生成测试视频');
            await click('desktop-save');
            const video = await wait(()=>root.querySelector('.desk-wall video'),'静音视频');
            assert(video.muted && video.loop && video.volume===0,'静音循环');
            const toggle = find('background-toggle');
            if (!toggle.disabled) {
                await wait(()=>!video.paused,'视频自动播放');
                await click('background-toggle');
                await wait(()=>video.paused,'暂停视频');
                await click('background-toggle');
                await wait(()=>!video.paused,'恢复视频');
            } else assert(video.paused,'减弱动态');
            await click('nav-market');
            assert(video.paused && !video.hasAttribute('src') && !video.isConnected,'离开桌面停止视频并释放资源');
            await click('nav-home');
            testedVideo = true;
        } finally { stream.getTracks().forEach(track=>track.stop()); canvas.remove(); }
    }
    await click('desktop-edit');
    await click('background-clear');
    await click('desktop-save');
    await ready('open-status');
    assert(!root.querySelector('.desk-wall.ready'),'移除本机背景');
    return '桌面通过 · 分类选装、分组、最大化、坐标冲突、授权汇总、局部外观、本机图片' +
        (testedVideo ? '、静音视频与释放' : '（浏览器不能生成视频样本）');
}
