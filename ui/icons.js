const lines = {
    refresh: 'M20 5v6h-6 M20 11a8 8 0 1 0-1 5',
    home: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    market: 'M4 9h16l1 12H3z M8 10V7a4 4 0 0 1 8 0v3',
    link: 'M9 15l6-6 M7 11l-2 2a4.3 4.3 0 0 0 6 6l2-2 M11 7l2-2a4.3 4.3 0 1 1 6 6l-2 2',
    storage: 'M3 6c0-4.5 18-4.5 18 0s-18 4.5-18 0v12c0 4.5 18 4.5 18 0V6 M3 12c0 4.5 18 4.5 18 0',
    pen: 'M4 20l1.3-5.2L16 4.1a2.76 2.76 0 1 1 3.9 3.9L9.2 18.7z M14.1 6l3.9 3.9 M13 20h8',
    wave: 'M3 10v4 M7.5 6v12 M12 3v18 M16.5 7v10 M21 10v4',
    status: 'M4 3h16v18H4z M8 8h8 M8 12h5 M8 16h3',
    copies: 'M8 7h13v14H8z M4 17H3V3h13v1 M12 12h5 M12 16h4',
    close: 'M5 5l14 14 M5 19L19 5',
    back: 'M14 5l-7 7 7 7 M7 12h14',
    add: 'M5 12h14 M12 5v14',
    forward: 'M5 12h14 M13 5l7 7-7 7',
    chat: 'M4 5h16v12H9l-5 4z M8 9h8 M8 13h5',
    check: 'M4 13l5 5L20 6',
    down: 'M5 9l7 7 7-7',
    orbit: 'M18 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0 M18 5C27 1 21 10 14 15S-2 22 3 15 M4 5v4 M2 7h4',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
    tune: 'M3 7h4m5 0h9M3 17h9m5 0h4 M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0 M17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
    pin: 'M9 3h6l1 8 3 3v1H5v-1l3-3z M7 3h10 M12 15v6',
    expand: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
    shrink: 'M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5',
    up: 'M5 15l7-7 7 7',
    drag: 'M9 5h.2m5.8 0h.2 M9 12h.2m5.8 0h.2 M9 19h.2m5.8 0h.2',
    map: 'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2z M9 3v16m6-14v16',
    effects: 'M9 5q1 8 8 8-7 1-8 8-1-7-7-8 6 0 7-8z M18 2v6m-3-3h6 M19 17v4m-2-2h4',
    characters: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21a8 7 0 0 1 16 0',
    relationships: 'M9 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M21 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M9 11l6-4m-6 6 6 4',
    inventory: 'M4 9a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z M9 5V3h6v2 M8 21v-7h8v7 M7 10h10m-3 0v2',
    scene: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l4 2',
    journal: 'M6 3h14v18H6z M3 7h5M3 12h5M3 17h5 M11 8h5m-5 4h4',
    information: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M10 11h2v6m-2 0h4m-2-10v.5',
    organizations: 'M3 9l9-6 9 6z M6 12v6m4-6v6m4-6v6m4-6v6 M3 21h18',
    dice: 'M3 6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z M8 8h.2m7.8 0h.2M12 12h.2M8 16h.2m7.8 0h.2',
    ai: 'M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3m-6 14v3m6-3v3 M2 9h3m-3 6h3m14-6h3m-3 6h3',
    linkage: 'M3 7h17l-4-4m4 14H3l4 4 M7 12h10',
    worldbooks: 'M12 6Q8 3 2 4v15q6-1 10 2 4-3 10-2V4q-6-1-10 2v15 M5 9l4 1m-4 3 4 1',
    extensions: 'M3 9h6V3h6v6h6v6h-6v6H9v-6H3z',
};

export function icon(document, name, size = 20) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
    const attrs = { width: size, height: size, viewBox: '0 0 24 24', stroke: 'currentColor', fill: 'none',
        'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
    for (const [key, value] of Object.entries(attrs)) svg.setAttribute(key, value);
    path.setAttribute('d', lines[name] || lines.home);
    svg.append(path);
    return svg;
}
