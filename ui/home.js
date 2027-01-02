// No imports from applications. Queries over the package list never read a chat or load a package.
import { quickPreferences } from './quick-actions.js';
import { readStyle, finishes, masks, tileOpacity, tones } from './home-window.js';
import { columnChoices, readAnchor, maxCollections } from './home-layout.js';
import { mediaPreference } from './home-media.js';
import { tileLook, validScale } from './home-tile-style.js';
import { readStart } from './start-layout.js';
export const themes = { auto: 'Windows 10', light: '浅色', dark: '深色', indigo: '靛蓝', paper: '纸页' };
export const backdrops = { none: '纯色', paper: '方格', aurora: '晨雾', petals: '落樱' };
export const colors = { jade: '玉绿', apricot: '杏橙', sky: '天蓝', lilac: '丁香', rose: '蔷薇', sand: '麦穗', aqua: '湖水', slate: '石青' };
export const scales = [90, 100, 110, 120];
export const tileSizes = { normal: '标准', wide: '宽幅', small: '紧凑' };
export const tileLimit = 48;
export const liveLimit = 6;
export function liveSelection(rows, items) {
    const valid = new Set(items.filter(item => item.stores?.includes('progress')).map(item => item.id));
    const selected = [];
    for (const row of Array.isArray(rows) ? rows : []) {
        if (!valid.has(row?.id) || typeof row.key !== 'string' || !row.key.trim() || row.key.length > 200) continue;
        const { id, key } = row;
        if (!selected.some(tile => tile.id === id && tile.key === key)) selected.push({ id, key });
        if (selected.length === liveLimit) break;
    }
    return selected;
}
export function visibleTiles(selection, rows, items) {
    const output = [];
    for (const [index, tile] of selection.entries()) {
        const app = items.find(m => m.id === tile.id && m.enabled && m.compatible);
        const row = rows.find(r => r?.id === tile.id && r.key === tile.key);
        if (app && typeof row?.title === 'string' && typeof row.text === 'string') {
            output.push({ index, app, key:tile.key, title: row.title.slice(0, 80), text: row.text.slice(0, 160) });
        }
    }
    return output;
}
export const visual = id => id.split('.').at(-1);
const choice = (table, value, fallback) => typeof value === 'string' && Object.hasOwn(table, value) ? value : fallback;
const zoom = value => scales.includes(value) ? value : 100;

export function readDesktop(source, items) {
    const value = source && typeof source === 'object' ? source : {};
    const keys = new Set(items.map(m => m.id));
    const unique = ids => [...new Set(Array.isArray(ids) ? ids.filter(id => keys.has(id)) : [])];
    const order = unique(value.order);
    const collections = (Array.isArray(value.collections) ? value.collections : []).slice(0,maxCollections)
        .map((item,i) => ({ name: (typeof item?.name === 'string' ? item.name.trim().slice(0,18) : '') || '分组 ' + (i + 1),
            ids:unique(item?.ids) }));
    const known = new Set(order);
    for (const id of keys) if (!known.has(id)) order.push(id);
    const tiles = (Array.isArray(value.tiles) ? value.tiles : []).filter(tile => keys.has(tile?.id))
        .slice(0, tileLimit).map(tile => ({
            id: tile.id, label: typeof tile.label === 'string' ? tile.label.trim().slice(0, 32) : '',
            color: choice(colors, tile.color, ''), size: choice(tileSizes, tile.size, 'normal'),
            tone: choice(tones, tile.tone, 'normal'), iconColor:choice(colors,tile.iconColor,''),
            ...readAnchor(tile), look:tileLook(tile.look,items),
        }));
    const overrides = {}, tileLooks = {};
    for (const id of keys) {
        const look = tileLook(value.tileLooks?.[id],items);
        if (Object.keys(look).length) tileLooks[id] = look;
        const override = value.overrides?.[id];
        if (!override) continue;
        const selected = choice(themes, override.theme, '');
        const scale = scales.includes(override.zoom) ? override.zoom : null;
        const style = readStyle(override,true);
        if (selected || scale || Object.keys(style).length) overrides[id] = { theme: selected, zoom: scale, ...style };
    }
    return {
        theme: choice(themes, value.theme, 'auto'), start: readStart(value.start, items),
        tileLooks, tileScale:validScale(value.tileScale) ? value.tileScale : 100,
        ...readStyle(value), finish:choice(finishes,value.finish,'flat'),
        mask:typeof value.mask==='number' && Object.hasOwn(masks,value.mask) ? value.mask : 65,
        tileOpacity:typeof value.tileOpacity==='number' && Object.hasOwn(tileOpacity,value.tileOpacity) ? value.tileOpacity : 100,
        columns:typeof value.columns==='number' && Object.hasOwn(columnChoices,value.columns) ? value.columns : 0,
        collections, media:mediaPreference(value.media), motionPaused:value.motionPaused === true,
        summaryMode:['count','sum'].includes(value.summaryMode) ? value.summaryMode : 'none',
        summaryName: typeof value.summaryName === 'string' ? value.summaryName.trim().slice(0,18) : '',
        backdrop: choice(backdrops, value.backdrop, 'none'), zoom: zoom(value.zoom), wide: value.wide === true,
        floorAlign: ['start','center','end'].includes(value.floorAlign) ? value.floorAlign : 'start',
        floorCount: [2,3,4,6,99].includes(value.floorCount) ? value.floorCount : 4,
        latestOnly: value.latestOnly === true,
        floorSaves: value.floorSaves !== false,
        deferSetup: value.deferSetup === true,
        floorMode: value.floorMode === 'window' ? 'window' : 'inline',
        floorPanelMode: value.floorPanelMode === 'multiple' ? 'multiple' : 'single',
        floorWindows: value.floorMode !== 'window', floorOrder: unique(value.floorOrder),
        quickActions: quickPreferences(value.quickActions),
        order, pins: unique(value.pins), tiles, overrides, live: liveSelection(value.live, items),
        latest: unique(value.latest).filter(id => items.some(item => item.id === id && item.floor)),
    };
}

export function arrangeApps(items, prefs) {
    const available = new Map(items.filter(m => m.enabled && m.compatible).map(m => [m.id, m]));
    const apps = prefs.order.map(id => available.get(id)).filter(Boolean);
    const pinned = new Set(prefs.pins);
    return { apps, favorites: apps.filter(m => pinned.has(m.id)),
        latest: apps.filter(m => m.floor && m.floorVisible && prefs.latest.includes(m.id)),
        tiles: prefs.tiles.flatMap((tile, index) => available.has(tile.id) ?
            [{ ...tile, index, app: available.get(tile.id) }] : []) };
}

// Slots of disabled packages don't change when sorting the active subset.
export function reorder(order, visible, source, target) {
    const ids = new Set(visible);
    const list = order.filter(id => ids.has(id));
    const start = list.indexOf(source), end = list.indexOf(target);
    if (start < 0 || end < 0 || start === end) return order;
    list.splice(end, 0, ...list.splice(start, 1));
    let index = 0;
    return order.map(id => ids.has(id) ? list[index++] : id);
}

export const category = item => item.category || (item.stores?.includes('progress') ? '进度' : '工具');
const folded = text => String(text || '').normalize('NFKC').toLowerCase().trim();
export function findApps(items, { query = '', group = '', filter = 'all' } = {}) {
    const keywords = folded(query).split(/\s+/u).filter(Boolean);
    const results = [];
    for (const app of items) {
        if (group && group !== category(app)) continue;
        if ((filter === 'installed' && !app.installed) || (filter === 'new' && app.installed) ||
            (filter === 'disabled' && !(app.installed && !app.enabled))) continue;
        const label = folded(app.name);
        const haystack = folded([label, app.id, category(app), app.description, app.floor?.label].join(' '));
        if (!keywords.every(term => haystack.includes(term))) continue;
        const score = !keywords.length || label === folded(query) ? 0 : label.startsWith(keywords[0]) ? 1 :
            keywords.every(term => label.includes(term)) ? 2 : 3;
        results.push({ app, score });
    }
    return results.sort((a,b) => a.score - b.score).map(hit => hit.app);
}

export function groupResults(entries, apps) {
    const grouped = new Map();
    for (const app of apps) if (app.enabled && app.compatible) grouped.set(app.id, {app, rows: []});
    for (const row of Array.isArray(entries) ? entries : []) {
        const bucket = grouped.get(row?.id);
        if (bucket && typeof row.title === 'string' && typeof row.text === 'string') {
            const result = { title: row.title.slice(0,160), text: row.text.slice(0,400) };
            if (typeof row.ref === 'string' && row.ref.trim() && row.ref.length <= 200) result.ref = row.ref;
            bucket.rows.push(result);
        }
    }
    return [...grouped.values()].filter(group => group.rows.length);
}

// Results are ephemeral. A subsequent query, scope change or unmount invalidates the
// request even for providers which cannot stop their own computation immediately.
export function searchTask() {
    let current;
    function cancel() { current?.abort(); current = null; }
    return {
        cancel,
        async run(query, provider, receive, reject) {
            cancel();
            const token = current = new AbortController();
            try {
                const rows = await provider(query, token.signal);
                if (!token.signal.aborted) receive(rows);
            } catch (error) {
                if (!token.signal.aborted) reject(error);
            } finally { if (token === current) current = null; }
        },
    };
}
