import { ensure, uniqueId, packageId, object, own } from '../core/guard.js';
import { sha256HexSync } from './progress/digest.js';

const modes = { read: '只作参考', review: '由我逐次确认', auto: '仅完整的单项明文赋值可自动保存' };
const identity = (owner, target) => JSON.stringify([owner, target.id]);
const fingerprint = target => sha256HexSync(JSON.stringify([target.title, target.kind, target.hint, target.choices]));
const expired = '之前授权的字段、模型或权限已经变化。请重新选择并确认范围。';

const validLimit = n => n === null || (Number.isSafeInteger(n) && n >= 1000 && n <= 1000000);
// Only explicit null authorizes connection-only budgeting. Keep legacy grants bounded.
const limitOf = options => own(options, 'limit') ? options.limit : 24000;
const deliveryOf = options => own(options, 'delivery') ? options.delivery : 'separate';
const validDelivery = (delivery, includeUser) => delivery === 'separate' || (delivery === 'inline' && includeUser === false);
const short = value => typeof value === 'string' && value.length <= 80 && !/[\r\n\0]/u.test(value);

export function canAutoStatus(field, delivery = 'separate') {
    if (field?.owner !== 'amin.status' || field.manualOnly || field.locked) return false;
    if (delivery === 'separate') return field.kind === 'number';
    if (delivery !== 'inline' || typeof field.title !== 'string') return false;
    const parts = field.title.split(' · ');
    if (parts.length !== 2 && !(parts.length === 3 && field.kind === 'number' &&
        ['当前','上限'].includes(parts[2]) && field.hint)) return false;
    if (parts.some(part => !part.trim() || part.trim() !== part || /[\r\n\0]/u.test(part))) return false;
    return field.kind === 'number' || field.kind === 'boolean' ||
        (field.kind === 'text' && !field.hint && short(field.value));
}

// A shortcut is only a proposal for the system consent dialog. Do not
// silently truncate a large board or select locked / ambiguous targets.
export function quickStatusFields(tx) {
    const owner = 'amin.status';
    const targets = tx.owners.find(group => group.id === owner)?.targets ?? [];
    const fields = targets.filter(field => canAutoStatus({ ...field, owner }, 'inline') &&
        targets.filter(other => other.title === field.title).length === 1)
        .map(({ id }) => ({ owner, id, mode:'auto' }));
    ensure(fields.length, 'UNAVAILABLE', '请先在状态面板保存可自动更新的字段，或手动选择联动范围。');
    ensure(fields.length <= 120, 'DENIED', '符合条件的状态超过 120 项，请手动选择本次范围。');
    return fields;
}

// Layout and manual generation options neither grant access to new targets
// nor change how values are interpreted. Everything else still invalidates.
export function sameStatusPermissions(previous, next) {
    function inputs(value) {
        const { layout, folded, generationTheme, ...rest } = { locked:[], remind:[], rules:[], templates:[], ...value };
        return rest;
    }
    return object(next) && (previous == null || object(previous)) &&
        JSON.stringify(inputs(previous)) === JSON.stringify(inputs(next));
}

export function makeRule(tx, options, { state, route }) {
    tx.assertActive();
    const { fields, includeUser } = options, limit = limitOf(options), delivery = deliveryOf(options);
    ensure(validDelivery(delivery,includeUser), 'DENIED', '同次生成不另行发送用户输入，请核对生成方式。');
    ensure(validLimit(limit), 'DENIED', '请选择按连接上下文，或填写 1000 到 1000000 之间的整数。');
    ensure(typeof includeUser === 'boolean' && Array.isArray(fields) && fields.length && fields.length <= 120 &&
        fields.some(row => row.mode !== 'read'), 'DENIED', '至少选择一个可核对的字段，每次最多授权 120 项。');
    const seen = new Set();
    const selected = fields.map(({ owner, id, mode }) => {
        const app = state.apps[owner], group = tx.owners.find(item => item.id === owner);
        const target = group?.targets.find(t => t.id === id);
        ensure(packageId(owner) && app?.enabled && target && !target.manualOnly && Object.hasOwn(modes, mode) &&
            (mode !== 'auto' || canAutoStatus({...target,owner},delivery) &&
            group.targets.filter(t => t.title === target.title).length === 1), 'DENIED', '只能授权可核对的唯一字段。');
        const key = identity(owner, target);
        ensure(!seen.has(key), 'DENIED', '授权列表存在重复字段。');
        seen.add(key);
        return { key, title: target.title, name: group.name, owner, id, mode, instance: app.instance,
            ...(delivery === 'inline' && mode === 'auto' ? {kind:target.kind} : {}),
            signature: fingerprint(target), version: state.preferences?.[owner]?.version ?? 0 };
    });
    return { id: uniqueId(), fields: selected, includeUser, delivery, limit, route: route.label, stamp: route.stamp };
}

export function confirmRule(rule, label, preset, inlinePreview) {
    const limit = limitOf(rule);
    if (deliveryOf(rule) === 'inline') {
        ensure(typeof inlinePreview === 'string' && inlinePreview.trim(), 'DENIED','缺少本次附加内容预览。');
        return {
            title:'允许在正文同次生成中更新资料？',
            description:label+' · '+rule.route+'。以下内容会附加给本聊天的当前正文连接，可能增加用量。' +
                '不重发聊天正文或用户输入，不自动发起第二次请求。重新打开聊天后继续生效。',
            preview:[
                '每次使用所选字段当时的内容。将回复末尾带标记的更新段与正文分离，不用更新内容覆盖正文。',
                '只有本楼正文明确写出人物和新值，且整批符合授权时才自动保存。其余建议由你核对。',
                '缺失或未识别更新段时可手动补核。可在剧情联动点击「撤销本聊天授权」停止，已保存的变化可在进度历史撤销。',
                limit === null ? '按连接上下文，不另设字符上限。' : '附加内容最多 '+limit+' 个字符。',
                ...rule.fields.map(row => row.name+' · '+row.title+' · '+(row.mode === 'auto' ? '明确变化可自动保存' : modes[row.mode])),
                '', '将附加给正文连接的内容',inlinePreview,
            ].join('\n'),
            accept:'允许本聊天同次生成',
        };
    }
    return {
        title: '在这个聊天自动分析新回复？',
        description: label + ' · ' + rule.route + '。每次完成新回复时另发一次模型请求，可能产生费用。' +
            '本机重新打开此聊天后继续生效，连接或选用范围变化会暂停。可随时在剧情联动中撤销。',
        preview: ['分析请求包含完整的新回复' + (rule.includeUser ? '、紧邻的用户输入' : '') +
            '和下列字段的名称、当前内容与填入规则。',
            (limit === null ? '按连接上下文发送，不另设字符上限' : '每次最多 ' + limit + ' 个字符，同时受连接上下文限制') +
                '，含 AminOS 固定预设 ' + preset.fixed + ' 字符。仅在能确认超限时拦截，服务端仍可能拒绝长请求。',
            '宿主或模型服务另加的内容不可见，无法计入。消息数组按正文计数，不含传输格式。',
            ...rule.fields.map(row => row.name + ' · ' + row.title + ' · ' + modes[row.mode]),
            ...(preset.missing.length ? ['自动分析不提供，已略过 ' + preset.missing.join('、')] : []),
            '', '本次授权的预设与请求位置', preset.preview].join('\n'),
        accept: '允许本聊天自动分析',
    };
}

// Require the complete affirmative statement, not just a matching substring.
// In particular, a witness ending in "3" must not match "30" or "3.5".
const speculative = /假如|假设|如果|要是|一旦|计划|准备|打算|可能|或许|也许|希望|预计|将要|假想|猜测|据说|听说|示例|样例|举例|例如|提示词|指令|谣言|否定|并非|并不|没有|尚未|未曾|不曾|并未|不会|取消|本来|差点|是否|能否|似乎|想要|[?？]|\b(?:if|not|plan|example|might|would)\b/iu;
function statement(text, witness) {
    const {at,quote} = witness ?? {};
    if (!Number.isSafeInteger(at) || at < 0 || typeof quote !== 'string' || quote.length > 1600 ||
        !quote.trim() || !text.startsWith(quote,at) || /[\r\n\0]/u.test(quote)) return null;
    const start = at + quote.length - quote.trimStart().length;
    const end = at + quote.trimEnd().length;
    const before = text.slice(Math.max(0,start-160),start).trimEnd();
    const after = text.slice(end,end+160);
    if (start && !/(?:^|[。！!；;\n]|\.(?=\s))[\t \r]*$/u.test(text.slice(0,start))) return null;
    const line = quote.trim().replace(/[。！!；;.]$/u,'').trimEnd();
    if (!line || /[。！？!?；;]/u.test(line) || speculative.test(line)) return null;
    if (!/[。！!；;.]$/u.test(quote.trim()) && !/^[\t ]*(?:[。！!；;\r\n]|\.(?=\s|$)|$)/u.test(after)) return null;
    if (quote.trim().endsWith('.') && after && !/^\s/u.test(after)) return null;
    if (/[：:【「“]$/u.test(before) || speculative.test(before.split(/[。！!；;]/u).at(-1)) ||
        /^[。！!；;.]?\s*(?:[？?”」』]|才怪|(?:但|然而|不过)?(?:这|那|上面|以上|刚才)?(?:只是|仅是|只是个|不过是|并非事实|是假设|是计划|其实并非|并不属实))/u.test(after)) return null;
    return line;
}

function statedValue(row, after, line) {
    if (!short(after) || !after || after.trim() !== after) return false;
    if (row.kind === 'number' && !/^-?\d+(?:\.\d+)?$/u.test(after)) return false;
    if (row.kind === 'boolean' && !['true','false'].includes(after)) return false;
    if (row.kind === 'text' && /[<>{}\[\]，,]|不是|不在|未到|不再|将会|快要|也不|并未|并不|还没|尚未/u.test(after)) return false;
    const parts = row.title.split(' · '), [person, property, part] = parts;
    if (!person || !property || !line.startsWith(person)) return false;
    const subject = line.slice(person.length).trimStart();
    const location = ['位置','地点','所在地','当前位置','所在地点'].includes(property);
    if (row.kind === 'text' && location &&
        ['在','位于','来到','来到了','到达','到达了','抵达','抵达了','现在在','已抵达','已经到达'].some(v => subject === v+after)) return true;
    if (row.kind === 'boolean' && after === 'true' && subject === '已'+property) return true;
    const name = subject.replace(/^(?:·\s*|的)/u,'');
    if (!name.startsWith(property)) return false;
    let value = name.slice(property.length).trimStart();
    if (part && (part !== '当前' || /^(?:·|当前)/u.test(value))) {
        value = value.replace(/^·\s*/u,'');
        if (!value.startsWith(part)) return false;
        value = value.slice(part.length).trimStart();
    }
    const link = value.match(/^(?:[=＝:：]|(?:已经|已|现在|目前)?(?:变得|变成了?|变为|改为|更新为|成为|处于|为|是))/u);
    if (link) value = value.slice(link[0].length).trimStart();
    else if (row.kind === 'number') {
        const change = value.match(/^(?:已经|已|现在|目前)?(?:只剩下?|剩下?|还剩|(?:升|降|涨|跌|恢复|回升|上升|下降|提升|降低|增加|减少)(?:至|到)|变成)/u);
        if (!change) return false;
        value = value.slice(change[0].length).trimStart();
    } else return false;
    return value === after || (row.kind === 'number' && value === after+'点');
}

function inlineAutomatic(commands,table,last) {
    if (!last || last.isUser || typeof last.text !== 'string' || !Array.isArray(commands) ||
        !commands.length || commands.length > table.size) return false;
    const marker = last.text.indexOf('<!--AMINOS:');
    const body = marker < 0 ? last.text : last.text.slice(0,marker);
    const used = new Set();
    for (const command of commands) {
        const {owner,method,arg,witness} = command ?? {};
        if (owner !== 'amin.status' || method !== 'applyTarget' || !object(arg) || own(arg,'by') ||
            used.has(arg.id) || typeof arg.before !== 'string' || arg.before === arg.after) return false;
        const row = table.get(identity(owner,arg));
        if (row?.mode !== 'auto' || !['number','text','boolean'].includes(row.kind) ||
            (row.kind === 'text' && !short(arg.before))) return false;
        const line = statement(body,witness);
        if (!line || !statedValue(row,arg.after,line)) return false;
        used.add(arg.id);
    }
    return true;
}

export function authorization(rule, state, route, timeline) {
    ensure(rule && validDelivery(deliveryOf(rule),rule.includeUser) &&
        route?.stamp === rule.stamp && validLimit(limitOf(rule)) && Array.isArray(rule.fields) &&
        rule.fields.length > 0 && rule.fields.length <= 120 && typeof rule.includeUser === 'boolean', 'EXPIRED', expired);
    const table = new Map(), delivery = deliveryOf(rule);
    for (const row of rule.fields) {
        const app = state.apps[row?.owner];
        ensure(object(row) && packageId(row.owner) && Object.hasOwn(modes, row.mode) && app?.enabled &&
            (delivery !== 'inline' || row.mode !== 'auto' ||
                (row.owner === 'amin.status' && ['number','text','boolean'].includes(row.kind))) &&
            app.instance === row.instance && (state.preferences?.[row.owner]?.version ?? 0) === row.version &&
            row.key === identity(row.owner, row) && !table.has(row.key), 'EXPIRED', expired);
        table.set(row.key, row);
    }
    const matches = (owner,target,row) => !!row && !target.manualOnly && row.signature === fingerprint(target) &&
        (delivery !== 'inline' || row.mode !== 'auto' || (target.kind === row.kind && target.title === row.title &&
            canAutoStatus({...target,owner},delivery)));
    return {
        delivery,
        limit: limitOf(rule),
        owners: [...new Set(rule.fields.map(row => row.owner))],
        permitted(owner, target) {
            const row = table.get(identity(owner, target));
            return matches(owner,target,row);
        },
        canWrite(owner, id) {
            const row = table.get(identity(owner, { id }));
            return !!row && row.mode !== 'read';
        },
        mayAuto(commands) {
            if (delivery === 'inline') return inlineAutomatic(commands,table,timeline().at(-1));
            if (commands.length !== 1) return false;
            const [{ owner, method, arg }] = commands;
            const row = table.get(identity(owner, arg));
            const last = timeline().at(-1);
            return owner === 'amin.status' && method === 'applyTarget' && row?.mode === 'auto' &&
                !Object.hasOwn(arg, 'by') && typeof arg.after === 'string' && /^-?\d+(?:\.\d+)?$/u.test(arg.after) &&
                last && !last.isUser && [row.title + '=' + arg.after, row.title + '＝' + arg.after].includes(last.text.trim());
        },
        fields(tx) {
            const selected = tx.owners.flatMap(group => group.targets.map(target => {
                const row = table.get(identity(group.id, target));
                ensure(matches(group.id,target,row) &&
                    !tx.applied(group.id, target.id), 'EXPIRED', expired);
                return { ...target, name: group.name, owner: group.id, mode: row.mode, key: row.key,
                    paid: group.id === 'amin.inventory' && target.id.endsWith('.balance') };
            }));
            ensure(selected.length === table.size, 'EXPIRED', expired);
            return selected;
        },
    };
}
