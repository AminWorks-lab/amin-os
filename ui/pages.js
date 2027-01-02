// A page lives for one mounted window. Editors pass their own map so that a
// save can rebuild their DOM without changing tabs or leaking across windows.
const mounted = new WeakMap();
let sequence = 0;

export function pages(parent, { prefix, label, initial, tabs, onChange }, memory) {
    if (!parent?.prepend || !tabs?.length) return;
    const doc = parent.ownerDocument;
    const previous = mounted.get(parent);
    previous?.dispose();
    memory ??= previous?.memory ?? new Map();
    const id = 'amin-pages-' + ++sequence;
    const bar = doc.createElement('div');
    bar.className = 'amin-pages';
    bar.dataset.testid = prefix + '-tabs';
    bar.setAttribute('role', 'tablist');
    bar.setAttribute('aria-label', label);
    const buttons = new Map(), panels = new Map();
    for (const [index, { key, label: title, panel }] of tabs.entries()) {
        const tab = doc.createElement('button');
        tab.type = 'button';
        tab.className = 'quiet';
        tab.id = id + '-' + index;
        tab.dataset.testid = prefix + '-tab-' + key;
        tab.textContent = title;
        tab.setAttribute('role', 'tab');
        const nodes = [panel].flat().filter(Boolean);
        for (const [i, node] of nodes.entries()) {
            if (!node.id) node.id = tab.id + '-panel-' + i;
            if (nodes.length === 1 && !node.hasAttribute('role') && node.tagName === 'DIV') {
                node.setAttribute('role', 'tabpanel');
                node.setAttribute('aria-labelledby', tab.id);
            }
            const owners = panels.get(node) ?? [];
            owners.push(key);
            panels.set(node, owners);
        }
        if (nodes.length) tab.setAttribute('aria-controls', nodes.map(node => node.id).join(' '));
        tab.onclick = () => select(key);
        tab.onkeydown = event => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length,
                ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
            if (!Number.isInteger(next)) return;
            event.preventDefault();
            const target = tabs[next].key;
            select(target);
            buttons.get(target).focus();
        };
        bar.append(tab);
        buttons.set(key, tab);
    }
    let current, disposed = false;
    function select(key) {
        if (disposed || !buttons.has(key) || current === key) return false;
        const from = current;
        current = key;
        memory.set(prefix, key);
        for (const [name, tab] of buttons) {
            tab.setAttribute('aria-selected', String(name === key));
            tab.tabIndex = name === key ? 0 : -1;
        }
        for (const [node, owners] of panels) {
            if (owners.includes(key)) delete node.dataset.aminOffpage;
            else node.dataset.aminOffpage = buttons.get(owners[0]).dataset.testid;
        }
        if (from !== undefined) onChange?.(key, from);
        return true;
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        for (const node of panels.keys()) {
            delete node.dataset.aminOffpage;
            if (node.getAttribute('aria-labelledby')?.startsWith(id + '-')) {
                node.removeAttribute('role');
                node.removeAttribute('aria-labelledby');
            }
        }
        bar.remove();
        mounted.delete(parent);
    }
    parent.prepend(bar);
    mounted.set(parent, { dispose, memory });
    select([memory.get(prefix), initial, tabs[0].key].find(key => buttons.has(key)));
    return { bar, get current() { return current; }, select, dispose };
}
