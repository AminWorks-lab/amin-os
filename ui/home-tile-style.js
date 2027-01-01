import { mediaPreference } from './home-media.js';

export const tileScales = Object.fromEntries(Array.from({ length:12 }, (_,index) => {
    const n = 70 + index*5;
    return [n,n + '%'];
}));
export const validScale = value => Number.isInteger(value) && Object.hasOwn(tileScales,value);
export const validColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
export const extraIcons = {home:'桌面',pin:'图钉',orbit:'星环',chat:'对话',link:'链接',storage:'资料库',search:'查找',check:'勾选'};

export function tileLook(raw, items) {
    const result = {};
    if (!raw || typeof raw !== 'object') return result;
    if (validScale(raw.scale)) result.scale = raw.scale;
    if (typeof raw.icon === 'string' && raw.icon && (Object.hasOwn(extraIcons,raw.icon) ||
        items.some(item=>item.icon===raw.icon))) result.icon = raw.icon;
    for (const key of ['fill','ink','glyph']) if (validColor(raw[key])) result[key] = raw[key].toLowerCase();
    const file = mediaPreference(raw.image);
    if (file?.kind === 'image') result.image = file;
    return result;
}

function luminance(color) {
    const channels = color.slice(1).match(/../g).map(s=>parseInt(s,16) / 255)
        .map(s=>s<=0.04045 ? s/12.92 : ((s+0.055)/1.055)**2.4);
    return channels[0]*0.2126 + channels[1]*0.7152 + channels[2]*0.0722;
}
export function textPair(color) {
    return luminance(color) > 0.179 ? 'black' : 'white';
}
export function readable(ink,fill) {
    const x = luminance(ink), y = luminance(fill);
    return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05) >= 4.5;
}

// Apply only validated scalar values. An image is a separate local blob
// loaded by tilePictures and cannot be supplied as a CSS expression.
export function paintTile(node, look, prefs, title, icon, pictures) {
    const { fill, ink, glyph, image } = look;
    node.classList.add('desk-tile');
    title.classList.add('desk-tile-copy');
    node.style.setProperty('--tile-scale', String((look.scale ?? prefs.tileScale ?? 100) / 100));
    if (fill) {
        node.style.background = fill;
        node.classList.add('desk-tile-painted');
        if (!ink) title.style.color = textPair(fill);
    }
    if (ink) {
        title.style.color = ink;
        if (!fill || !readable(ink,fill)) title.style.background = textPair(ink);
    }
    if (glyph) {
        icon.style.color = glyph;
        icon.style.background = textPair(glyph);
    }
    if (image) {
        title.style.color = ink || 'white';
        title.style.background = ink ? textPair(ink) : 'rgb(12 23 31 / .83)';
        node.classList.add('desk-tile-painted');
        pictures.add(node,image);
    }
    if (title.style.background) title.classList.add('desk-tile-tag');
}
