export function controls(root, options) {
    const doc = root.ownerDocument;
    let disposed = false;
    function add(parent, tag, cls, text, id) {
        const node = doc.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = text;
        if (id) node.dataset.testid = 'dice-' + id;
        parent.append(node);
        return node;
    }
    const page = add(root, 'section', 'stack', null, 'editor');
    const live = () => !disposed && !options.signal.aborted && root.contains(page);
    const say = (text, error = false) => { if (live()) options.notice(text, error); };
    function button(parent, id, text, action, cls = '') {
        const node = add(parent, 'button', cls, text, id);
        node.type = 'button';
        node.onclick = async () => {
            if (!live() || !page.contains(node) || node.disabled) return;
            node.disabled = true;
            try {
                await action();
            } catch (error) {
                say(error?.message || '操作未完成，请重试。', true);
            } finally { if (live()) node.disabled = false; }
        };
        return node;
    }
    function field(parent, id, text, initial, choices) {
        const box = add(parent, 'label', 'field', text);
        const input = add(box, choices ? 'select' : 'input', '', null, id);
        if (!choices) input.type = 'text';
        else for (const [key, label] of choices) {
            add(input, 'option', '', label).value = String(key);
        }
        input.value = String(initial ?? '');
        return input;
    }
    function check(parent, id, text) {
        const row = add(parent, 'label', 'check');
        const input = add(row, 'input', '', null, id);
        input.type = 'checkbox';
        add(row, 'span', '', text);
        return input;
    }
    function fold(parent, id, label) {
        const node = add(parent, 'details', '');
        add(node, 'summary', '', label, id);
        return add(node, 'div', 'stack');
    }
    return {
        page, add, field, button, check, fold, live, say,
        dispose() {
            if (disposed) return;
            disposed = true;
            page.remove();
        },
    };
}
