// The start screen is an integer grid. Saved positions are chat preferences,
// never message content. A hidden / uninstalled app keeps its last position.
export const sizes = {
    small: [1, 1, '小'], slimWide: [2, 1, '横条'], slimTall: [1, 2, '竖条'],
    medium: [2, 2, '中'], compactWide: [3, 2, '短宽'], compactTall: [2, 3, '短高'],
    wide: [4, 2, '宽'], tall: [2, 4, '高'],
};
export const maxRows = 256;
export const gap = 6;
export const reserved = ['@history', '@settings', '@market'];
const validSize = key => typeof key === 'string' && Object.hasOwn(sizes, key);
export const dimensions = size => sizes[validSize(size) ? size : 'medium'];
export const orderCells = (a, b) => a.y - b.y || a.x - b.x;
export const bottom = cells => cells.reduce((end, t) => Math.max(end, t.y + dimensions(t.size)[1]), 0);

function inside({ x, y, size }, columns) {
    const [w, h] = dimensions(size);
    return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x + w <= columns && y + h <= maxRows;
}
export function overlaps(a, b) {
    const [aw, ah] = dimensions(a.size), [bw, bh] = dimensions(b.size);
    return a.x < b.x + bw && b.x < a.x + aw && a.y < b.y + bh && b.y < a.y + ah;
}
export function readStart(raw, items) {
    const columns = raw?.columns === 4 ? 4 : 6;
    const scale = Number.isInteger(raw?.scale) && raw.scale >= 70 && raw.scale <= 100 ? raw.scale : 100;
    const allowed = new Set([...items.map(item => item.id), ...reserved]);
    const cells = [];
    for (const t of Array.isArray(raw?.cells) ? raw.cells : []) {
        if (!allowed.has(t?.id) || !validSize(t.size)) continue;
        const cell = { id: t.id, size: t.size };
        if (inside(t, columns)) Object.assign(cell, { x: t.x, y: t.y });
        if (typeof t.label === 'string' && t.label.trim()) cell.label = t.label.trim().slice(0, 32);
        cells.push(cell);
        allowed.delete(t.id);
        if (!allowed.size) break;
    }
    return { columns, scale, cells };
}

// Preserve explicit positions before placing new entries. A layout change
// only displaces tiles which actually overlap or no longer fit.
export function pack(cells, columns, append = false) {
    const placed = [], pending = [];
    const free = t => !placed.some(other => overlaps(t, other));
    for (const cell of cells) {
        if (inside(cell, columns) && free(cell)) placed.push({ ...cell });
        else pending.push(cell);
    }
    const start = append && placed.length ? bottom(placed) : 0;
    for (const cell of pending) {
        const [w, h] = dimensions(cell.size);
        let found;
        for (let row = 0; row < maxRows && !found; row++) {
            const y = (start + row) % maxRows;
            if (y + h > maxRows) continue;
            for (let x = 0; x <= columns - w; x++) {
                const candidate = { ...cell, x, y };
                if (free(candidate)) { found = candidate; break; }
            }
        }
        if (!found) throw Error('当前网格放不下所有磁贴，请整理空位或缩小部分磁贴。');
        placed.push(found);
    }
    return placed.sort(orderCells);
}

export function arrangeStart(items, prefs) {
    const { columns, cells, scale } = prefs;
    const saved = new Map(cells.map(t => [t.id, t]));
    const visible = items.map(({ id, start }) => {
        const fallback = validSize(start?.size) ? start.size : 'medium';
        return saved.get(id) ?? { id, size: fallback };
    });
    return { columns, scale, cells: pack(visible, columns, true) };
}

export function changeCell(layout, id, patch) {
    const { cells, columns } = layout;
    const original = cells.find(t => t.id === id);
    if (!original) return layout;
    const tile = { ...original, ...patch, id };
    if (!tile.label) delete tile.label;
    if (!validSize(tile.size)) return layout;
    if (tile.size !== original.size) {
        const [w, h] = dimensions(tile.size);
        tile.x = Math.min(tile.x, columns - w);
        tile.y = Math.min(tile.y, maxRows - h);
    }
    if (!inside(tile, columns)) return layout;
    const others = cells.filter(t => t.id !== id);
    const hits = others.filter(t => overlaps(tile, t));
    const rest = others.filter(t => !hits.includes(t));
    // Offer the vacated footprint to the displaced tile first (a swap when
    // they are the same size), then use free cells without touching the rest.
    const moved = hits.map(t => ({ ...t, x: original.x, y: original.y }));
    return { ...layout, cells: pack([tile, ...rest, ...moved], columns) };
}

export function fitStart(width, columns, scale) {
    const space = Math.max(columns, width - gap * (columns - 1));
    return Math.min(96, space / columns) * scale / 100;
}

export function persistStart(layout, original) {
    const visible = new Set(layout.cells.map(t => t.id));
    return { ...layout, cells: [...layout.cells, ...original.cells.filter(t => !visible.has(t.id))] };
}
