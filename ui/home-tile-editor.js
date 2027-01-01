import { extraIcons, paintTile, tileScales, validColor } from './home-tile-style.js';
import { thumbnail, tileImageLimit, tileImages, tilePictures } from './home-media.js';

// Keep the selected entry by object identity so that copying, deleting or
// rearranging a neighbouring shortcut never changes the subject of an edit.
export function editTileLooks(ui, draft, items, section, select, signal, save) {
    const apps = items.filter(app => app.enabled && app.compatible || draft.tileLooks[app.id]);
    if (!apps.length && !draft.tiles.length) return;
    const { box, button, element, label, picture, document } = ui;
    const area = section('磁贴外观');
    const chat = ui.chatKey?.();
    const top = box('desk-options'), target = box('stack'), controls = box('desk-options');
    const preview = box('desk-tile-sample'), colors = box('desk-tile-colors');
    const note = element('p','muted'), usage = element('p','muted');
    note.setAttribute('role','status');
    note.dataset.testid = 'tile-image-note';
    const actions = box('row');
    const input = element('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp';
    input.hidden = true;
    input.dataset.testid = 'tile-image-file';
    const pictures = tilePictures(document, chat, () => {
        note.textContent = '本机图片不可用，请重新选择或移除。';
    });
    const shell = ui.content.closest('.window');
    const observer = new document.defaultView.MutationObserver(() => pictures.visible(!shell.hidden));
    observer.observe(shell,{attributes:true,attributeFilter:['hidden']});
    signal.addEventListener('abort',() => { observer.disconnect(); pictures.clear(); }, {once:true});
    const icons = { '':'跟随应用', ...extraIcons, ...Object.fromEntries(items.filter(m=>m.icon).map(m=>[m.icon,m.name])) };
    let current, imageId, generation = 0;
    const look = () => (current.tile ? current.tile.look : draft.tileLooks[current.id]) || {};
    function replace(value) {
        if (current.tile) current.tile.look = value;
        else if (Object.keys(value).length) draft.tileLooks[current.id] = value;
        else delete draft.tileLooks[current.id];
    }
    function set(name,value) {
        const next = { ...look() };
        if (value) next[name] = value;
        else delete next[name];
        replace(next);
        paint();
    }
    function paint() {
        const style = look(), tile = current.tile || {};
        const app = items.find(item=>item.id===current.id);
        const title = label(tile.label || app.name);
        const badge = picture({ ...app, icon:style.icon || app.icon, color:tile.iconColor || tile.color || app.color });
        const old = preview.querySelector('.desk-tile-photo');
        const same = style.image?.id === imageId;
        if (!same) pictures.clear();
        preview.className = 'desk-app desk-card desk-tile-sample ' + (tile.size || 'normal');
        preview.removeAttribute('style');
        preview.dataset.tone = tile.tone || 'normal';
        preview.dataset.color = tile.color || app.color;
        preview.replaceChildren(badge,title);
        if (old && same) preview.append(old);
        paintTile(preview,style,draft,title,badge,pictures);
        imageId = style.image?.id;
        pictures.visible(!shell.hidden);
        remove.hidden = !imageId;
        const count = tileImages(draft).size;
        usage.textContent = '本聊天已用 ' + count + ' / ' + tileImageLimit + ' 张。只在本机保存缩图，复制入口共用一张。原图限 12 MB。';
        clear.hidden = count === 0;
    }
    function swatch(key,name,initial) {
        const row = box('desk-swatch'), check = element('input'), picker = element('input');
        const text = element('label','check');
        check.type = 'checkbox';
        check.dataset.testid = 'tile-custom-' + key;
        check.checked = !!look()[key];
        picker.type = 'color';
        picker.setAttribute('aria-label', '磁贴' + name);
        picker.dataset.testid = 'tile-color-' + key;
        picker.value = look()[key] || initial;
        picker.disabled = !check.checked;
        check.onchange = () => {
            picker.disabled = !check.checked;
            set(key,check.checked ? picker.value : '');
        };
        picker.oninput = () => {
            if (check.checked && validColor(picker.value)) set(key,picker.value);
        };
        text.append(check,label(name));
        row.append(text,picker);
        return row;
    }
    function draw() {
        generation++;
        note.textContent = '';
        const style = look();
        controls.replaceChildren(
            select('本块内容大小','tile-scale',{'':'跟随统一',...tileScales}, style.scale ?? '', raw=>set('scale',Number(raw))),
            select('本块图标','tile-icon',icons,style.icon || '',raw=>set('icon',raw)));
        colors.replaceChildren(swatch('fill','底色','#205954'),swatch('ink','字色','#ffffff'),
            swatch('glyph','图标色','#205954'));
        paint();
    }
    const choose = button('tile-image-pick','选择本机图片',()=>input.click());
    const remove = button('tile-image-remove','移除图片',()=>{
        generation++;
        set('image',null);
        note.textContent = '保存后生效。';
    },'danger-text');
    const reset = button('tile-reset','重置本块',()=>{ replace({}); draw(); },'quiet');
    const clear = button('tile-clear-all','移除所有磁贴图片', async ()=>{
        if (!await ui.confirm({title:'移除本聊天的所有磁贴图片？',description:'保存后删除图片，保留磁贴位置、配色和桌面背景。',
            accept:'移除磁贴图片',signal}) || signal.aborted) return;
        for (const value of [...Object.values(draft.tileLooks),...draft.tiles.map(t=>t.look)]) {
            if (value) delete value.image;
        }
        draw();
    },'danger-text');
    input.onchange = async () => {
        const file = input.files?.[0];
        input.value = '';
        if (!file || signal.aborted || save.disabled) return;
        const started = generation;
        choose.disabled = save.disabled = true;
        note.textContent = '正在本机缩图…';
        try {
            const image = await thumbnail(document,file,signal);
            if (signal.aborted || started !== generation) return;
            const previous = look();
            replace({...previous,image});
            if (tileImages(draft).size > tileImageLimit) {
                replace(previous);
                throw Error('本聊天的磁贴图片已满。请先移除一张不再使用的图片。');
            }
            paint();
            note.textContent = '预览已更新，保存后生效。';
        } catch (error) {
            if (!signal.aborted && started === generation) note.textContent = error.message;
        } finally { if (!signal.aborted) choose.disabled = save.disabled = false; }
    };
    if (chat) actions.append(choose,input,remove);
    actions.append(reset);
    target.append(preview,controls,colors,actions,note);
    if (chat) target.append(usage,clear);
    area.append(top,element('p','muted','缩放只改变图标和文字。重置本块保留名称、尺寸、位置和入口预设。'),target);
    function refresh(selectTile) {
        const entries = [
            ...apps.map(app => ({key:'app:'+app.id,id:app.id,name:app.name + (app.enabled?'':'（未启用）')})),
            ...draft.tiles.map((tile,i)=>({key:'shortcut:'+i,id:tile.id,tile,
                name:'入口 ' + (i+1) + ' · ' + (tile.label || items.find(app=>app.id===tile.id)?.name)})),
        ];
        area.hidden = !entries.length;
        if (!entries.length) { generation++; pictures.clear(); imageId = undefined; return; }
        current = entries.find(entry => selectTile ? entry.tile === selectTile :
            current?.tile ? entry.tile === current.tile : entry.key === current?.key) || entries[0];
        top.replaceChildren(
            select('统一内容大小','tile-scale-all',tileScales,draft.tileScale, raw=>{ draft.tileScale=Number(raw); paint(); }),
            select('调整哪一块','tile-target',Object.fromEntries(entries.map(e=>[e.key,e.name])),current.key,key=>{
                current = entries.find(e=>e.key===key);
                draw();
            }));
        draw();
        if (selectTile) area.scrollIntoView({block:'start'});
    }
    refresh();
    return refresh;
}
