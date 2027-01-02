const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export function layout(nodes, mode = 'ring') {
    const count = nodes.length, positions = new Map();
    if (count <= 2) {
        nodes.forEach((n, i) => positions.set(n.id, { x: count === 1 ? 140 : 53 + 174 * i, y: 60 }));
        return { width: 280, height: 120, positions };
    }
    if (mode === 'grid') {
        const cols = Math.max(2, Math.ceil(Math.sqrt(count / 2)));
        nodes.forEach((n, i) => positions.set(n.id, { x: 70 + (i % cols) * 140, y: 48 + Math.floor(i / cols) * 96 }));
        return { width: cols * 140, height: Math.ceil(count / cols) * 96, positions };
    }
    const r = Math.max(90, Math.ceil(58 / Math.sin(Math.PI / count)));
    nodes.forEach((n, i) => {
        const angle = i / count * Math.PI * 2;
        positions.set(n.id, { x: r + 56 + Math.sin(angle) * r, y: r + 34 - Math.cos(angle) * r });
    });
    return { width: 2 * r + 112, height: 2 * r + 68, positions };
}

export function route(from, to, double) {
    const dx = to.x - from.x, dy = to.y - from.y;
    const length = Math.hypot(dx, dy);
    if (length < 1) return null;
    const bend = double ? Math.min(45, length * 0.25) : 0;
    const control = { x: (from.x + to.x) / 2 + dy / length * bend, y: (from.y + to.y) / 2 - dx / length * bend };
    const port = p => {
        const x = control.x - p.x, y = control.y - p.y;
        const radius = Math.min(0.95, 1 / Math.max(Math.abs(x) / 43, Math.abs(y) / 19));
        return { x: p.x + radius * x, y: p.y + radius * y };
    };
    const a = port(from), b = port(to);
    const theta = Math.atan2(b.y - control.y, b.x - control.x);
    const end = offset => [b.x - 9 * Math.cos(theta + offset), b.y - 9 * Math.sin(theta + offset)].join(',');
    return {
        path: 'M' + a.x + ',' + a.y + ' Q' + control.x + ',' + control.y + ' ' + b.x + ',' + b.y,
        triangle: [end(-0.46), b.x + ',' + b.y, end(0.46)].join(' '),
    };
}

// Layout is view state. Dragging nodes never edits or saves a relationship.
export function drawGraph(container, value, view, focus, select) {
    container.replaceChildren();
    const doc = container.ownerDocument;
    if (!doc.createElementNS || !value.nodes.length) return;
    const all = value.nodes, limit = 64;
    const nodes = all.slice(0, limit);
    if (focus && !nodes.some(n => n.id === focus)) {
        const chosen = all.find(n => n.id === focus);
        if (chosen) nodes[limit - 1] = chosen;
    }
    if (all.length > limit) {
        const note = doc.createElement('p');
        note.textContent = '本图显示 ' + limit + ' / ' + all.length + ' 人，列表仍可查看全部。';
        note.className = 'muted';
        container.append(note);
    }
    const { width, height, positions } = layout(nodes, view.mode);
    for (const [id, item] of view.positions) {
        if (positions.has(id)) positions.set(id, { x: clamp(item.x, 46, width - 46), y: clamp(item.y, 22, height - 22) });
    }
    const scroll = doc.createElement('div');
    scroll.style.cssText = 'overflow:auto;max-height:48dvh;max-width:100%;border-radius:var(--desk-radius,0px);background:var(--paper)';
    container.append(scroll);
    function svg(parent, tag, attributes, text) {
        const el = doc.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [key, v] of Object.entries(attributes)) el.setAttribute(key, String(v));
        if (text) el.textContent = text;
        parent.append(el);
        return el;
    }
    const graph = svg(scroll, 'svg', { viewBox: '0 0 ' + width + ' ' + height,
        width: width * view.zoom, height: height * view.zoom, role: 'group', 'aria-label': '有向关系图' });
    graph.style.cssText = 'display:block;margin:auto';
    const lines = svg(graph, 'g', {});
    const directions = new Map(), highlighted = new Set([focus]);
    const pair = (a, b) => JSON.stringify([a, b]);
    for (const e of value.edges) {
        if (!positions.has(e.from) || !positions.has(e.to)) continue;
        const key = pair(e.from, e.to);
        if (!directions.has(key)) directions.set(key, { from: e.from, to: e.to, types: [] });
        directions.get(key).types.push(e.type);
        if (focus === e.from || focus === e.to) {
            highlighted.add(e.from);
            highlighted.add(e.to);
        }
    }
    function arrows() {
        lines.replaceChildren();
        for (const { from, to, types } of directions.values()) {
            const line = route(positions.get(from), positions.get(to), directions.has(pair(to, from)));
            if (!line) continue;
            const visible = !focus || focus === from || focus === to;
            const color = focus === to ? 'var(--sub)' : 'var(--brand)';
            const group = svg(lines, 'g', { opacity: visible ? 1 : 0.16 });
            svg(group, 'title', {}, types.join('、'));
            svg(group, 'path', { d: line.path, fill: 'none', stroke: color, 'stroke-width': 1.7 });
            svg(group, 'polygon', { points: line.triangle, fill: color });
        }
    }
    arrows();
    nodes.forEach((node, i) => {
        const name = node.name || '未命名', index = all.indexOf(node) + 1;
        const g = svg(graph, 'g', { role: 'button', tabindex: 0, 'aria-label': '聚焦 ' + index + ' ' + name,
            'aria-pressed': focus === node.id, opacity: !focus || highlighted.has(node.id) ? 1 : 0.42,
            'data-testid': 'relationships-node-' + i });
        const move = () => {
            const p = positions.get(node.id);
            g.setAttribute('transform', 'translate(' + p.x + ' ' + p.y + ')');
        };
        move();
        g.style.cssText = 'touch-action:none;cursor:grab';
        svg(g, 'title', {}, name);
        svg(g, 'rect', { x: -42, y: -17, width: 84, height: 34, rx: 12,
            fill: node.id === focus ? 'var(--mint)' : 'var(--card)', stroke: 'var(--brand)' });
        const chars = Array.from(name);
        svg(g, 'text', { 'text-anchor': 'middle', y: 4, 'font-size': 11, fill: 'var(--ink)' },
            index + ' ' + (chars.length > 4 ? chars.slice(0, 4).join('') + '…' : name));
        let start, dragged = false;
        g.onpointerdown = e => {
            if (e.button !== 0 || !graph.getScreenCTM?.()) return;
            start = { x: e.clientX, y: e.clientY, original: positions.get(node.id) };
            dragged = false;
            g.setPointerCapture?.(e.pointerId);
        };
        g.onpointermove = e => {
            if (!start) return;
            const matrix = graph.getScreenCTM();
            if (!matrix || !matrix.a || !matrix.d) return;
            const x = e.clientX - start.x, y = e.clientY - start.y;
            if (!dragged && Math.hypot(x, y) < 4) return;
            const p = { x: clamp(start.original.x + x / matrix.a, 46, width - 46),
                y: clamp(start.original.y + y / matrix.d, 22, height - 22) };
            if ([...positions].some(([id, q]) => id !== node.id && Math.abs(p.x - q.x) < 92 && Math.abs(p.y - q.y) < 46)) return;
            dragged = true;
            view.positions.set(node.id, p);
            positions.set(node.id, p);
            move();
            arrows();
        };
        g.onlostpointercapture = g.onpointercancel = g.onpointerup = () => { start = null; };
        g.onclick = () => { if (!dragged) select(node.id); dragged = false; };
        g.onkeydown = e => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            select(node.id);
        };
    });
}
