import { ensure, checkLive, connect } from '../../core/guard.js';
import { sha256HexSync } from './digest.js';

const receiver = 'amin.characters';
const sources = new Map([
    ['amin.inventory', { item: '物品', worn: '当前穿戴', account: '账户' }],
    ['amin.relationships', { relationship: '人物关系' }],
    ['amin.journal', { memory: '个人记忆' }],
    ['amin.scene', { scene: '当前场景', plan: '个人日程' }],
]);
const key = (owner, ref) => JSON.stringify([owner, ref]);
const valid = (s, limit = 160) => typeof s === 'string' && s.trim() && s.length <= limit && !/[\0\r\n]/u.test(s);

// The binding is to a source record, not a name. Subject is only a guard
// against reassignment (e.g. a whole inventory item transferred in place).
// An item may move between the worn and unworn groups without losing its link.
function projected(owner, entry, personId, prefs) {
    if (!entry?.model?.personOverview) return [];
    const data = entry.model.personOverview(entry.value, personId, prefs(owner));
    const result = [], seen = new Set();
    for (const row of data) {
        if (!row || row.hidden || row.visible === false || row.missing) continue;
        const { kind, ref, subject, title, text } = row;
        ensure(typeof kind === 'string' && Object.hasOwn(sources.get(owner), kind) && valid(ref, 1024) && !seen.has(ref) &&
            typeof subject === 'string' && typeof title === 'string' && title.trim() && typeof text === 'string',
            'INVALID_REFERENCE', '关联记录缺少必要信息或标识重复。');
        seen.add(ref);
        const link = sha256HexSync(JSON.stringify(['person-source/1', personId, owner, ref, kind === 'worn' ? 'item' : kind, subject]));
        result.push({ owner, ref, link, kind, title, text });
    }
    return result;
}

// Owners, frame and preferences are supplied by the session, never by the app.
// Only selected addresses may leave the picker. Reading their contents takes
// another explicit grant for this person and this saved candidate.
export async function people({ personId, select = false, signal }, {
    owners, inspect, confirm, prefs = () => ({}), openApp, subscribe,
}) {
    checkLive(signal);
    ensure(valid(personId) && typeof select === 'boolean', 'DENIED', '请先选择已保存的人物。');
    const ids = [...sources.keys()].filter(id => owners.includes(id));
    const frame = await inspect([receiver, ...ids]);
    const matches = frame.entries.get(receiver)?.value?.people?.filter(p => p.id === personId) ?? [];
    ensure(matches.length === 1 && !frame.readOnly, 'DENIED', '请先从桌面打开当前进度，保存人物后再试。');
    const person = matches[0], saved = person.sources ?? [];
    const bindings = new Map(saved.map(s => [key(s.owner, s.ref), s.link]));
    const life = new AbortController();
    const disconnect = connect(signal, life);
    let unsubscribe;
    const stop = () => life.abort();
    life.signal.addEventListener('abort', () => {
        disconnect();
        unsubscribe?.();
    }, { once: true });
    const assertActive = () => {
        checkLive(life.signal);
        try { frame.check(); } catch (error) { stop(); throw error; }
    };
    const verify = async () => {
        assertActive();
        try { await frame.verify(); } catch (error) { stop(); throw error; }
        assertActive();
    };
    try {
        assertActive();
        unsubscribe = subscribe?.(() => {
            try { assertActive(); } catch { stop(); }
        });
        const relevant = ids.filter(id => select || saved.some(s => s.owner === id));
        const rows = relevant.flatMap(id => projected(id, frame.entries.get(id), personId, prefs));
        const offered = rows.filter(row => {
            const same = bindings.get(key(row.owner, row.ref)) === row.link;
            return select ? !same : same;
        });
        if (select) ensure(offered.length, 'EMPTY', '暂无可新增的关联。请检查来源应用、分享设置和已保存的记录。');
        else ensure(saved.length, 'EMPTY', '请先关联来源并保存人物。');
        await verify();
        const identity = (frame.entries.get(receiver).value.people.indexOf(person) + 1) + ' · ' + person.name;
        const describe = row => sources.get(row.owner)[row.kind];
        const request = select ? {
            title: '给“' + identity + '”关联哪些记录？',
            description: frame.label + '。请核对来源和持有人。人物卡只保存勾选项的标识，查看内容时会再询问。',
            choices: offered.map((row, i) => ({
                title: (i + 1) + ' · ' + describe(row) + ' · ' + row.title +
                    (bindings.has(key(row.owner, row.ref)) ? '（归属已变化，重新关联）' : ''),
                text: row.text + '\n记录标识 · ' + row.ref,
            })),
            accept: '关联到草稿',
        } : {
            title: '本次查看“' + identity + '”的关联资料？',
            description: frame.label + '。只展示此人物已关联且当前允许查看的记录，不写入档案，也不发送给模型。',
            preview: [...new Set(offered.map(describe))].join('、') || '当前没有可查看的关联。',
            accept: '仅查看这一次',
        };
        const answer = await confirm({ ...request, signal: life.signal });
        if (answer === false || answer == null) { stop(); return null; }
        await verify();
        if (select) ensure(Array.isArray(answer) && answer.length && answer.length <= 400 &&
            new Set(answer).size === answer.length && answer.every(i => Number.isSafeInteger(i) && i >= 0 && i < offered.length),
            'DENIED', '请勾选有效记录，每次最多 400 条。');
        else ensure(answer === true, 'DENIED', '尚未允许查看关联。');
        const items = select ? answer.map(i => {
            const { owner, ref, link } = offered[i];
            return { owner, ref, link };
        }) : offered;
        const result = { items: structuredClone(items), signal: life.signal, assertActive, verify, close: stop };
        if (!select && openApp) result.open = async (owner, ref) => {
            ensure(offered.some(row => row.owner === owner && row.ref === ref), 'DENIED', '此来源当前不可用。');
            await verify();
            assertActive();
            return openApp(owner, ref);
        };
        return result;
    } catch (error) { stop(); throw error; }
}
