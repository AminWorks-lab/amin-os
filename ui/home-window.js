// Maximize changes the workbench bounds only. Keep the underlying compact
// height and wide-window preference so one click restores the previous view.
export function createMaximize({ host, shell, bar, expand, close, button, align }) {
    const toggle = button('maximize', '最大化', () => set(!host.hasAttribute('data-maximized')), 'quiet desk-maximize');
    const label = toggle.lastChild;
    function set(value) {
        host.toggleAttribute('data-maximized', value);
        toggle.setAttribute('aria-pressed', String(value));
        toggle.title = label.textContent = value ? '还原窗口' : '最大化';
        toggle.setAttribute('aria-label', toggle.title);
        expand.hidden = value;
        align();
    }
    bar.insertBefore(toggle, close);
    bar.addEventListener('dblclick', event => {
        if (!event.target.closest('button') && !shell.hidden) toggle.click();
    });
    toggle.setAttribute('aria-pressed', 'false');
    toggle.title = '最大化';
    return { reset: () => set(false) };
}

export function applyAppearance(host, prefs, local) {
    const radius = local?.radius ?? prefs.radius;
    host.style.setProperty('--desk-radius', radius + 'px');
    host.style.setProperty('--desk-window-radius', (radius ? radius + 8 : 0) + 'px');
    host.style.setProperty('--desk-opacity', (local?.opacity ?? prefs.opacity) + '%');
    host.style.setProperty('--desk-blur', (local?.blur ?? prefs.blur) + 'px');
    host.style.setProperty('--desk-mask', prefs.mask + '%');
    host.style.setProperty('--desk-tile-opacity', prefs.tileOpacity + '%');
    host.dataset.spacing = local?.spacing ?? prefs.spacing;
    host.dataset.finish = prefs.finish;
}

export const windowChoices = {
    radius: { 0: '直角', 8: '小圆角', 15: '标准', 23: '圆润' },
    opacity: { 82: '82%', 90: '90%', 96: '96%', 100: '不透明' },
    blur: { 0: '关闭', 6: '轻微', 12: '柔和', 20: '强' },
    spacing: { regular: '标准', snug: '紧凑', airy: '宽松' },
};
export const baseStyle = { radius: 15, opacity: 100, blur: 0, spacing: 'regular' };
export const finishes = { gradient: '渐变', flat: '纯色', outline: '描边', shadow: '浮起' };
export const masks = { 40:'浅遮罩', 65:'中遮罩', 82:'深遮罩' };
export const tileOpacity = { 75:'75%', 88:'88%', 100:'不透明' };
export const tones = { normal:'跟随主题', brand:'强调色', sub:'柔和' };

export function readStyle(value, local = false) {
    const result = local ? {} : { ...baseStyle };
    for (const [name, choices] of Object.entries(windowChoices)) {
        const v = value?.[name];
        if (typeof v === typeof baseStyle[name] && Object.hasOwn(choices, v)) result[name] = v;
    }
    return result;
}

export function styleFields(select, value, change, local = false) {
    const labels = {radius:'圆角', opacity:'窗口不透明度', blur:'背景模糊', spacing:'内容间距'};
    return Object.entries(windowChoices).map(([name, choices]) => select(labels[name],
        (local ? 'app-' : 'desktop-') + name, local ? { ...choices, '':'跟随桌面' } : choices,
        value[name] ?? '', raw => change(name, raw === '' ? undefined : name === 'spacing' ? raw : Number(raw))));
}
