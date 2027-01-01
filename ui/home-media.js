// Local backgrounds have a separate lifetime from chat exports. The draft-only
// file is never part of saved app content, JSON, backup or model input.
const pending = Symbol('selected file');
const imageLimit = 12 * 1024 * 1024, videoLimit = 64 * 1024 * 1024;
const formats = ['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/webm'];
export const tileImageLimit = 16;
const thumbnailLimit = 512 * 1024;

function stage(blob,kind) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('');
    const ref = {id,kind};
    Object.defineProperty(ref,pending,{value:blob});
    return ref;
}

export function mediaPreference(item) {
    if (!item || !['image','video'].includes(item.kind) ||
        typeof item.id !== 'string' || !/^[a-f0-9]{32}$/.test(item.id)) return null;
    const result = { id:item.id, kind:item.kind };
    if (item[pending]) Object.defineProperty(result, pending, { value:item[pending] });
    return result;
}

export async function mediaKind(file) {
    if (!(file instanceof Blob) || !formats.includes(file.type)) throw Error('请选择 PNG、JPEG、WebP、MP4 或 WebM 文件。');
    const image = file.type.startsWith('image/');
    if (!file.size || file.size > (image ? imageLimit : videoLimit)) throw Error('图片限 12 MB，视频限 64 MB，不能使用空文件。');
    const bytes = new Uint8Array(await file.slice(0,32).arrayBuffer());
    const prefix = (...values) => values.every((n,i) => n === bytes[i]);
    const word = start => String.fromCharCode(...bytes.slice(start,start+4));
    const valid = {
        'image/png':prefix(137,80,78,71,13,10,26,10) && word(12) === 'IHDR',
        'image/jpeg':prefix(255,216,255),
        'image/webp':word(0) === 'RIFF' && word(8) === 'WEBP' && word(12).startsWith('VP8'),
        'video/mp4':word(4) === 'ftyp',
        'video/webm':prefix(26,69,223,163),
    };
    if (!valid[file.type]) throw Error('文件内容与格式不匹配。请选择本机图片或视频。');
    return image ? 'image' : 'video';
}

function database(chat, id, operation, value, signal) {
    return new Promise((resolve, reject) => {
        if (!chat || signal?.aborted) { reject(Error('聊天已经切换。')); return; }
        const request = indexedDB.open('amin-desktop-backgrounds-v1', 1);
        let connection, transaction, done = false;
        const fail = () => {
            if (done) return;
            try { transaction?.abort(); } catch { /* transaction already finished */ }
            finish(Error('无法访问本机背景，请检查浏览器存储权限和可用空间。'));
        };
        const timer = setTimeout(fail, 8000);
        function finish(error, data) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', fail);
            connection?.close();
            if (error) reject(error);
            else resolve(data);
        }
        signal?.addEventListener('abort', fail, {once:true});
        request.onupgradeneeded = () => request.result.createObjectStore('media');
        request.onblocked = request.onerror = fail;
        request.onsuccess = () => {
            connection = request.result;
            if (done) { connection.close(); return; }
            try {
                transaction = connection.transaction('media', operation === 'get' ? 'readonly' : 'readwrite');
                const store = transaction.objectStore('media');
                let job;
                if (operation === 'get') job = store.get([chat,id]);
                else if (operation === 'put') for (const [key,blob] of value) store.put(blob,[chat,key]);
                else if (operation === 'delete') for (const key of value) store.delete([chat,key]);
                transaction.oncomplete = () => finish(null,job?.result);
                transaction.onabort = transaction.onerror = fail;
            } catch { fail(); }
        };
    });
}

function mediaElement(document, kind, blob) {
    const media = document.createElement(kind === 'image' ? 'img' : 'video');
    if (kind === 'video') {
        media.defaultMuted = media.muted = media.loop = media.playsInline = true;
        media.disableRemotePlayback = media.disablePictureInPicture = true;
        media.volume = 0;
        media.preload = 'metadata';
    } else media.alt = '';
    media.setAttribute('aria-hidden','true');
    const url = URL.createObjectURL(blob);
    media.src = url;
    let released = false;
    return { media, release() {
        if (released) return;
        released = true;
        media.onerror = null;
        media.pause?.();
        media.removeAttribute('src');
        media.load?.();
        media.remove();
        URL.revokeObjectURL(url);
    } };
}

async function validateLocal(document, kind, file, signal, convert) {
    signal.throwIfAborted();
    const source = mediaElement(document, kind, file);
    try {
        await new Promise((resolve,reject) => {
            let timer;
            const ready = () => finish(true);
            const error = () => finish(false);
            const event = kind === 'image' ? 'load' : 'loadedmetadata';
            const media = source.media;
            function finish(ok) {
                clearTimeout(timer);
                signal.removeEventListener('abort', error);
                media.removeEventListener(event,ready);
                media.removeEventListener('error',error);
                if (ok) resolve();
                else reject(Error('本机无法打开此文件，请检查编码或更换文件。'));
            }
            timer = setTimeout(error,8000);
            media.addEventListener(event, ready);
            media.addEventListener('error', error);
            signal.addEventListener('abort',error,{once:true});
        });
        const media = source.media;
        const pixels = kind === 'image' ? media.naturalWidth * media.naturalHeight : media.videoWidth * media.videoHeight;
        if (!pixels || pixels > (kind === 'image' ? 40000000 : 9000000)) throw Error('分辨率过大或没有可显示的画面。');
        if (convert) return await convert(media);
    } finally { source.release(); }
}

// Only persist the downsampled raster, never a file path, file name, external
// URL, EXIF data, animated source, or a large camera original.
export async function thumbnail(document, file, signal) {
    if (await mediaKind(file) !== 'image') throw Error('磁贴只接受 PNG、JPEG 或 WebP 图片。');
    const small = await validateLocal(document,'image',file,signal,async image => {
        const canvas = document.createElement('canvas');
        const ratio = Math.min(1,640 / Math.max(image.naturalWidth,image.naturalHeight));
        canvas.width = Math.max(1,Math.round(image.naturalWidth*ratio));
        canvas.height = Math.max(1,Math.round(image.naturalHeight*ratio));
        try {
            canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
            const blob = await new Promise(done => canvas.toBlob(done,'image/webp',0.83));
            if (!blob?.size || blob.size > thumbnailLimit) throw Error('缩图超过 512 KB，请换一张较小的图片。');
            return blob;
        } finally { canvas.width = canvas.height = 0; }
    });
    signal.throwIfAborted();
    return stage(small,'image');
}

export function tileImages(value) {
    const result = new Map();
    const looks = [...Object.values(value?.tileLooks ?? {}), ...(Array.isArray(value?.tiles) ? value.tiles.map(tile=>tile?.look) : [])];
    for (const look of looks) {
        const ref = mediaPreference(look?.image);
        if (ref?.kind === 'image') result.set(ref.id,ref);
    }
    return result;
}

function allMedia(value) {
    const refs = tileImages(value), wall = mediaPreference(value?.media);
    if (wall) refs.set(wall.id,wall);
    return refs;
}

// Each DOM lifetime owns one URL per distinct image. Copies share the bytes,
// not a second object URL. Late loads cannot recreate a released image.
export function tilePictures(document, chat, failed = () => {}) {
    const urls = new Set(), queue = new Map();
    let controller;
    function hide() {
        controller?.abort();
        controller = null;
        for (const {nodes} of queue.values()) for (const node of nodes) {
            const img = node.querySelector('.desk-tile-photo');
            if (img) {
                img.onerror = null;
                img.removeAttribute('src');
                img.remove();
            }
        }
        for (const url of urls) URL.revokeObjectURL(url);
        urls.clear();
    }
    async function load({ref,nodes},signal) {
        try {
            const blob = ref[pending] || await database(chat,ref.id,'get',null,signal);
            if (!blob || blob.size>thumbnailLimit || await mediaKind(blob)!=='image') throw Error();
            if (signal.aborted) return;
            const url = URL.createObjectURL(blob);
            urls.add(url);
            for (const node of nodes) {
                if (!node.isConnected) continue;
                const image = document.createElement('img');
                image.className = 'desk-tile-photo';
                image.alt = '';
                image.draggable = false;
                image.onerror = () => {
                    image.remove();
                    if (!signal.aborted) failed();
                };
                image.src = url;
                node.append(image);
            }
        } catch { if (!signal.aborted) failed(); }
    }
    return {
        add(node,image) {
            const ref = mediaPreference(image);
            if (!chat || ref?.kind !== 'image') return;
            if (!queue.has(ref.id) && queue.size < tileImageLimit) queue.set(ref.id,{ref,nodes:new Set()});
            queue.get(ref.id)?.nodes.add(node);
        },
        visible(show) {
            if (!show) return hide();
            if (controller || !queue.size) return;
            controller = new AbortController();
            for (const item of queue.values()) void load(item,controller.signal);
        },
        clear() { hide(); queue.clear(); },
    };
}

export function editMedia(ui, draft, target, signal, save, initial) {
    const original = allMedia(initial);
    const { document, element, button, label, box } = ui;
    const chat = ui.chatKey?.();
    if (!chat) return { commit: (value, accept) => accept(value), reset() {} };
    const file = element('input'), row = box('row'), note = element('p','muted');
    file.type = 'file';
    file.accept = formats.join(',');
    file.hidden = true;
    file.dataset.testid = 'background-file';
    const pick = button('background-pick','选择本机文件', () => file.click());
    const clear = button('background-clear','移除背景', reset,'danger-text');
    const state = label('','muted');
    note.setAttribute('role','status');
    function render() {
        clear.hidden = !draft.media;
        state.textContent = !draft.media ? '' : draft.media.kind === 'image' ? '本机图片' : '静音视频';
    }
    let serial = 0;
    function reset() {
        serial++;
        draft.media = null;
        note.textContent = initial?.media ? '保存后删除本聊天的本机背景。' : '';
        render();
    }
    file.onchange = async () => {
        const selected = file.files?.[0];
        file.value = '';
        if (!selected || signal.aborted || save.disabled) return;
        const current = ++serial;
        pick.disabled = save.disabled = true;
        note.textContent = '正在本机检查文件…';
        try {
            const kind = await mediaKind(selected);
            if (signal.aborted || serial !== current) return;
            const blob = selected.slice(0,selected.size,selected.type);
            await validateLocal(document,kind,blob,signal);
            if (signal.aborted || serial !== current) return;
            draft.media = stage(blob,kind);
            note.textContent = '检查完成，保存后在桌面显示。';
            render();
        } catch (error) {
            if (!signal.aborted && serial === current) note.textContent = error.message;
        } finally {
            if (!signal.aborted) pick.disabled = save.disabled = false;
        }
    };
    row.append(pick,clear,file,state);
    target.append(row, element('p','muted','仅存本机，预览与使用均不上传。图片限 12 MB，静音视频限 64 MB。本机文件优先于预设背景。'), note);
    render();
    async function commit(value, accept) {
        if (tileImages(value).size > tileImageLimit) throw Error('磁贴图片超过本聊天上限，请先移除不需要的图片。');
        const next = allMedia(value), additions = new Map();
        for (const [id,ref] of next) if (ref[pending] && !original.has(id)) additions.set(id,ref[pending]);
        if (additions.size) await database(chat,null,'put',additions,signal);
        try {
            if (signal.aborted) throw Error('聊天已经切换。');
            await accept(structuredClone(value));
        } catch (error) {
            if (additions.size) await database(chat,null,'delete',additions.keys()).catch(() => {});
            throw error;
        }
        const obsolete = [...original.keys()].filter(id=>!next.has(id));
        if (obsolete.length) await database(chat,null,'delete',obsolete);
    }
    return { commit, reset };
}

export function showMedia(ui, prefs, strip, active) {
    const { document, content, button, box, element } = ui;
    const chat = ui.chatKey?.(), local = prefs.media;
    const petals = !local && prefs.backdrop === 'petals';
    if ((!chat || !local) && !petals) return { visible(){}, dispose(){} };
    const reduced = document.defaultView.matchMedia('(prefers-reduced-motion: reduce)');
    const layer = box('desk-wall'), note = element('p','muted');
    note.hidden = true;
    note.setAttribute('role','status');
    content.before(layer);
    content.append(note);
    let source, controller, visible = false, paused = prefs.motionPaused;
    const toggle = button('background-toggle','暂停',() => {
        paused = !paused;
        playback();
    }, 'quiet');
    if (petals || local?.kind === 'video') strip.append(toggle);
    function playback() {
        const stop = !visible || document.hidden || paused || reduced.matches;
        layer.classList.toggle('motion-paused', stop);
        toggle.disabled = reduced.matches;
        toggle.textContent = reduced.matches ? '已减弱动态' : paused ? '播放' : '暂停';
        if (local?.kind !== 'video' || !source) return;
        const media = source.media;
        if (stop) media.pause();
        else media.play().catch(() => {
            if (media !== source?.media || paused || reduced.matches || document.hidden) return;
            paused = true;
            playback();
        });
    }
    function clear() {
        controller?.abort();
        source?.release();
        source = controller = null;
        layer.classList.remove('ready');
        note.hidden = true;
    }
    async function show(value) {
        visible = value;
        if (!value) { clear(); playback(); return; }
        playback();
        if (!local || !active() || controller) return;
        const task = controller = new AbortController();
        const fail = () => {
            if (task.signal.aborted || !active()) return;
            clear();
            note.textContent = '本机背景不可用，请在整理桌面中重新选择或移除。';
            note.hidden = false;
        };
        try {
            const blob = await database(chat,local.id,'get',null,task.signal);
            if (await mediaKind(blob) !== local.kind) throw Error('文件已变化。');
            if (task.signal.aborted || !active()) return;
            source = mediaElement(document,local.kind,blob);
            source.media.onerror = fail;
            layer.append(source.media);
            layer.classList.add('ready');
            playback();
        } catch { fail(); }
    }
    reduced.addEventListener('change', playback);
    document.addEventListener('visibilitychange', playback);
    return { visible:show, dispose(){
        clear();
        layer.remove();
        reduced.removeEventListener('change', playback);
        document.removeEventListener('visibilitychange', playback);
    }};
}
