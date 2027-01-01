// Compare the compact, reference-counted live graph with a full-copy model
// while reusing the same messages, titles and identifiers in three chats.
import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, applyBatch, content, decode, emptyGraph, encode, locate } from '../services/progress/model.js';
import { sha256HexSync } from '../services/progress/digest.js';
import * as status from '../apps/status/model.js';
import * as copies from '../apps/copies/model.js';

const S = 'amin.status', C = 'amin.copies';
const codecs = new Map([[S, { ...status, schema: 1 }], [C, { ...copies, schema: 1 }]]);
const value = (key, step) => ({
    [S]: { groups: [{ id: 'group', title: '行程', fields: [
        { id: 'number', name: '人数', type: 'number', value: String(step) },
    ] }] },
    [C]: { items: ['character', 'world'].map((kind, i) => ({
        kind, id: String(i), title: i ? '海岸' : '旅人', text: [kind, key, step].join('/'),
        origin: null, baseline: null,
    })) },
});
const empty = { version: -1, [S]: status.empty(), [C]: copies.empty() };
const token = new Map();
const tokens = path => path.map(label => {
    if (!token.has(label)) token.set(label, sha256HexSync(label));
    return token.get(label);
});
function reference(room) {
    let current = empty;
    let path = '';
    for (const message of room.path) {
        path += '/' + current.version + '.' + message;
        current = room.saved.get(path) ?? current;
    }
    return { path, current };
}

function check(room, step) {
    const { current } = reference(room);
    const { head } = locate(room.graph, tokens(room.path));
    const label = room.key + ' step ' + step + ' ' + room.path.join(',');
    assert.equal(head, current.version, label);
    for (const [owner, model] of codecs) {
        assert.deepEqual(content(room.graph, head, owner, model), current[owner], label);
    }
    assert.deepEqual(room.graph.pins.map(p => p.version), room.pins.map(p => p.version), label);
}

test('混合进度 · 三个聊天交错操作 1200 步，全文对照每次切换、分支、重生成、回退、联合保存与还原', () => {
    const rooms = ['同角色甲', '同角色乙', '同名群组'].map(key => ({
        graph: emptyGraph(key), key, path: ['我', '甲'], saved: new Map(), pins: [], next: 0,
    }));
    let seed = 20270101;
    const pick = n => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return Math.floor(seed / 4294967296 * n);
    };
    const counts = Array(12).fill(0);
    for (let step = 1; step <= 1200; step++) {
        const room = rooms[pick(rooms.length)];
        const { path, current } = reference(room);
        const head = current.version, messages = tokens(room.path);
        const run = command => apply(room.graph, messages, S, codecs, { ...command, head });
        const store = (next, state) => {
            room.graph = next;
            const version = room.next++;
            room.saved.set(path, { version, before: current, [C]: state[C], [S]: state[S] });
        };
        const operation = pick(counts.length);
        switch (operation) {
            case 0: case 1: room.path[room.path.length - 1] = ['甲', '乙', '丙'][pick(3)]; break;
            case 2: if (room.path.length < 8) room.path.push('下一楼'); break;
            case 3: if (room.path.length > 1) room.path.pop(); break;
            case 4: room.path[room.path.length - 1] = '重生成' + step; break;
            case 5: case 6: {
                const values = value(room.key, step);
                store(applyBatch(room.graph, messages, codecs, { head, values, label: '核对资料' }), values);
                break;
            }
            case 7: {
                const state = value(room.key, step);
                store(run({ type: 'edit', value: state[S] }), { ...state, [C]: current[C] });
                break;
            }
            case 8:
                room.graph = run({ type: 'pin', title: '存档' + room.pins.length, note: '手写备注' });
                room.pins.push(current);
                break;
            case 9: {
                if (!room.pins.length) continue;
                const index = pick(room.pins.length), target = room.pins[index];
                const cmd = { type: 'load', pin: room.graph.pins[index].id };
                if (JSON.stringify([current[S], current[C]]) === JSON.stringify([target[S], target[C]])) {
                    assert.throws(() => run(cmd), { code: 'UNCHANGED' });
                } else store(run(cmd), target);
                break;
            }
            case 10:
                if (room.saved.has(path)) store(run({ type: 'undo' }), current.before);
                else assert.throws(() => run({ type: 'undo' }), { code: 'PROGRESS_UNDO' });
                break;
            case 11: {
                const { meta, raw } = encode(room.graph, room.key, codecs);
                assert.throws(() => decode('另一个聊天', meta, raw, codecs));
                room.graph = decode(room.key, meta, raw, codecs);
                break;
            }
        }
        counts[operation]++;
        for (const r of rooms) check(r, step);
    }
    assert.ok(counts.every(n => n > 50));
});
