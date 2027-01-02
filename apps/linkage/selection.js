import { composeRequest, duplicateReference, promptField, validLimit } from './analysis.js';

export const sources = { app: '应用提供现值', preset: '由模型预设提供现值', world: '由所选世界书提供现值' };
const reportKey = item => JSON.stringify([item.title, item.text]);
const size = item => JSON.stringify(item).length;
const splitTitle = value => String(value).split(/\s*(?:·|→|↔|⇄|、|，|,|；|;|\n)\s*/u).map(t => t.trim()).filter(Boolean);

function sceneTerms(selected) {
    const terms = new Set();
    for (const field of selected) {
        if (field.owner !== 'amin.scene' || field.providedBy !== 'app' || field.manualOnly) continue;
        // Only current-scene targets can supply names. Never use schedules or
        // a narrative guess about attendance as an attendance record.
        const title = splitTitle(field.title)[0];
        if (title) terms.add(title);
        if (/:(?:people|objects)$/u.test(field.id))
            for (const word of splitTitle(field.value)) terms.add(word);
    }
    return terms;
}

function allocation(fields, pinned, scene) {
    const terms = scene ? sceneTerms(fields) : new Set();
    return fields.map(field => {
        const required = field.mode !== 'read' || pinned.has(field.key) || pinned.has(field.owner);
        const hit = terms.size && splitTitle(field.title).find(word => terms.has(word));
        let reason;
        if (field.mode !== 'read') reason = '可建议修改，必须保留';
        else if (pinned.has(field.key)) reason = '此项已固定';
        else if (pinned.has(field.owner)) reason = '所属应用已固定';
        else if (field.owner === 'amin.scene') reason = '已选当前场景';
        else if (!scene) reason = '已选只读';
        else if (!terms.size) reason = '无已选场景线索，不按场景排除';
        else if (hit) reason = '标题匹配当前场景线索「' + hit + '」';
        const keep = !!reason;
        return { field, required, keep, reason: reason || '标题未匹配当前场景线索', chars: 0 };
    });
}

function referencesOf(fields, items, world, separate) {
    const seen = new Set(), references = [], books = [], rows = [];
    for (const [kind, group] of [['应用参考', items], ['世界书', world]]) {
        for (const item of group) {
            const key = reportKey(item);
            const duplicate = duplicateReference(fields, item) || (seen.has(key) ? '同一参考已提供' : '');
            const keep = !duplicate;
            seen.add(key);
            const entry = { title: item.title, text: item.text };
            const preset = separate && kind === '世界书';
            if (keep) (preset ? books : references).push(entry);
            rows.push({ label: kind + ' · ' + item.title, keep, chars: keep ? size(entry) : 0,
                reason: duplicate || (preset ? '预设世界书块，仅一次' : '明确选取的只读材料') });
        }
    }
    return { references, books, rows };
}

// This planner never fetches a record. Only tx targets already exposed to the
// manual editor may enter it. Filtering and fixed preferences cannot add one.
export function planRequest(source, catalogue, selected, opts = {}) {
    const {
        via = {}, pinned = [], scene = false, budget = false, limit = 24000,
        origin = 'app', delivery = 'inline', preset, extra, action, position,
        references = [], world = [],
    } = opts;
    const issues = [];
    const cap = budget ? limit : null;
    if (budget && !validLimit(limit)) issues.push('资料上限须为 1000 到 1000000 之间的整数。');
    const granted = new Map(catalogue.filter(f => !f.applied).map(f => [f.key, f]));
    const permissions = new Map();
    for (const row of selected) {
        const field = granted.get(row.key);
        if (!field || permissions.has(row.key) || !['review','read'].includes(row.mode)) {
            issues.push('字段已处理、重复或未获准，请重新选择。');
            continue;
        }
        const providedBy = Object.hasOwn(via, field.owner) ? via[field.owner] : origin;
        if (!Object.hasOwn(sources, providedBy)) { issues.push('资料来源无效。'); continue; }
        // Restrict the actual evaluator (including pasted and recovered
        // events), not just the model instructions for a purchase-only run.
        const mode = action === 'purchase' && !field.paid ? 'read' : row.mode;
        permissions.set(row.key,{ ...field, mode, providedBy });
    }
    const choices = allocation([...permissions.values()], new Set(pinned), scene);
    const required = choices.filter(r => r.required);
    if (!required.some(r => r.field.mode === 'review')) issues.push(action === 'purchase'
        ? '只核对购入时，请选择一个允许核对的账户。' : '请选择至少一个可建议修改的字段。');
    const separate = delivery === 'preset' && world.length > 0;
    const refs = referencesOf(required.map(r => r.field), references, world, separate);
    const books = refs.books.length ? JSON.stringify(refs.books) : '';
    const fixed = { extra, action, position, references: refs.references, statusRules: opts.statusRules };
    const base = composeRequest(source, required.map(r=>r.field), fixed);
    let used = base.prompt.length + books.length, count = required.length;
    const reserve = row => {
        const chars = size(promptField(row.field, count)) + (count ? 1 : 0);
        if (!row.required && budget && (used + chars > cap || count >= 120)) {
            row.keep = false;
            row.reason = count >= 120 ? '超出 120 个字段' : '超出本次字符上限';
            return;
        }
        count++;
        used += chars;
    };
    for (const row of choices) if (!row.required && row.keep) reserve(row);
    // Number by display order, never by priority. The total serialized cost
    // stays the same because only F1..Fn move, not their combined length.
    const chosen = choices.filter(row => row.keep);
    const fields = chosen.map((row,i) => {
        row.chars = size(promptField(row.field,i)) + (i ? 1 : 0);
        row.number = 'F' + (i + 1);
        return row.field;
    });
    const ready = referencesOf(fields, references, world, separate);
    const material = ready.books.length ? JSON.stringify(ready.books) : '';
    const request = composeRequest(source, fields, { ...fixed, references: ready.references });
    const total = request.prompt.length + material.length;
    if (fields.length > 120) issues.push('核对字段超过 120 项，请缩小范围。');
    if (budget && total > cap) issues.push('提示超出上限 ' + (total - cap) + ' 字符，不能截断必需内容，请减少选项。');
    if (fields.some(f => f.providedBy === 'world') && !world.length)
        issues.push('请先选取提供现值的世界书条目。');
    const blocks = preset?.blocks?.filter(b => b.enabled) ?? [];
    if (fields.some(f => f.providedBy === 'preset') && !blocks.some(b => b.type === 'text'))
        issues.push('当前连接没有启用非空的自定义预设文字，请检查 AI 设置。');
    if (material && blocks.filter(b => b.type === 'books').length !== 1)
        issues.push('要通过预设放置世界资料，请在 AI 设置中恰好启用一个世界书块。');
    const map = new Map(choices.map(row => [row.field.key, row]));
    const report = catalogue.map(f => {
        const row = map.get(f.key);
        const label = f.name + ' · ' + f.title;
        if (!row) return { label, chars: 0, keep: false, reason: f.applied ? '本楼已处理' : '未授权提供' };
        const via = row.keep ? ' · ' + sources[row.field.providedBy] : '';
        return { label, chars: row.chars, keep: row.keep, number: row.number, reason: row.reason + via };
    });
    const overheadChars = total - chosen.reduce((sum,row) => sum + row.chars, 0)
        - ready.rows.reduce((sum,row) => sum + row.chars, 0);
    return {
        ...request, fields, total, cap, issues, report: [...report,...ready.rows], overhead: overheadChars,
        materials: material ? { books: material } : undefined,
        preset: material || fields.some(f => f.providedBy === 'preset') ? preset : undefined,
    };
}
