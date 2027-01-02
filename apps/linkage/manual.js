import { actions, validLimit } from './analysis.js';
import { sources } from './selection.js';
import { worldPicker } from './books.js';

// All manual preferences are identifiers, flags or numbers. Never persist
// source material, prompt text, a model connection or a selection grant.
export function manualOptions(parent, ui, { fields, host, check, initial, changed }) {
    const { add, flag } = ui;
    const old = initial?.options ?? {};
    function select(box, name, label, items, value) {
        const field = add(box,'label',label,'field');
        const node = add(field,'select',undefined,'',name);
        for (const [key,text] of Object.entries(items)) add(node,'option',text).value = key;
        if (Object.hasOwn(items,value)) node.value = value;
        node.onchange = changed;
        return node;
    }
    const panel = add(parent,'details','','panel stack','options');
    add(panel,'summary','资料来源、动作和预算');
    add(panel,'p','这里只调整手动核对请求。字段权限由上方选择决定，固定或指定来源都不会扩大权限。','muted');
    const controls = add(panel,'div','','pair');
    const origin = select(controls,'origin','现值来源',sources,old.origin);
    const delivery = select(controls,'delivery','世界书放置方式',{inline:'随核对资料提供',preset:'使用预设的世界书块'},old.delivery);
    const action = select(controls,'action','动作说明',Object.fromEntries(
        Object.entries(actions).map(([id,[name]])=>[id,name])),old.action);
    const position = select(controls,'position','规则位置',{before:'资料之前',after:'资料之后'},old.position);
    const help = add(panel,'small','','muted','source-help');
    const preset = () => {
        try { return host.analysisPreset?.(); }
        catch { return null; }
    };
    function describe() {
        const current = preset();
        const blocks = current?.blocks?.filter(b => b.enabled).map(b =>
            ({ request:'本次要求', text:'自定义文字', books:'世界书', card:'角色卡', chat:'聊天', map:'地图' })[b.type]) ?? [];
        help.textContent = [
            current ? '当前预设「' + current.name + '」 · ' + blocks.join(' → ') : '未获取模型预设摘要。',
            '由外部提供现值时，仍发送编号、标题、类型及许可，不附应用现值、提示或选项。请在最终请求确认页核实外部内容。',
            actions[action.value][1] || '常用动作包含普通变化、指定改写者及购入。动作说明不增加可执行操作。',
        ].join(' ');
    }
    panel.ontoggle = () => { if (panel.open) describe(); };
    action.onchange = () => { describe(); changed(); };
    const scope = add(panel,'details','','stack','pin-panel');
    add(scope,'summary','分应用指定来源与固定项');
    const filter = add(scope,'input',undefined,'','pin-filter');
    filter.type = 'search';
    filter.placeholder = '搜索应用或固定项';
    filter.setAttribute('aria-label',filter.placeholder);
    const owners = new Map(), pins = new Map();
    const pinSet = new Set(Array.isArray(old.pinned) ? old.pinned : []);
    function pin(group, id, label, key) {
        const toggle = flag(group,id,label,pinSet.has(key));
        toggle.onchange = changed;
        pins.set(key,toggle);
        return toggle.parentNode;
    }
    const rows = [];
    for (const [i,field] of fields.entries()) {
        if (field.applied) continue;
        if (!owners.has(field.owner)) {
            const section = add(scope,'div','','panel stack');
            const via = select(section,'via-' + owners.size,field.name,{inherit:'使用上方来源',...sources},old.via?.[field.owner]);
            pin(section,'pin-app-' + owners.size,'固定本应用中已选择的字段',field.owner);
            owners.set(field.owner,{section,via});
        }
        const {section} = owners.get(field.owner);
        const row = pin(section,'pin-' + i,field.title,field.key);
        rows.push({node:row, owner:field.owner, label:(field.name + ' ' + field.title).toLocaleLowerCase()});
    }
    filter.oninput = () => {
        const shown = new Set();
        for (const row of rows) {
            row.node.hidden = !row.label.includes(filter.value.trim().toLocaleLowerCase());
            if (!row.node.hidden) shown.add(row.owner);
        }
        for (const [key,owner] of owners) owner.section.hidden = !shown.has(key);
    };
    const scene = flag(panel,'scene','按已选当前场景筛选只读字段',old.scene === true);
    const budget = flag(panel,'limit-enabled','限制手动核对提示字符数',old.budget === true);
    const limit = add(add(panel,'label','字符上限（1000 至 1000000）','field'),'input',undefined,'','limit');
    limit.type='number';
    limit.min='1000';
    limit.max='1000000';
    limit.value=String(old.limit ?? 24000);
    limit.disabled = !budget.checked;
    budget.onchange = () => { limit.disabled = !budget.checked; changed(); };
    scene.onchange = limit.oninput = changed;
    add(panel,'small','仅用已选场景名、确认在场和物件与标题做字面匹配。没有场景线索时保留原范围。可改字段、固定项和明确勾选的额外参考不能被预算裁掉。','muted');
    const books = worldPicker(parent,ui,host,check,changed);
    const details = add(parent,'details','','stack','report');
    add(details,'summary','查看纳入和排除理由');
    const stats = add(details,'small','','muted','report-count');
    const tools = add(details,'div','','pair');
    const query = add(add(tools,'label','搜索标题或理由','field'),'input',undefined,'','report-filter');
    query.type = 'search';
    const state = select(tools,'report-kind','显示范围',{all:'全部项目',yes:'仅纳入',no:'仅排除'});
    const results = add(details,'div','','stack','report-list');
    results.style.maxHeight = '22rem';
    results.style.overflow = 'auto';
    function options() {
        return {
            origin:origin.value, action:action.value, position:position.value, delivery:delivery.value,
            scene:scene.checked, budget:budget.checked,
            limit:!budget.checked && !validLimit(Number(limit.value)) ? 24000 : Number(limit.value),
            via:Object.fromEntries([...owners].filter(([,item])=>item.via.value !== 'inherit').map(([id,item])=>[id,item.via.value])),
            pinned:[...pins].filter(([,toggle])=>toggle.checked).map(([id])=>id),
        };
    }
    function display(plan) {
        if (!details.open) return;
        results.replaceChildren();
        if (!plan?.report) { stats.textContent = plan?.message || '请重新核对选择。'; return; }
        const needle = query.value.trim().toLocaleLowerCase();
        let shown = 0;
        for (const row of plan.report) {
            if (state.value === 'yes' && !row.keep || state.value === 'no' && row.keep) continue;
            const text = (row.keep ? '纳入 ' : '排除 ') + (row.number ? row.number + ' · ' : '') +
                row.label + ' · ' + row.chars + ' 字符 · ' + row.reason;
            if (!text.toLocaleLowerCase().includes(needle)) continue;
            shown++;
            add(results,'div',text,row.keep ? '' : 'muted');
        }
        stats.textContent = '显示 ' + shown + '/' + plan.report.length + ' 项。核对资料和规则共 ' +
            plan.total + (plan.cap === null ? ' 字符（按连接上下文）' : '/' + plan.cap + ' 字符') + '，含本楼、规则及格式 ' + plan.overhead +
            ' 字符。按序列化后的字符计数，不是模型 token，不包含预设自带文字。' + plan.issues.join(' ');
    }
    details.ontoggle = state.onchange = query.oninput = changed;
    return {
        options, books, display,
        loadRange(o) {
            origin.value = o.origin;
            delivery.value = o.delivery;
            action.value = o.action;
            position.value = o.position;
            scene.checked = o.scene;
            budget.checked = o.budget;
            limit.disabled = !o.budget;
            limit.value = String(o.limit);
            for (const [id,item] of owners) item.via.value = o.via[id] ?? 'inherit';
            for (const [id,toggle] of pins) toggle.checked = o.pinned.includes(id);
            filter.value = query.value = '';
            state.value = 'all';
            filter.oninput();
            books.clear();
            describe();
        },
        read() {
            const settings = options();
            const needsPreset = settings.origin === 'preset' || settings.delivery === 'preset' ||
                Object.values(settings.via).includes('preset');
            return { ...settings, world: books.read(), preset: needsPreset ? preset() : undefined };
        },
    };
}

export async function copyPreview(box, text, notice) {
    const doc = box.ownerDocument;
    try {
        await doc.defaultView.navigator.clipboard.writeText(text);
        notice('已复制。');
    } catch {
        box.value = text;
        box.hidden = false;
        box.focus();
        box.select();
        notice('剪贴板不可用，已选中内容，可手动复制。');
    }
}
