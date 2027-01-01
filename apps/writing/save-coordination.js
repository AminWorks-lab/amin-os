// A single application instance owns both desktop and floor views. The two
// stores have separate versions, so read their effective values inside the same
// queue as the write, including when a different view is already committing.
export function saveQueue() {
    let tail = Promise.resolve();
    return work => {
        const next = tail.then(work);
        tail = next.catch(() => {});
        return next;
    };
}

export function creative({ settings, style }) {
    return { settings, style };
}

export function sameCreative(a, b) {
    return a.style === b.style && JSON.stringify(a.settings) === JSON.stringify(b.settings);
}

const labels = {
    mode:'模式', count:'候选数量', length:'长度', perspective:'人称', directions:'回复方向',
    authorDirections:'作者方向', replyRole:'回复定位', authorRole:'作者定位',
    replyRequest:'回复要求', authorRequest:'作者要求', form:'回复形式', language:'语言',
    writingId:'文风预设', contentId:'内容风格', recentStyles:'最近风格', subject:'主体',
    fill:'填入方式', depth:'参考上限', recent:'参考消息', style:'补充文风要求',
};

export function differences(local, latest) {
    const left = { ...local.settings, style:local.style };
    const right = { ...latest.settings, style:latest.style };
    const format = value => value === true ? '是' : value === false ? '否' : String(value) || '未指定';
    return Object.entries(labels).filter(([key]) => JSON.stringify(left[key]) !== JSON.stringify(right[key]))
        .map(([key,label]) => label + ' · 本窗口 ' + format(left[key]) + ' / 已保存 ' + format(right[key])).join('\n');
}
