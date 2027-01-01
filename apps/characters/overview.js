import { sourceNames, validate } from './model.js';

// A view of authorized source rows. No imported text goes through change(),
// into preferences, the profile, sharing, or the suggestion request.
const sections = new Map([
    ['worn', ['amin.inventory', '当前穿戴', '背包']],
    ['item', ['amin.inventory', '物品', '背包']],
    ['account', ['amin.inventory', '账户余额', '背包']],
    ['relationship', ['amin.relationships', '相关关系', '人物关系']],
    ['memory', ['amin.journal', '个人记忆', '剧情档案']],
    ['scene', ['amin.scene', '当前场景', '场景']],
    ['plan', ['amin.scene', '个人日程', '场景']],
]);

const visible = value => typeof value === 'string' && value.trim() && !value.includes('\0');

export function groups(items) {
    if (!Array.isArray(items)) throw Error('未取得可查看的关联资料。');
    const rows = new Map(), ids = new Set();
    for (const row of items) {
        if (!row || row.missing || row.hidden || row.visible === false) continue;
        const { owner, ref, kind, title, text } = row;
        if (!sections.has(kind) || sections.get(kind)[0] !== owner || !visible(ref) ||
            !visible(title) || typeof text !== 'string') continue;
        const key = JSON.stringify([owner, ref]);
        if (ids.has(key)) throw Error('来源标识出现重复，无法安全定位记录。');
        ids.add(key);
        if (!rows.has(kind)) rows.set(kind, []);
        rows.get(kind).push({ owner, ref, title, text });
    }
    return [...sections].filter(([kind]) => rows.has(kind))
        .map(([kind, [, label, source]]) => ({ kind, label, source, rows: rows.get(kind) }));
}

export function withSources(saved, addresses) {
    if (!Array.isArray(addresses) || !addresses.length) throw Error('尚未选择来源。');
    const next = structuredClone(saved);
    const list = next.sources ??= [];
    for (const { owner, ref, link } of addresses) {
        const index = list.findIndex(s => s.owner === owner && s.ref === ref);
        // A reassigned source must be explicitly selected again. No old or
        // new source text is copied, even if a provider included extra fields.
        if (index >= 0) list[index] = { owner, ref, link };
        else list.push({ owner, ref, link });
    }
    validate({ people: [next] });
    return next.sources;
}

export function overview(area, appearance, p, ui, options) {
    const { add, button, remove, ticket, changed, redraw, signal, live } = ui;
    const { references, saved, readOnly, notice } = options;
    const links = p.sources ?? [];
    const prior = saved?.people.find(person => person.id === p.id);
    const refsSaved = prior && JSON.stringify(links) === JSON.stringify(prior.sources ?? []);
    add(area, 'p', '从已保存的来源读取。只按选定记录关联，不按姓名推断。来源内容不会写入档案。', '', 'muted');
    if (readOnly) {
        add(area, 'p', '历史楼层不读取当前来源。', '', 'muted');
        return;
    }
    const actions = add(area, 'div', '', '', 'row');
    const content = add(area, 'div', '', 'source-results', 'stack');
    let active, pending;
    function clear() {
        const grant = active, job = pending;
        pending = null;
        active = null;
        grant?.signal?.removeEventListener('abort', clear);
        job?.abort();
        grant?.close?.();
        content.replaceChildren();
        appearance?.replaceChildren();
    }
    signal.addEventListener('abort', clear, { once: true });

    async function load(select) {
        clear();
        if (select && p.name !== prior.name) throw Error('请先保存修改过的人物姓名，再核对关联。');
        // A person switch aborts the entire frame. Editing a local description
        // while looking at the same person's outfit should leave it visible.
        const ok = select ? ticket() : live, job = pending = new AbortController();
        const current = () => ok() && !job.signal.aborted && pending === job;
        try {
            const grant = await references.people({ personId: p.id, select, signal: job.signal });
            if (!grant) return;
            if (!current() || grant.signal?.aborted) { grant.close?.(); return; }
            active = grant;
            grant.signal?.addEventListener('abort', clear, { once: true });
            await grant.verify();
            if (!current()) { grant.close?.(); return; }
            grant.assertActive();
            if (select) {
                p.sources = withSources(p, grant.items);
                changed();
                redraw();
                notice('已把关联加入草稿。保存后可读取来源。');
                return;
            }
            const sections = groups(grant.items);
            const count = sections.reduce((n, row) => n + row.rows.length, 0);
            const linked = new Map(links.map(s => [JSON.stringify([s.owner, s.ref]), s.link]));
            if (grant.items.some(row => linked.get(JSON.stringify([row.owner, row.ref])) !== row.link || !row.link)) {
                throw Error('关联已变化，请保存后再查看。');
            }
            add(content, 'p', '本次可查看 ' + count + ' / ' + links.length + ' 条。已隐藏、未授权或已换人的记录不会显示。', '', 'muted');
            const hide = () => clear();
            button(content, '收起本次资料', 'hide-sources', hide, 'quiet');
            for (const section of sections) {
                const box = add(content, 'section', '', 'group-' + section.kind, 'panel stack');
                add(box, 'strong', section.label + ' · ' + section.rows.length);
                if (section.kind === 'plan') add(box, 'p', '日程只表示计划，不能据此确定在场。', '', 'muted');
                for (const [i, row] of section.rows.entries()) {
                    const id = section.kind + '-' + i;
                    add(box, 'strong', row.title);
                    add(box, 'p', row.text, 'source-' + id, 'sub').style.whiteSpace = 'pre-wrap';
                    if (grant.open) button(box, '打开原记录 · ' + section.source, 'open-' + id, async () => {
                        try {
                            await grant.verify();
                            if (!current()) return;
                            grant.assertActive();
                            await grant.open(row.owner, row.ref);
                        } catch {
                            if (current()) clear();
                            if (ok() && !signal.aborted) notice('来源已变化或权限失效，请重新读取。', true);
                        }
                    }, 'quiet');
                }
            }
            if (appearance) {
                const worn = sections.find(row => row.kind === 'worn')?.rows ?? [];
                add(appearance, 'strong', '背包 · 本次可见穿戴 ' + worn.length + ' 件');
                for (const [i, row] of worn.entries()) {
                    add(appearance, 'p', row.title + '\n' + row.text, 'worn-' + i, 'sub').style.whiteSpace = 'pre-wrap';
                }
                button(appearance, '收起本次资料', 'hide-worn', hide, 'quiet');
            }
        } catch (error) {
            if (current()) { clear(); throw error; }
        }
    }

    if (!references?.people) add(area, 'p', '当前环境无法读取来源。手写资料仍可使用。', '', 'muted');
    else if (!prior || !refsSaved) add(area, 'p', '保存人物及关联后即可读取或新增来源。', '', 'muted');
    else {
        button(actions, '关联来源记录', 'link-source', () => load(true));
        if (links.length) button(actions, '读取最新关联资料', 'refresh-sources', () => load(false), 'primary');
        if (appearance) button(appearance.parentNode, '读取关联资料和穿戴', 'refresh-worn', () => load(false));
    }
    if (links.length) {
        const list = add(area, 'details', '', 'source-list');
        add(list, 'summary', '整理关联标识 · ' + links.length);
        links.forEach((s, i) => {
            const box = add(list, 'section', '', '', 'panel stack');
            add(box, 'span', (i + 1) + ' · ' + sourceNames[s.owner] + ' · ' + s.ref, '', 'sub');
            remove(box, '解除关联', 'unlink-source-' + i, links, i, '不修改来源应用中的原记录。');
        });
    }
}
