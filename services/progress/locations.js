import { checkLive, ensure, failure, untilAborted } from '../../core/guard.js';
import { selection } from '../../host/selection.js';

function unavailable(error) {
    // A map validation error may include undiscovered locations.
    if (error?.code === 'EXPIRED' || error?.code === 'CONFLICT') {
        return failure('EXPIRED', '聊天、候选或地图已变化，请重新选择地点。');
    }
    return failure('UNAVAILABLE', '无法核对已保存的地图，请检查地图和当前候选。');
}

// Only the map model knows which child maps are behind undiscovered gates.
// Retain just the stable identity and the visible path for disambiguation.
function choices(entry) {
    try {
        const rows = entry.model.search(entry.value);
        const seen = new Set();
        const current = entry.model.currentLocation(entry.value);
        return rows.map(({ mapId, id, name, path }) => {
            ensure([mapId, id, name, path].every(s => typeof s === 'string' && s.trim() && !/[\0\r\n]/u.test(s))
                && !seen.has(id), 'UNAVAILABLE');
            seen.add(id);
            return { mapId, id, name, path, here: current?.id === id && current.mapId === mapId };
        }).sort((a, b) => Number(b.here) - Number(a.here));
    } catch (error) { throw unavailable(error); }
}

export async function selectLocation({ receiver, source, scope, signal, confirm, inspect, dirty }) {
    checkLive(signal);
    const ticket = selection(scope);
    let frame;
    function check() {
        checkLive(signal);
        try {
            ticket.assertActive();
            frame?.check();
        } catch (error) { throw unavailable(error); }
        ensure(!dirty(ticket), 'DIRTY', '请先保存或放弃这条候选中未保存的地图修改。');
    }
    async function verifySaved() {
        check();
        try { await frame.verify(); }
        catch (error) { throw unavailable(error); }
        check();
    }
    check();
    try { frame = await inspect(ticket); }
    catch (error) { throw unavailable(error); }
    await verifySaved();
    const locations = choices(frame.entries.get(source));
    ensure(locations.length, 'EMPTY', '这条候选尚无已保存且已发现的地点。');
    const counts = new Map();
    for (const p of locations) counts.set(p.path, (counts.get(p.path) ?? 0) + 1);
    const answer = await untilAborted(confirm({
        title: '选择地图地点',
        description: scope.label + ' · ' + ticket.label + '。仅将所选地点的名称和地图、地点编号交给“' +
            receiver + '”填入当前草稿。不移动地图位置，也不发送给模型。',
        choices: locations.map((p, i) => ({
            title: p.name, text: (p.here ? '当前位置 · ' : '') + p.path +
                (counts.get(p.path) > 1 ? ' · 同名地点（列表第 ' + (i + 1) + ' 项）' : ''),
        })),
        single: true, accept: '引用地点', signal,
    }), signal);
    if (answer === false || answer == null) return null;
    ensure(Array.isArray(answer) && answer.length === 1 && Number.isSafeInteger(answer[0]) &&
        answer[0] >= 0 && answer[0] < locations.length, 'DECLINED', '请选择一个有效地点。');
    const { mapId, id, name, path } = locations[answer[0]];
    function verify() {
        check();
        const current = choices(frame.entries.get(source)).find(p => p.id === id);
        ensure(current?.mapId === mapId && current.name === name && current.path === path,
            'EXPIRED', '地点已移除或变化，请重新选择。');
        return true;
    }
    await verifySaved();
    verify();
    return Object.freeze({ mapId, id, name, verify });
}
