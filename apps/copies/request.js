// Only the typed instruction can be deliberately shared between copies.
export function requestInput(body, ui, invalidate) {
    const { add, button, block, active, item, inputs, typed, value, approve } = ui;
    const field = add(add(body, 'label', '本次要求', 'field'), 'textarea', undefined, undefined, 'request');
    field.rows = 3;
    field.value = typed.request ?? '';
    field.oninput = () => {
        if (!active()) return;
        typed.request = field.value;
        invalidate();
    };
    const area = add(body, 'div', undefined, 'stack');
    button(body, '沿用其他副本的要求', 'requests', () => {
        area.replaceChildren();
        value.items.forEach((source, index) => {
            const text = inputs.get(source.id)?.request;
            if (source.id === item.id || !text?.trim()) return;
            const label = (index + 1) + ' · ' + (source.title || '未命名副本');
            block(area, label + '\n' + text);
            button(area, '仅沿用要求 · ' + label, 'reuse-request-' + index, async () => {
                const original = field.value;
                if (original.trim() && original !== text && !await approve({
                    title:'替换这份副本的要求？', description:'仅替换要求，不带入署名、参考、授权或结果。',
                    preview:text, accept:'替换要求',
                })) return;
                if (!active()) return;
                if (original !== field.value || inputs.get(source.id)?.request !== text)
                    throw Error('要求已经变化，请重新选择。');
                field.value = text;
                field.oninput();
                area.replaceChildren();
            }, 'quiet');
        });
        if (!area.childElementCount) add(area, 'p', '本次窗口内还没有其他副本填写过要求。', 'muted');
    }, 'quiet');
    return field;
}

export function referenceInput(body, ui, invalidate) {
    const { add, button, block, active, guard, grants, item, references, signal, floor } = ui;
    if (!references?.pick) return;
    const area = add(body, 'div', undefined, 'stack');
    let revision = 0;
    function clear() {
        revision++;
        grants.delete(item.id);
        area.replaceChildren();
    }
    function check(entry) {
        try { entry.grant.assertActive(); }
        catch (error) {
            if (active() && grants.get(item.id) === entry) clear();
            throw error;
        }
    }
    async function verify(entry) {
        check(entry);
        try { await entry.grant.verify(); }
        catch (error) {
            if (active() && grants.get(item.id) === entry) clear();
            throw error;
        }
        check(entry);
    }
    function draw() {
        area.replaceChildren();
        const current = grants.get(item.id);
        if (!current) return;
        const {items, ready} = current;
        add(area,'strong', ready ? '将附上 ' + items.length + ' 条参考' : '上次参考未附上 · ' + items.length + ' 条');
        items.forEach(({title,text}, index) => {
            block(area, ready ? title + '\n' + text : title);
            button(area, '移除 · ' + title, 'remove-reference-' + index, () => {
                invalidate();
                revision++;
                current.items = items.filter((_, i) => i !== index);
                if (!current.items.length) clear();
                draw();
            }, 'quiet');
        });
        if (!ready) button(area, '复核并再次附上', 'reuse-references', async () => {
            const stamp = ++revision, validate = guard();
            await verify(current);
            if (!active() || revision !== stamp) return;
            validate();
            invalidate();
            current.ready = true;
            draw();
        });
        button(area, '移除全部参考', 'clear', () => { invalidate(); clear(); }, 'quiet');
    }
    button(body, '选择本次参考', 'pick', async () => {
        const stamp = ++revision, validate = guard();
        const grant = await references.pick({signal, floor});
        if (!active() || !grant || stamp !== revision) return;
        validate();
        grant.assertActive();
        invalidate();
        grants.set(item.id, { grant, items:grant.items.map(({title,text}) => ({title,text})), ready:true });
        draw();
    });
    const previous = grants.get(item.id);
    if (previous) {
        try { check(previous); }
        catch { add(area,'p','先前参考已失效，请重新选择。','muted'); }
        if (grants.has(item.id)) draw();
    }
    return () => {
        const entry = grants.get(item.id);
        if (!entry?.ready) return;
        return {
            items:entry.items,
            assertActive:() => check(entry),
            verify:() => verify(entry),
            used() {
                if (!active() || grants.get(item.id) !== entry) return;
                entry.ready = false;
                draw();
            },
        };
    };
}
