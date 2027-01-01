import { byId, check, point, road, validate, visible } from './model.js';
import { vacancy } from './geometry.js';

const own = (item, key) => Object.hasOwn(item, key);
const pointFields = ['name', 'type', 'description'];
const edgeFields = ['name', 'type', 'direction', 'km', 'oneWay', 'blocked'];
const instructions = {
    changes: 'after 填 JSON 数组的字符串，按顺序最多 30 项。每个已有对象使用列出的稳定 id。' +
        '新增地点 {"op":"add_node","id":"@1","name":"桥头","type":"地标","description":"石桥北侧"}，临时 id 为 @1 至 @30。' +
        '新增道路 {"op":"add_edge","from":"已有地点id","to":"@1","name":"北路","km":null,"oneWay":false}。' +
        '修改用 {"op":"update_node","id":"地点id","description":"新说明"} 或 {"op":"update_edge","id":"道路id","blocked":true}。' +
        '地点仅可改 name/type/description，路仅可改 name/type/direction/km/oneWay/blocked。方向用八方位或空串。未知距离为 null。' +
        '仅更新已有证据的字段。不能删除或移动角色。新点自动排布。',
    remove: '只按明确的永久移除证据提议删除。封路请改 blocked。after 填 JSON 数组的字符串，按顺序最多 30 项。' +
        '先明确列出每条要删的路 {"op":"remove_edge","id":"道路id"}，再删孤立地点 {"op":"remove_node","id":"地点id"}。' +
        '禁止级联删除、删除当前位置、固定点和子图入口。须单独授权本字段并人工核对。',
};

function exposed(sheet) {
    const nodes = new Map(sheet.nodes.filter(p => p.found).map(p => [p.id, p]));
    const edges = new Map(sheet.edges.filter(e => nodes.has(e.from) && nodes.has(e.to)).map(e => [e.id, e]));
    return { nodes, edges };
}

export function changeTargets(value) {
    if (value.locked) return [];
    const result = [];
    for (const map of value.maps) {
        if (!visible(value, map)) continue;
        const { nodes, edges } = exposed(map);
        const points = Array.from(nodes.values(), p => [p.id, p.name, p.type]);
        const roads = Array.from(edges.values(), e =>
            [e.id, e.from, e.to, e.name, e.type || '', e.direction, e.km, e.oneWay, e.blocked]);
        const info = ' 地点 [id,名称,类型] ' + JSON.stringify(points) +
            ' 道路 [id,起点,终点,名称,类型,方向,公里,单向,封路] ' + JSON.stringify(roads);
        for (const operation of ['changes', 'remove']) {
            if (operation === 'remove' && !nodes.size) continue;
            const action = operation === 'changes' ? '新增或调整地点与道路' : '删除地点与道路（单独核对）';
            result.push({
                id: 'map:' + map.id + ':' + operation, manualOnly: true, kind: 'text',
                title: map.name + ' · ' + action + ' · ' + map.id, value: '',
                hint: instructions[operation] + info,
            });
        }
    }
    return result;
}

function fields(op, allowed) {
    check(Object.keys(op).every(key => key === 'op' || allowed.includes(key)), '地图变更包含不支持的字段。');
}
function patch(item, op, keys, update = false) {
    let changed = false;
    for (const key of keys) {
        if (own(op, key) && item[key] !== op[key]) {
            item[key] = op[key];
            changed = true;
        }
    }
    check(changed || !update, '地图建议未产生实际变化。');
}

// The batch receipt belongs to the approved reply and field. New IDs are stable
// across preview/commit; a model may only refer to new points by local aliases.
export function changeMap(value, edit) {
    const match = /^map:([a-zA-Z0-9_-]{1,120}):(changes|remove)$/u.exec(edit.id);
    check(!value.locked && match && edit.before === '' && typeof edit.after === 'string' &&
        edit.after.length <= 20000 && typeof edit.batch === 'string' && /^[a-f0-9]{64}$/u.test(edit.batch),
    '请通过剧情联动逐次核对已授权的地图变更。');
    const next = structuredClone(value);
    const map = byId(next.maps, match[1]);
    check(map && visible(next, map), '地图不可用。');
    const remove = match[2] === 'remove';
    const { nodes, edges } = exposed(map);
    const touched = new Set();
    let list;
    try { list = JSON.parse(edit.after); } catch { throw Error('地图变更需要 JSON 数组。'); }
    check(Array.isArray(list) && list.length >= 1 && list.length <= 30, '每次地图变更须为 1 至 30 项。');
    const unavailable = '对象未列出、重复修改或不能操作，请在地图中核对。';
    function existing(table, id) {
        check(table.has(id) && !touched.has(id), unavailable);
        touched.add(id);
        return table.get(id);
    }
    for (const [i, op] of list.entries()) {
        check(op && typeof op === 'object' && !Array.isArray(op) && typeof op.op === 'string', '地图变更格式错误。');
        const id = 'link-' + edit.batch + '-' + i;
        if (remove) {
            fields(op, ['id']);
            if (op.op === 'remove_edge') {
                const edge = existing(edges, op.id);
                map.edges.splice(map.edges.indexOf(edge), 1);
            } else {
                check(op.op === 'remove_node', '删除字段只接受删除建议。');
                const node = existing(nodes, op.id);
                check(!node.pinned && node.id !== value.current && !next.maps.some(m => m.gate === node.id) &&
                    !map.edges.some(e => e.from === node.id || e.to === node.id), unavailable);
                map.nodes.splice(map.nodes.indexOf(node), 1);
            }
        } else if (op.op === 'add_node') {
            fields(op, ['id', ...pointFields]);
            check(typeof op.id === 'string' && /^@(?:[1-9]|[12]\d|30)$/u.test(op.id) &&
                !nodes.has(op.id) && typeof op.name === 'string', '请提供唯一的临时地点编号和名称。');
            const { x, y } = vacancy(map, byId(map.nodes, next.current) || { x: 0, y: 0 });
            const node = point(id, op.name, x, y);
            patch(node, op, pointFields);
            map.nodes.push(node);
            nodes.set(op.id, node);
            touched.add(op.id);
        } else if (op.op === 'add_edge') {
            fields(op, ['from', 'to', ...edgeFields]);
            check(nodes.has(op.from) && nodes.has(op.to), unavailable);
            const edge = road(id, nodes.get(op.from).id, nodes.get(op.to).id);
            patch(edge, op, edgeFields);
            map.edges.push(edge);
        } else if (op.op === 'update_node' || op.op === 'update_edge') {
            const node = op.op === 'update_node';
            const keys = node ? pointFields : edgeFields;
            fields(op, ['id', ...keys]);
            patch(existing(node ? nodes : edges, op.id), op, keys, true);
        } else throw Error('这里只允许新增和调整已发现的地点或道路。删除须单独核对，移动请使用当前位置。');
    }
    validate(next);
    return next;
}
