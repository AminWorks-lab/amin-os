// A leading unchecked marker is the only extra syntax in legacy multiline direction lists.
export function directionsOf(value) {
    return value.split(/\r?\n/).map(line => ({
        enabled: !line.startsWith('[ ] '),
        text: line.replace(/^\[ \] /, ''),
    }));
}

export function sampleDirections(settings, random = Math.random) {
    const lines = settings.mode === 'author' ? settings.authorDirections : settings.directions;
    const pool = Array.from(new Set(directionsOf(lines).filter(x => x.enabled && x.text.trim()).map(x => x.text.trim())));
    if (!pool.length) throw Error('请启用至少一个非空创作方向。');
    const result = [];
    while (result.length < settings.count) {
        const remaining = [...pool];
        while (remaining.length && result.length < settings.count) {
            const [choice] = remaining.splice(Math.floor(random() * remaining.length), 1);
            result.push(choice);
        }
    }
    return result;
}

export function directionControls({ add, button }, area, input, changed) {
    const rows = add(area, 'div', 'stack');
    function update(list) {
        input.value = list.map(x => (x.enabled ? '' : '[ ] ') + x.text).join('\n');
        changed();
    }
    function draw() {
        rows.replaceChildren();
        const list = directionsOf(input.value);
        for (const [i, item] of list.entries()) {
            const row = add(rows, 'div', 'row');
            const label = add(row, 'label', 'check');
            const toggle = add(label, 'input', '', '', 'direction-enabled-' + i);
            toggle.type = 'checkbox';
            toggle.checked = item.enabled;
            label.append('启用');
            toggle.onchange = () => { item.enabled = toggle.checked; update(list); };
            const text = add(row, 'input', 'stretch', '', 'direction-' + i);
            text.type = 'text';
            text.placeholder = '填写方向';
            text.setAttribute('aria-label', '方向 ' + (i + 1));
            text.value = item.text;
            text.oninput = () => { item.text = text.value; update(list); };
            button(row, '删除', 'direction-remove-' + i, () => {
                list.splice(i, 1);
                update(list);
                draw();
            }, 'quiet');
        }
    }
    button(area, '添加方向', 'direction-add', () => {
        input.value += '\n';
        draw();
        changed();
        rows.querySelectorAll('input[type="text"]').item(directionsOf(input.value).length - 1)?.focus();
    }, 'quiet');
    input.oninput = () => { draw(); changed(); };
    return draw;
}
