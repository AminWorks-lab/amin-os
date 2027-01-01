import { ensure } from '../core/guard.js';

// Snapshot before the first storage or module await. Full ancestry and disk
// versions are checked again by the progress service after opening the batch.
export function bindCompletion(getChat) {
    const chat = getChat(), size = chat?.length ?? 0;
    const selected = [];
    for (let i = size - 1; i >= 0 && selected.length < 2; i--) {
        const row = chat[i];
        if (!row || row.is_system) continue;
        selected.push({ index: i, row, props: identity(row) });
    }
    function identity(row) {
        const index = row.swipe_id ?? 0;
        const info = row.swipe_info?.[index] ?? row;
        return [row.mes, index, !!row.is_user, row.name, row.original_avatar, row.force_avatar,
            info.send_date?.valueOf(), info.gen_started?.valueOf(), info.extra?.aminCandidateV1,
            row.extra?.aminCandidateV1, row.swipes?.[index] ?? row.mes];
    }
    return () => {
        const latest = getChat();
        ensure(latest === chat && latest?.length === size && selected.length && !selected[0].props[2] &&
            selected.every(({ index, row, props }) => latest[index] === row && !row.is_system &&
                identity(row).every((value, n) => props[n] === value)),
        'EXPIRED', '回复完成后已切换候选或修改发言，本次自动分析已取消。');
    };
}
