const lines = {
    saves: 'M4 3h13l3 3v15H4z M8 3v6h8V3 M8 21v-8h8v8',
    refresh: 'M20 5v6h-6 M20 11a8 8 0 1 0-1 5',
    home: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    market: 'M4 9h16l1 12H3z M8 10V7a4 4 0 0 1 8 0v3',
    presets: 'M12 3l10 5-10 5L2 8z M2 12l10 5 10-5 M2 16l10 5 10-5',
    link: 'M9 15l6-6 M7 11l-2 2a4.3 4.3 0 0 0 6 6l2-2 M11 7l2-2a4.3 4.3 0 1 1 6 6l-2 2',
    storage: 'M3 6c0-4.5 18-4.5 18 0s-18 4.5-18 0v12c0 4.5 18 4.5 18 0V6 M3 12c0 4.5 18 4.5 18 0',
    pen: 'M4 4h16v12H9l-5 4V4z M8 8h8 M8 12h5',
    wave: 'M3 9h4l5-5v16l-5-5H3z M16 8q5 4 0 8 M19 4q9 8 0 16',
    status: 'M4 5h16v14H4z M8 9h3 M8 13h8 M15 9h1',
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
    tune: 'M4 6h16 M4 12h16 M4 18h16 M8 3v6 M16 9v6 M10 15v6',
    pin: 'M9 3h6l1 8 3 3v1H5v-1l3-3z M7 3h10 M12 15v6',
    expand: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
    shrink: 'M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5',
    up: 'M5 15l7-7 7 7',
    drag: 'M9 5h.2m5.8 0h.2 M9 12h.2m5.8 0h.2 M9 19h.2m5.8 0h.2',
    map: 'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2V5z M9 3v16 M15 5v16',
    effects: 'M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3z',
    characters: 'M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M4 21v-2a8 8 0 0 1 16 0v2',
    relationships: 'M6 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4 M18 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4 M12 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4 M8 7h8 M7 9l4 7 M17 9l-4 7',
    inventory: 'M8 7V4h8v3 M4 7h16v14H4z M4 12h16 M10 12v3h4v-3',
    scene: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M12 7v5l3 2',
    journal: 'M5 3h14v18H5z M8 7h8 M8 11h8 M8 15h5',
    information: 'M5 3h14v18H5z M8 7h8 M8 11h8 M8 15h5',
    organizations: 'M4 20V9h6v11 M14 20V4h6v16 M2 20h20 M6 12h2 M16 7h2 M16 11h2',
    dice: 'M5 3h14l2 2v14l-2 2H5l-2-2V5z M8 8h.01 M16 8h.01 M12 12h.01 M8 16h.01 M16 16h.01',
    ai: 'M12 3v3 M12 18v3 M3 12h3 M18 12h3 M5.6 5.6l2.1 2.1 M16.3 16.3l2.1 2.1 M5.6 18.4l2.1-2.1 M16.3 7.7l2.1-2.1 M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
    linkage: 'M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1 M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1',
    worldbooks: 'M3 4h7l2 2 2-2h7v16h-7l-2 2-2-2H3z M12 6v16',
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
