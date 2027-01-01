export const modes = { reusable: '可反复用', consume: '按件消耗', charges: '按次数消耗' };
export const empty = () => ({ items: [], accounts: [], templates: [], journal: [] });
const maxUnits = 999999999;
const maxMoney = 99999999999999;
const check = (ok, text) => { if (!ok) throw Error(text); };
const whole = (n, max = maxUnits) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const text = (s, limit = 4000) => typeof s === 'string' && !s.includes('\0') && s.length <= limit;
const name = s => text(s, 120) && s.trim() === s && s !== '' && !/[\n\r]/u.test(s);
const id = s => name(s) && !/\s/u.test(s) && !s.startsWith('@');
const shape = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));

export function units(raw) {
    check((typeof raw === 'string' || typeof raw === 'number') && /^\d{1,9}$/u.test(String(raw)),
        '数量和次数须为 0 至 999999999 的整数。');
    return Number(raw);
}

// All arithmetic uses integer hundredths. Never convert decimal input through floating point.
export function cents(raw) {
    check(typeof raw === 'string' && /^\d{1,12}(?:\.\d{1,2})?$/u.test(raw), '金额请填非负数，最多十二位整数、两位小数。');
    const [major, fraction = ''] = raw.split('.');
    return Number(major + fraction.padEnd(2, '0'));
}

export function amount(n) {
    return (n < 0 ? '-' : '') + Math.floor(Math.abs(n) / 100) + '.' + String(Math.abs(n) % 100).padStart(2, '0');
}

const shared = ['id', 'name', 'mode', 'charges', 'action', 'slot', 'layer', 'appearance'];
const itemKeys = [...shared, 'owner', 'quantity', 'worn', 'condition', 'damage', 'locked'];
const accountKeys = ['id', 'owner', 'name', 'unit', 'balance', 'locked'];
const entryKeys = ['type', 'source', 'title', 'reason', 'delta', 'balance', 'draft', 'batch'];

export function validate(value) {
    const keys = Object.keys(empty());
    check(shape(value, keys) && keys.every(k => Array.isArray(value[k])), '背包与账本格式无效。');
    const ids = new Set(), occupied = new Set(), balances = new Map(), kinds = new Map();
    const identify = row => {
        check(id(row.id) && !ids.has(row.id), '记录标识无效或重复。');
        ids.add(row.id);
        check(name(row.name), '请填写物品、模板或账户名称。');
    };
    function validateItem(it, template) {
        check(shape(it, template ? shared : itemKeys), '物品或模板格式无效。');
        identify(it);
        kinds.set(it.id, template ? 'template' : 'item');
        check(typeof it.mode === 'string' && Object.hasOwn(modes, it.mode) &&
            whole(it.charges) && (it.mode === 'charges' || it.charges === 0), '道具次数或用法无效。');
        check([it.slot, it.layer].every(s => s === '' || name(s)) && (it.slot || !it.layer), '请先填写穿戴部位，再指定层次。');
        check(text(it.action) && text(it.appearance), '行动或外观描述过长。');
        if (template) return;
        check(name(it.owner) && whole(it.quantity), '请填写持有人和有效数量。');
        check(typeof it.worn === 'boolean' && typeof it.locked === 'boolean' &&
            text(it.condition, 120) && text(it.damage, 120), '物品状态无效。');
        check(!(it.slot || it.mode === 'charges') || it.quantity <= 1, '有部位或次数的物品请单件登记。');
        if (it.worn) {
            check(it.slot && it.quantity === 1, '穿戴物品需要部位且数量为一。');
            const key = JSON.stringify([it.owner, it.slot, it.layer]);
            check(!occupied.has(key), '同一人物在该部位和层次上已有穿戴物。');
            occupied.add(key);
        }
    }
    for (const it of value.items) validateItem(it, false);
    for (const it of value.templates) validateItem(it, true);
    for (const a of value.accounts) {
        check(shape(a, accountKeys), '账户格式无效。');
        identify(a);
        kinds.set(a.id, 'account');
        check(name(a.owner) && name(a.unit) && typeof a.locked === 'boolean' && whole(a.balance, maxMoney),
            '请核对账户持有人、单位和余额。');
    }
    for (const entry of value.journal) {
        check(shape(entry, entryKeys) && id(entry.source) && text(entry.title, 512) && entry.title.trim() &&
            text(entry.reason) && entry.reason.trim() && text(entry.draft, 8000) &&
            (entry.batch === '' || id(entry.batch)), '流水格式无效。');
        check(!kinds.has(entry.source) || kinds.get(entry.source) === entry.type, '流水与所属记录类型不符。');
        kinds.set(entry.source, entry.type);
        if (entry.type === 'account') {
            const before = balances.get(entry.source) ?? 0;
            check(Number.isSafeInteger(entry.delta) && entry.delta !== 0 && whole(entry.balance, maxMoney) &&
                before + entry.delta === entry.balance && !entry.draft, '账户流水金额不一致。');
            balances.set(entry.source, entry.balance);
        } else {
            check(entry.type === 'item' && entry.delta === 0 && entry.balance === 0, '物品记录无效。');
        }
    }
    for (const a of value.accounts) {
        check(a.balance === (balances.get(a.id) ?? 0), '余额与账户流水不一致。');
        balances.delete(a.id);
    }
    check([...balances.values()].every(n => n === 0), '不可移除有余额的账户。');
    return true;
}

const title = it => it.owner + ' · ' + it.name;
const accountName = a => title(a) + '（' + a.unit + '）';
export const usage = it => it.mode === 'charges' ? '剩余 ' + it.charges + ' 次' : modes[it.mode];
export function description(it) {
    return [usage(it), it.slot && [it.worn ? '穿戴中' : '未穿戴', it.slot, it.layer].filter(Boolean).join(' · '),
        it.condition, it.damage, it.appearance].filter(Boolean).join('，');
}
export function entryText(row) {
    const money = row.type === 'account' ? ' ' + (row.delta > 0 ? '+' : '') + amount(row.delta) +
        '，余额 ' + amount(row.balance) : '';
    return row.title + money + ' · ' + row.reason;
}
export function summary(v) {
    return v.items.length + ' 条物品 · ' + v.accounts.length + ' 个账户 · ' + v.journal.length + ' 条记录';
}
export function references(v) {
    return [
        ...v.items.map(it => ({ id: it.id, title: title(it), text: it.quantity + ' 件，' + description(it) })),
        ...v.accounts.map(a => ({ id: a.id, title: title(a), text: amount(a.balance) + ' ' + a.unit })),
    ];
}

// Only project fields already visible to manual reference tools. Ownership
// changes are checked by the permission service before returning a saved link.
export function personOverview(v, personId, prefs) {
    validate(v);
    const rows = new Map(references(v, prefs).map(row => [row.id, row]));
    function project(item, kind) {
        const row = rows.get(item.id);
        return row ? [{ ref: item.id, subject: item.owner, kind, title: row.title, text: row.text }] : [];
    }
    return [
        ...v.items.flatMap(item => project(item, item.worn && item.quantity > 0 ? 'worn' : 'item')),
        ...v.accounts.flatMap(account => project(account, 'account')),
    ];
}
export function describe(v) {
    const lock = it => it.locked ? '（联动锁定）' : '';
    return [summary(v), ...v.items.map(it => title(it) + ' × ' + it.quantity + lock(it) + '\n' +
        description(it) + (it.action ? '\n行动：' + it.action : '')),
        ...v.accounts.map(a => accountName(a) + ' ' + amount(a.balance) + lock(a)),
        ...v.templates.map(t => '模板 · ' + t.name + '\n' + description(t) + '\n' + t.action),
        ...v.journal.map((row, i) => (i + 1) + '. ' + entryText(row) + (row.draft ? '\n' + row.draft : '')),
    ].join('\n');
}
export function mapText(v, map) {
    const transform = it => ({ ...it, action: map(it.action), appearance: map(it.appearance) });
    return { ...v, accounts: v.accounts.map(a => ({ ...a })), items: v.items.map(transform), templates: v.templates.map(transform),
        journal: v.journal.map(row => ({ ...row, reason: map(row.reason), draft: map(row.draft) })) };
}

function lookup(rows, key) {
    const row = rows.find(it => it.id === key);
    check(row, '未找到记录，请重新选择。');
    return row;
}
function record(v, it, reason, draft = '', batch = '') {
    v.journal.push({ type: 'item', source: it.id, title: title(it), reason, delta: 0, balance: 0, draft, batch });
}
function post(v, a, delta, reason, batch = '') {
    const balance = a.balance + delta;
    check(whole(balance, maxMoney), balance < 0 ? '余额不足。' : '余额超出上限。');
    check(delta !== 0 && Number.isSafeInteger(delta), '金额必须大于零。');
    a.balance = balance;
    v.journal.push({ type: 'account', source: a.id, title: accountName(a), reason, delta, balance, draft: '', batch });
}
function stock(v, it, quantity, reason, batch = '') {
    check(whole(quantity), '库存不足或超过上限。');
    check(it.quantity !== quantity, '数量没有变化。');
    record(v, it, it.quantity + ' → ' + quantity + ' 件 · ' + reason, '', batch);
    it.quantity = quantity;
    if (!quantity) it.worn = false;
}

export function draftFor(it, target, intent) {
    const tokens = { 人物: it.owner, 物品: it.name, 对象: target, 意图: intent };
    const template = it.action.trim() || '{人物}使用{物品}' + (target ? '，对象是{对象}' : '') +
        (intent ? '，打算{意图}' : '') + '。';
    const rendered = template.replace(/\{(人物|物品|对象|意图)\}/gu, (_, key) => tokens[key]);
    check(text(rendered, 8000) && rendered.trim(), '行动内容为空或超过 8000 字，请调整模板。');
    return rendered;
}

export function transact(value, cmd) {
    validate(value);
    const v = structuredClone(value);
    const fresh = key => {
        check(id(key) && !v.journal.some(row => row.source === key), '请使用新的记录标识。');
        return key;
    };
    const findItem = () => lookup(v.items, cmd.id);
    const account = () => lookup(v.accounts, cmd.id);
    check(text(cmd.reason ?? ''), '请核对操作原因。');
    const reason = cmd.reason?.trim() || '';
    const data = cmd.data;
    switch (cmd.type) {
    case 'editTemplate':
        v.templates[v.templates.indexOf(lookup(v.templates, cmd.id))] = { ...data, id: cmd.id };
        break;
    case 'template':
        v.templates.push({ ...data, id: fresh(cmd.id) });
        break;
    case 'removeTemplate':
        v.templates.splice(v.templates.indexOf(lookup(v.templates, cmd.id)), 1);
        break;
    case 'add': {
        const it = { ...data, id: fresh(cmd.id), worn: false, locked: false };
        v.items.push(it);
        record(v, it, '入库 ' + it.quantity + ' 件');
        if (cmd.payFrom) {
            check(it.quantity > 0, '购买的物品数量须大于零。');
            const a = lookup(v.accounts, cmd.payFrom);
            post(v, a, -cents(cmd.price), '购入 ' + title(it) + ' × ' + it.quantity);
        }
        break;
    }
    case 'profile': {
        const it = findItem();
        for (const key of ['name', 'slot', 'layer', 'appearance', 'action', 'condition', 'damage']) it[key] = data[key];
        break;
    }
    case 'stock':
        stock(v, findItem(), units(cmd.quantity), reason || '手动调整');
        break;
    case 'give': {
        const it = findItem(), count = units(cmd.count);
        check(count > 0 && count <= it.quantity, '转交数量须大于零且不能超过库存。');
        check(name(cmd.to) && cmd.to !== it.owner, '请填写不同的接收人。');
        record(v, it, '转交 ' + cmd.to + ' ' + count + ' 件');
        if (count === it.quantity) {
            it.owner = cmd.to;
            it.worn = false;
        } else {
            it.quantity -= count;
            v.items.push({ ...it, id: fresh(cmd.newId), owner: cmd.to, quantity: count, worn: false });
        }
        break;
    }
    case 'wear': {
        const it = findItem();
        check(it.slot && it.quantity === 1, '请先设置穿戴部位或补充库存。');
        if (!it.worn) {
            for (const old of v.items) {
                if (old.worn && old.owner === it.owner && old.slot === it.slot && old.layer === it.layer) {
                    old.worn = false;
                    record(v, old, '换下，改穿 ' + it.name);
                }
            }
        }
        it.worn = !it.worn;
        record(v, it, it.worn ? '穿戴' : '卸下');
        break;
    }
    case 'charge': {
        const it = findItem();
        check(it.mode === 'charges' && it.quantity && it.charges !== units(cmd.count), '仅可调整在手道具的剩余次数。');
        record(v, it, it.charges + ' → ' + cmd.count + ' 次 · ' + (reason || '补充或校正'));
        it.charges = units(cmd.count);
        break;
    }
    case 'use': {
        const it = findItem();
        check(it.quantity > 0, '物品已用完。');
        const draft = draftFor(it, cmd.target ?? '', cmd.intent ?? '');
        let cost = '不消耗';
        if (it.mode === 'consume') cost = '消耗一件，余 ' + (--it.quantity) + ' 件';
        if (!it.quantity) it.worn = false;
        if (it.mode === 'charges') {
            check(it.charges > 0, '剩余次数不足。');
            cost = '消耗一次，余 ' + (--it.charges) + ' 次';
        }
        record(v, it, '使用 · ' + cost, draft);
        break;
    }
    case 'remove': {
        const it = findItem();
        check(!it.worn, '请先卸下。');
        record(v, it, '移除 ' + it.quantity + ' 件');
        v.items.splice(v.items.indexOf(it), 1);
        break;
    }
    case 'account': {
        const a = { ...data, id: fresh(cmd.id), balance: 0, locked: false };
        v.accounts.push(a);
        const initial = cents(cmd.amount);
        if (initial) post(v, a, initial, '期初余额');
        break;
    }
    case 'close': {
        const a = account();
        check(!a.balance, '仅可删除零余额账户。');
        v.accounts.splice(v.accounts.indexOf(a), 1);
        break;
    }
    case 'income':
    case 'expense':
    case 'transfer': {
        const a = account(), n = cents(cmd.amount);
        check(reason, '请填写收支或转账事由。');
        if (cmd.type === 'transfer') {
            const b = lookup(v.accounts, cmd.to);
            check(a !== b && a.unit === b.unit, '请选择另一个相同单位的账户。');
            post(v, a, -n, '转给 ' + title(b) + ' · ' + reason);
            post(v, b, n, '来自 ' + title(a) + ' · ' + reason);
        } else post(v, a, cmd.type === 'income' ? n : -n, reason);
        break;
    }
    case 'lock': {
        const row = lookup([...v.items, ...v.accounts], cmd.id);
        row.locked = !row.locked;
        break;
    }
    default: throw Error('不支持此操作。');
    }
    validate(v);
    return v;
}

export function targets(value, prefs) {
    validate(value);
    const locked = new Set(prefs?.locked ?? []);
    const open = it => !it.locked && !locked.has(it.id);
    return [
        ...value.items.filter(open).map(it => ({ id: it.id + '.quantity', title: title(it) + ' · 数量',
            kind: 'number', value: String(it.quantity), hint: it.slot || it.mode === 'charges' ? '0 或 1' : '非负整数' })),
        ...value.accounts.filter(open).map(a => ({ id: a.id + '.balance', title: accountName(a) + ' · 余额',
            kind: 'number', value: amount(a.balance), unit: a.unit, hint: '非负，最多两位小数' })),
    ].filter(target => !locked.has(target.id));
}

export function applyTarget(value, edit, prefs) {
    const target = targets(value, prefs).find(t => t.id === edit?.id);
    check(target, '目标不存在或已锁定。');
    check(edit.before === target.value && typeof edit.after === 'string', '原值已变化，请重新核对。');
    const batch = edit.batch ?? '', by = edit.by ?? '联动';
    check(name(by) && (batch === '' || id(batch)) && text(edit.reason ?? ''), '请核对改写者和事由。');
    const reason = by + ' · ' + (edit.reason?.trim() || '调整');
    const v = structuredClone(value);
    const key = target.id.slice(0, target.id.lastIndexOf('.'));
    check(!batch || !v.journal.some(row => row.source === key && row.batch === batch), '这一批次已经入账。');
    if (target.id.endsWith('.balance')) {
        const a = lookup(v.accounts, key);
        post(v, a, cents(edit.after) - a.balance, reason, batch);
    } else stock(v, lookup(v.items, key), units(edit.after), reason, batch);
    validate(v);
    return v;
}

// A separate command for the manually confirmed purchase preview. It must never
// be exposed as an automatic numeric target or accept model-supplied ownership.
export function purchase(value, arg, prefs) {
    check(shape(arg, ['account', 'before', 'amount', 'item', 'quantity', 'batch']) &&
        typeof arg.account === 'string' && arg.account.endsWith('.balance') &&
        name(arg.item) && whole(arg.quantity) && arg.quantity > 0 &&
        typeof arg.batch === 'string' && /^[0-9a-fA-F]{64}$/u.test(arg.batch), '购入参数无效，请逐项核对。');
    const batch = arg.batch.toLowerCase();
    const editable = new Map(targets(value, prefs).map(t => [t.id, t]));
    check(!value.journal.some(r => r.batch.toLowerCase() === batch), '这次购入已经入账。');
    check(editable.has(arg.account), '付款账户不存在或已锁定。');
    check(editable.get(arg.account).value === arg.before, '付款账户原值已变化，请重新核对。');
    const cost = cents(arg.amount);
    check(cost > 0, '购买总价须大于零。');
    const next = structuredClone(value);
    const payer = lookup(next.accounts, arg.account.slice(0, -'.balance'.length));
    const matches = next.items.filter(it => it.owner === payer.owner && it.name === arg.item);
    check(matches.length <= 1, '该持有人有多条同名物品，请在背包中手动登记。');
    let item = matches[0];
    if (item) {
        check(editable.has(item.id + '.quantity'), '对应物品已锁定。');
        check(!item.slot && item.mode !== 'charges', '穿戴物和按次数使用的道具请逐件登记。');
    } else {
        const key = 'buy-' + batch;
        const locked = new Set(prefs?.locked ?? []);
        check(!next.journal.some(r => r.source === key) && !locked.has(key) &&
            !locked.has(key + '.quantity'), '新物品标识被占用或已锁定。');
        item = { id: key, name: arg.item, owner: payer.owner, quantity: 0, mode: 'reusable', charges: 0,
            action: '', slot: '', layer: '', appearance: '', condition: '', damage: '', worn: false, locked: false };
        next.items.push(item);
    }
    stock(next, item, item.quantity + arg.quantity, '购入 · ' + accountName(payer), batch);
    post(next, payer, -cost, '购入 ' + item.name + ' × ' + arg.quantity, batch);
    validate(next);
    return next;
}

export function generationSpec() {
    return {
        description: '只新增一项明确归属某人的物品。owner 为持有人，quantity 为正整数，appearance 写可见特征。' +
            'mode 为 reusable（保留）或 consume（按件消耗）。不要生成金额、指令、行动或转账。',
        example: { owner: '林岚', name: '车票', quantity: '1', appearance: '蓝色纸票', mode: 'consume' },
    };
}

export function applyGeneration(value, data, { id, source = [], mode = 'add' } = {}) {
    validate(value);
    check(mode === 'add' && data && typeof data === 'object' && !Array.isArray(data) &&
        Object.keys(data).every(k => Object.hasOwn(generationSpec().example, k)), '仅允许新增物品，不能改写账户或现有资料。');
    const { owner, name: label, quantity, appearance = '', mode: usageMode = 'reusable' } = data;
    check(name(owner) && name(label) && units(quantity) > 0 && text(appearance) &&
        ['consume', 'reusable'].includes(usageMode), '请核对持有人、物品名、数量和使用方式。');
    check(!value.items.some(it => it.owner === owner && it.name === label), '该持有人已有同名物品，请手动核对数量。');
    const v = transact(value, { type: 'add', id, data: {
        owner, name: label, quantity: units(quantity), appearance, mode: usageMode, charges: 0,
        slot: '', layer: '', action: '', condition: '', damage: '',
    } });
    const floors = Array.isArray(source) ? [...new Set(source.map(row => row?.floor)
        .filter(n => Number.isSafeInteger(n) && n > 0))] : [];
    v.journal.at(-1).reason += ' · 采用生成草稿' + (floors.length ? '（楼层 ' + floors.slice(0, 20).join('、') +
        (floors.length > 20 ? '等' : '') + '）' : '');
    validate(v);
    return v;
}
