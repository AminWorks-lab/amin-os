// Nodes retain their original punctuation, whitespace and carriage returns.
// Names and array indices never act as identities, even for duplicate fields.
function heading(line) {
    const pos = line.search(/[:：=＝]/u);
    if (pos < 1) return null;
    const key = line.slice(0, pos);
    const indent = key.match(/^[ \t　]*/u)[0];
    const mark = key.slice(indent.length).match(/^(?:[*＊][ \t　]*)?/u)[0];
    const name = key.slice(indent.length + mark.length).trimEnd();
    if (!nameValid(name)) return null;
    const sepStart = indent.length + mark.length + name.length;
    const sepEnd = pos + 1 + line.slice(pos + 1).match(/^[ \t　]*/u)[0].length;
    const end = line.endsWith('\r') ? '\r' : '';
    const value = line.slice(sepEnd, line.length - end.length);
    if (!singleLine(value)) return null;
    return { indent, mark, name, sep:line.slice(sepStart,sepEnd), value, end };
}
const CLOSE = /^\s*[\]］]\s*$/u;
const OPEN = /^[\[［]\s*$/u;
const group = node => node.type === 'template' || node.type === 'group';
export const singleLine = text => typeof text === 'string' && !/[\n\r\0\u2028\u2029]/u.test(text);
export const nameValid = text => singleLine(text) && !!text.trim() && !/[:：=＝\[\]［］*＊]/u.test(text);
export const isId = id => singleLine(id) && !!id.trim();
export const fieldValid = value => singleLine(value) && !OPEN.test(value.trim());

export function parse(text, newId) {
    if (text.length > 400000) throw Error('正文过长，请先保留为纯文本。');
    const lines = text.split('\n');
    const template = lines.findIndex(line => {
        const m = heading(line);
        return m && /[=＝]/.test(m.sep) && OPEN.test(m.value);
    });
    const tree = [], stack = [];
    for (const [i, line] of lines.entries()) {
        const owner = stack.at(-1);
        if (CLOSE.test(line)) {
            if (!owner) throw Error('第 ' + (i + 1) + ' 行有多余的右括号。请先核对正文。');
            owner.close = line;
            stack.pop();
            continue;
        }
        const rows = owner?.children ?? tree;
        const m = heading(line);
        const opening = m && OPEN.test(m.value);
        if (!m || (!owner && template !== -1 && !opening)) {
            if (text) rows.push({ id: newId(), type: 'raw', value: line });
            continue;
        }
        const node = { id: newId(), type: 'field', ...m };
        if (opening) {
            if (stack.length >= 32) throw Error('分区嵌套超过 32 层，请先整理。');
            node.type = i === template && !owner ? 'template' : 'group';
            node.children = [];
            stack.push(node);
        }
        rows.push(node);
    }
    if (stack.length) throw Error('分区“' + stack.at(-1).name + '”缺少右括号。请先核对正文。');
    return tree;
}

export function createSheet(text, newId) {
    const tree = parse(text, newId);
    return { id: newId(), tree, initial: structuredClone(tree), log: [] };
}

// Only the untouched, empty sheet offered by the direct panel entry is a
// new draft. A cleared panel can still have a baseline, a log or protected data.
export function blankPanel(item) {
    return !!item.sheet && !item.origin && !item.text && !item.sheet.tree.length &&
        !item.sheet.initial.length && !item.sheet.log.length;
}

export function makeNode(type, name, value, newId) {
    if (!nameValid(name)) throw Error('请填写名称，避开星号、分隔符与方括号。');
    if (type === 'field' && !fieldValid(value)) throw Error('请填写单行内容，不能只有左括号。');
    const node = { type, id: newId(), name: name.trim(), indent: '', mark: '', sep: '：', end: '', value };
    if (type === 'group') Object.assign(node, { children: [], value: '[', close: ']' });
    return node;
}

export function printTree(tree, annotate) {
    const lines = [];
    function visit(nodes) {
        for (const node of nodes) {
            if (node.type === 'raw') { lines.push(node.value); continue; }
            lines.push(node.indent + node.mark + node.name + node.sep + node.value + node.end);
            if (node.children) { visit(node.children); lines.push(node.close); }
            const note = annotate?.(node);
            if (note) lines.push(note);
        }
    }
    visit(tree);
    return lines.join('\n');
}

export function entries(tree) {
    const result = [];
    function visit(nodes, parents, prefix = '') {
        const counts = new Map();
        for (const n of nodes) counts.set(n.name, (counts.get(n.name) ?? 0) + 1);
        nodes.forEach((node, index) => {
            const path = [...parents, node];
            const section = path[0].type === 'template' ? path[1] : path[0];
            const title = prefix + (node.name ?? '原文') + (counts.get(node.name) > 1 ? '（第 ' + (index + 1) + ' 项）' : '');
            result.push({ node, section, path, nodes, index, title });
            if (node.children) visit(node.children, path, title + ' › ');
        });
    }
    visit(tree, []);
    return result;
}

const keys = (obj, list) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === list.length && list.every(key => Object.hasOwn(obj, key));

function checkTree(tree) {
    const ids = new Map();
    let wrapper = false;
    function visit(nodes, depth) {
        if (depth > 32 || !Array.isArray(nodes)) throw Error('资料分区结构无效。');
        for (const n of nodes) {
            if (!isId(n?.id) || ids.has(n.id)) throw Error('资料分区编号无效或重复。');
            ids.set(n.id, n.type);
            if (n.type === 'raw') {
                if (!keys(n, ['id','type','value']) || typeof n.value !== 'string' || n.value.includes('\n'))
                    throw Error('保留原文无效。');
                continue;
            }
            const fields = ['id','type','indent','mark','name','sep','value','end'];
            if (group(n)) fields.push('close','children');
            if (!keys(n, fields) || !nameValid(n.name) ||
                !singleLine(n.indent) || !/^\s*$/.test(n.indent) ||
                !singleLine(n.mark) || !/^[*＊]?\s*$/.test(n.mark) ||
                !singleLine(n.sep) || !/^\s*[:：=＝]\s*$/.test(n.sep) || !['','\r'].includes(n.end))
                throw Error('资料分区名称或格式无效。');
            if (n.type === 'template') {
                if (depth || wrapper) throw Error('模板层级不正确。');
                wrapper = true;
            }
            if (group(n)) {
                if (!singleLine(n.value) || !OPEN.test(n.value) || typeof n.close !== 'string' ||
                    n.close.includes('\n') || !CLOSE.test(n.close)) throw Error('资料分区括号无效。');
                visit(n.children, depth + 1);
            } else if (n.type !== 'field' || !fieldValid(n.value)) throw Error('请检查资料字段的单行内容。');
        }
    }
    visit(tree, 0);
    return ids;
}

export function validateSheet({ sheet, text }) {
    if (!keys(sheet, ['id','tree','initial','log']) || !isId(sheet.id) ||
        !Array.isArray(sheet.log) || sheet.log.some(row => typeof row !== 'string')) throw Error('面板结构无效。');
    const ids = checkTree(sheet.tree);
    for (const [id, type] of checkTree(sheet.initial)) {
        if (ids.has(id) && ids.get(id) !== type) throw Error('面板分区类型已变化。');
    }
    if (text !== printTree(sheet.tree)) throw Error('分区和正文不一致，请重新核对。');
}

export function sync(item, log) {
    item.text = printTree(item.sheet.tree);
    if (log) item.sheet.log = [...item.sheet.log, log].slice(-50);
}

export function changes(sheet) {
    const initial = entries(sheet.initial), current = entries(sheet.tree);
    const old = new Map(initial.map(row => [row.node.id, row]));
    const now = new Map(current.map(row => [row.node.id, row]));
    const notes = new Map(), removed = [];
    for (const {node, index} of current) {
        const prev = old.get(node.id);
        if (!prev) { notes.set(node.id, '新增'); continue; }
        const parts = [];
        if (prev.node.name !== node.name) parts.push('原名 ' + prev.node.name);
        if (prev.node.value !== node.value) parts.push('原值 ' + (prev.node.value || '（空）'));
        if (prev.node.mark !== node.mark) parts.push('星标变化');
        if (prev.index !== index) parts.push('顺序变化');
        if (parts.length) notes.set(node.id, parts.join(' · '));
    }
    for (const row of initial) {
        const parent = row.path.at(-2);
        if (!now.has(row.node.id) && (!parent || now.has(parent.id))) removed.push(row);
    }
    return { old, now, notes, removed };
}

export function restoreNode(sheet, id) {
    const {old, now} = changes(sheet);
    const row = old.get(id), current = now.get(id);
    if (!row) throw Error('找不到原始字段。');
    const parent = row.path.at(-2);
    const nodes = parent ? now.get(parent.id)?.node.children : sheet.tree;
    if (!nodes) throw Error('请先还原上层分区。');
    const node = structuredClone(row.node);
    if (current) {
        if (node.children) node.children = current.node.children;
        nodes.splice(current.index, 1);
    }
    nodes.splice(row.index, 0, node);
}
