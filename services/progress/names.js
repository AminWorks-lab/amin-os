import { checkLive, ensure, failure, untilAborted } from '../../core/guard.js';
import { selection as captureSelection } from '../../host/selection.js';

// A name field cannot distinguish two cards with the same name. Offer a
// single text value, without implying that either person has been linked.
function groupNames({ model, value }) {
    const rows = model.personNames?.(value);
    ensure(Array.isArray(rows), 'UNAVAILABLE', '人物卡暂不提供姓名。');
    const seen = new Set(), counts = new Map();
    for (const row of rows) {
        const name = typeof row?.name === 'string' && row.name.trim();
        ensure(name && !/[\0\r\n]/u.test(name) && typeof row.id === 'string' && row.id && !seen.has(row.id),
            'UNAVAILABLE', '无法核对人物姓名。');
        seen.add(row.id);
        counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
}

// Codec errors may quote a person's name or fields. Do not forward their
// message, stack or cause to the requesting application.
async function checked(read) {
    try { return await read(); }
    catch (error) {
        if (error?.code === 'EXPIRED' || error?.code === 'CONFLICT') {
            throw failure('EXPIRED', '聊天、候选或人物卡已变化，请重新选择。');
        }
        throw failure('UNAVAILABLE', '无法核对本楼人物，请检查人物卡和当前候选。');
    }
}

export async function selectNames({ receiver, source, scope, floor, multiple, signal, confirm, inspect }) {
    // Bind the candidate at click time, before loading any data or service.
    const frame = await checked(() => inspect(captureSelection(scope, floor)));
    await checked(frame.verify);
    const counts = await checked(() => groupNames(frame.entries.get(source)));
    checkLive(signal);
    frame.check();
    ensure(counts.size, 'EMPTY', '这条候选在本楼还没有已保存的人物。');
    const names = [...counts.keys()];
    const selection = await untilAborted(confirm({
        title: multiple ? '选择人物姓名' : '选择一位人物',
        description: scope.label + ' · ' + frame.label + '。仅将选中的姓名交给“' + receiver +
            '”填入本次草稿，不绑定人物卡，也不发送给模型。',
        choices: names.map(name => ({
            title: name,
            text: counts.get(name) > 1 ? counts.get(name) + ' 张同名人物卡，只填一次姓名。' : '仅填入姓名',
        })),
        single: !multiple, accept: '填入姓名', signal,
    }), signal);
    if (selection === false || selection == null) return null;
    const indices = Array.isArray(selection) ? Array.from(selection) : [];
    ensure(indices.length > 0 && (multiple || indices.length === 1) && new Set(indices).size === indices.length &&
        indices.every(index => Number.isSafeInteger(index) && index >= 0 && index < names.length),
        'DECLINED', '请选择有效的人物姓名。');
    await checked(frame.verify);
    checkLive(signal);
    frame.check();
    return indices.map(index => names[index]);
}
