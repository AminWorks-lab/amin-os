import { actions } from './analysis.js';
import { sources } from './selection.js';

// Account settings must never contain arbitrary package IDs, target IDs,
// chat-specific pin keys, saved values or a snapshot of the request.
const apps = {
    'amin.status':'状态面板', 'amin.copies':'资料副本', 'amin.map':'地图', 'amin.effects':'能力面板',
    'amin.characters':'人物卡', 'amin.relationships':'人物关系', 'amin.scene':'场景与时间',
    'amin.journal':'剧情档案', 'amin.inventory':'背包与账本', 'amin.information':'信息面板',
    'amin.organizations':'势力概览', 'amin.dice':'骰子与检定',
};
const titles = { skip:'不提供', read:'全部只读', review:'全部逐项核对' };
const app = id => typeof id === 'string' && Object.hasOwn(apps,id);
const record = value => value && typeof value === 'object' && !Array.isArray(value) &&
    [null,Object.prototype].includes(Object.getPrototypeOf(value));
const only = (value,keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const source = key => typeof key === 'string' && Object.hasOwn(sources,key);
const normalize = name => name.trim().normalize('NFKC').toLowerCase();
const suspicious = /(?:\b(?:sk-|rk-|gh[pousr]_|AIza|AKIA|xox[baprs]-)[\w-]{4,}|(?:api[-_ ]?key|access[-_ ]?token|authorization|password|secret|密钥|密码|令牌)\s*[:=：]|\b(?:bearer|basic)\s+\S+|-----BEGIN .*PRIVATE KEY-----|[a-z0-9_+\/-]{32,}|https?:\/\/|\beyJ[\w-]+\.[\w-]+\.|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f])/iu;

function validateText(text, max) {
    if (typeof text !== 'string' || !text.trim() || text.length > max)
        throw Error('模板名称限 1 至 40 字，勾选的手写提示限 1 至 2000 字。');
    if (suspicious.test(text.normalize('NFKC')) || /\bamin\.[a-z0-9.-]+\b|["'](?:chatId|chat_id|messageId|candidateId|fieldId|apiKey)["']\s*:/iu.test(text))
        throw Error('模板疑似包含密钥、网址或标识符，请移除后再试。');
}

export function validateRangePresets(value) {
    if (!only(value,['items']) || !Array.isArray(value.items) || value.items.length > 30)
        throw Error('手动范围模板库格式无效或超过 30 份。');
    const names = new Set();
    for (const item of value.items) {
        if (!only(item,['name','includeUser','modes','options','extra']) || typeof item.includeUser !== 'boolean' ||
            !record(item.modes) || !Object.entries(item.modes).every(([id,mode])=>app(id) && ['read','review'].includes(mode)))
            throw Error('模板只能包含内置应用的手动范围。');
        validateText(item.name,40);
        if (/[\r\n]/u.test(item.name) || names.has(normalize(item.name))) throw Error('请使用不重复的单行名称。');
        names.add(normalize(item.name));
        if (Object.hasOwn(item,'extra')) validateText(item.extra,2000);
        const o = item.options;
        if (!only(o,['origin','action','position','delivery','scene','budget','limit','via','pinned']) ||
            !source(o.origin) || typeof o.action !== 'string' || !Object.hasOwn(actions,o.action) ||
            !['before','after'].includes(o.position) || !['inline','preset'].includes(o.delivery) ||
            typeof o.scene !== 'boolean' || typeof o.budget !== 'boolean' ||
            !Number.isInteger(o.limit) || o.limit < 1000 || o.limit > 78000 ||
            !record(o.via) || !Object.entries(o.via).every(([id,kind])=>app(id) && source(kind)) ||
            !Array.isArray(o.pinned) || !o.pinned.every(app) || new Set(o.pinned).size !== o.pinned.length)
            throw Error('请核对模板的来源、规则、固定应用和字符上限。');
    }
    if (new TextEncoder().encode(JSON.stringify(value)).length > 256 * 1024) throw Error('模板库超过 256 KiB。');
    return true;
}

export function captureRange({ name, extra, fields, choices, options, includeUser }) {
    const selected = new Map(choices.map(row=>[row.key,row.mode]));
    const modes = {}, mixed = [];
    for (const owner of Object.keys(apps)) {
        const intent = new Set(fields.filter(f=>f.owner === owner && !f.applied).map(f=>selected.get(f.key) ?? 'skip'));
        if (intent.size > 1) mixed.push(apps[owner]);
        else if (intent.size && !intent.has('skip')) modes[owner] = [...intent][0];
    }
    const {origin,action,position,delivery,scene,budget,limit} = options;
    const via = Object.fromEntries(Object.entries(options.via).filter(([id])=>app(id)));
    const pinned = options.pinned.filter(app);
    const item = {name:name.trim(),includeUser,modes,options:{origin,action,position,delivery,scene,budget,limit,via,pinned}};
    if (extra !== undefined) item.extra = extra.trim();
    validateRangePresets({items:[item]});
    return {item,mixed};
}

export function describeRange(item,fields) {
    const o = item.options;
    const rows = [item.name, sources[o.origin] + ' · ' + (o.delivery === 'preset' ? '预设世界书块' : '随资料提供世界书'),
        actions[o.action][0] + ' · 规则在资料' + (o.position==='after'?'之后':'之前'),
        (item.includeUser ? '包含相邻输入':'不含相邻输入') + ' · ' + (o.scene?'按当前场景筛选':'不按场景筛选'),
        o.budget ? '限制为 ' + o.limit + ' 字符' : '不另设预算，最多 78000 字符'];
    const ids = new Set([...Object.keys(item.modes),...Object.keys(o.via),...o.pinned]);
    for (const id of ids) {
        const n = fields.filter(f=>f.owner===id && !f.applied).length;
        rows.push([apps[id],titles[item.modes[id] || 'skip'],sources[o.via[id]] || '沿用来源',
            o.pinned.includes(id) ? '固定' : '',n ? '本聊天可选 '+n+' 项':'本聊天无可用项，跳过'].filter(Boolean).join(' · '));
    }
    rows.push('其他应用和混合选择均不提供。字段级固定项不复制。');
    if (item.extra) rows.push('手写提示全文\n'+item.extra);
    return rows.join('\n');
}

export function mountRangePresets(parent, ui, api, { signal, fields, check, verify, capture, apply }) {
    const {add,flag,run,notice} = ui;
    const panel = add(parent,'details','','panel stack','ranges');
    add(panel,'summary','跨聊天复用手动范围');
    add(panel,'small','同账号可复用。只记应用级来源、固定项、统一选择、动作、场景筛选和预算。混选或只选部分字段的应用会设为不提供。','muted');
    const slot = add(panel,'div','','stack');
    let loaded, busy = false;
    const action = task => async () => {
        if (busy) return;
        busy = true;
        panel.inert = true;
        try { check(); await task(); }
        finally { busy = false; panel.inert = false; }
    };
    async function read() {
        const result = await api.read(signal);
        check();
        const value = result.value ?? {items:[]};
        validateRangePresets(value);
        if (typeof result.version !== 'string') throw Error('无法核对模板库版本。');
        return { value:structuredClone(value), version:result.version };
    }
    async function refresh() {
        loaded = await read();
        render();
    }
    const load = run(panel,'range-load','读取或刷新模板库',action(refresh),'quiet');
    panel.ontoggle = () => { if (panel.open && !loaded && !busy) load.click(); };
    const store = add(panel,'div','','stack');
    const name = add(add(store,'label','新模板名称','field'),'input',undefined,'','range-name');
    name.maxLength = 40;
    const include = flag(store,'range-include','另写可跨聊天使用的提示词');
    const prompt = add(store,'textarea','','','range-extra');
    prompt.rows = 3;
    prompt.maxLength = 2000;
    prompt.placeholder = '不复制本次补充。请勿输入人物、聊天资料、网址或凭据。';
    prompt.hidden = true;
    include.onchange = () => { prompt.hidden = !include.checked; };
    const snapshot = () => captureRange({ ...capture(), fields, name:name.value,
        extra:include.checked ? prompt.value : undefined });
    const confirmed = async (params, version) => {
        if (await api.confirm({ ...params, signal }) !== true) return false;
        check();
        await verify();
        check();
        if ((await read()).version !== version) throw Error('模板库已变化，请刷新后重新核对。');
        return true;
    };
    async function write(items,version) {
        validateRangePresets({items});
        check();
        const result = await api.write({items},version,signal);
        check();
        loaded = {value:{items},version:result.version};
        render();
    }
    run(store,'range-save','预览并保存当前范围',action(async()=>{
        const {item,mixed} = snapshot();
        if (!loaded) await refresh();
        const {value:{items},version} = loaded;
        const index = items.findIndex(row=>normalize(row.name)===normalize(item.name));
        const next = [...items];
        next[index<0 ? next.length : index] = item;
        validateRangePresets({items:next});
        const preview = describeRange(item,fields) + (mixed.length?'\n混选已排除 · '+mixed.join('、'):'');
        const ok = await confirmed({ title:index<0?'保存到同账号模板库？':'覆盖同名范围模板？',
            description:'名称和手写提示会在同账号其他聊天可见。请核对全文，确保没有个人资料和凭据。不会保存当前字段、世界书或授权。',
            preview, accept:index<0?'保存模板':'覆盖模板', dangerous:index>=0 }, version);
        if (!ok) return;
        if (JSON.stringify(snapshot().item)!==JSON.stringify(item)) throw Error('选择已变化，请重新预览。');
        await write(next,version);
        name.value = prompt.value = '';
        include.checked = false;
        prompt.hidden = true;
        notice('已保存手动范围模板。');
    }));
    function render() {
        slot.replaceChildren();
        const {value:{items},version} = loaded;
        if (!items.length) { add(slot,'small','暂无模板。','muted'); return; }
        const picker = add(add(slot,'label','已存模板 · '+items.length+'/30','field'),'select',undefined,'','range-select');
        items.forEach((item,i)=>{add(picker,'option',item.name).value=String(i);});
        const preview = add(slot,'div','','muted','range-preview');
        preview.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:16rem;overflow:auto';
        const selected = () => items[Number(picker.value)];
        picker.onchange = () => {preview.textContent = describeRange(selected(),fields);};
        picker.onchange();
        const buttons = add(slot,'div','','row');
        run(buttons,'range-apply','复制为手动草案',action(async()=>{
            const item = selected();
            const ok = await confirmed({title:'将模板复制为本次手动选择？',
                description:'替换本页选择和补充说明，清空临时选材。按应用选择本聊天全部可用字段，请核对后再分析。不按同名匹配，不保存到本聊天或授权自动分析。',
                preview:describeRange(item,fields),accept:'复制到本页'},version);
            if (!ok) return;
            if (selected()!==item) throw Error('所选模板已变化。');
            apply(item);
            notice('已复制为手动草案。请核对字段，重新选择需要的世界书和临时参考。');
        }));
        run(buttons,'range-delete','删除模板',action(async()=>{
            const item = selected();
            const ok = await confirmed({title:'从同账号模板库删除“'+item.name+'”？',
                description:'不影响各聊天已经复制的选项。',dangerous:true,accept:'删除模板'},version);
            if (ok) await write(items.filter(row=>row!==item),version);
        }),'danger-text');
    }
}
