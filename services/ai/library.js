import { ensure, object, uniqueId, packageId } from '../../core/guard.js';
import { blank, readConfig, profile, baseURL, independent } from './config.js';

const check = (ok,message) => ensure(ok,'AI_LIBRARY',message);
const label = name => {
    check(typeof name === 'string' && name.trim() && name.trim().length <= 60 && !/[\r\n\0]/u.test(name),'配置名称需为 1 至 60 个字符。');
    return name.trim();
};

// Keep only channel fields. In particular, an arbitrary stop string may contain
// part of the originating story and must never become part of another chat.
export function portable(p, name) {
    const base = blank();
    base.profiles[0] = {...p,id:'host',name:label(name),preset:'basic'};
    const clean = readConfig(base).profiles[0];
    if (clean.mode !== 'profile') clean.connection = '';
    if (!independent(clean)) {
        clean.params = {};
        clean.stream = clean.structured = false;
    }
    delete clean.params.stop;
    const {id,preset,...result} = clean;
    return result;
}

function extras(source) {
    const out = {};
    if (source.preset !== undefined) {
        const config = blank();
        config.presets = [{...source.preset,id:'basic'}];
        const { name,blocks } = readConfig(config).presets[0];
        out.preset = { name,blocks:blocks.map(b => b.type === 'text' ? b : {...b,text:''}) };
    }
    if (source.apps !== undefined) {
        check(Array.isArray(source.apps) && source.apps.length <= 128 && source.apps.every(packageId) &&
            new Set(source.apps).size === source.apps.length,'应用分配草案无效。');
        out.apps = [...source.apps];
    }
    return out;
}

export function validateLibrary(value) {
    const bad = '本机连接库格式异常，请保留原记录。';
    check(object(value) && typeof value.token === 'string' && value.token.length <= 100 &&
        Array.isArray(value.items) && value.items.length <= 40 && (value.token || !value.items.length),bad);
    const ids = new Set(), names = new Set();
    const items = value.items.map(entry => {
        check(object(entry) && typeof entry.id === 'string' && entry.id && entry.id.length <= 100 &&
            !ids.has(entry.id) && object(entry.profile),bad);
        const p = portable(entry.profile,entry.profile.name);
        const key = p.name.toLowerCase();
        check(!names.has(key),'已有同名配置，请换一个名称。');
        names.add(key);
        ids.add(entry.id);
        return {id:entry.id,profile:p,...extras(entry)};
    });
    return {token:value.token,items};
}

export function editLibrary(library,command,config) {
    const {op,id,name} = command;
    const items = library.items.slice();
    const index = items.findIndex(entry => entry.id === id);
    check(['new','update','rename','remove'].includes(op),'请选择有效操作。');
    function capture() {
        const p = config.profiles.find(row => row.id === command.source);
        check(p,'请先在本聊天保存要共享的连接。');
        const data = {profile:portable(p,name)};
        if (command.preset === true) data.preset = config.presets.find(row => row.id === p.preset);
        if (command.apps === true) data.apps = config.routes.filter(r=>r.id===p.id).map(r=>r.app);
        return data;
    }
    if (op === 'new') {
        check(items.length < 40,'本机最多保存 40 份连接配置。');
        items.push({id:uniqueId(),...capture()});
    } else {
        check(index >= 0,'本机配置已移除，请重新载入。');
        if (op === 'remove') items.splice(index,1);
        else if (op === 'rename') items[index] = {...items[index],profile:portable(items[index].profile,name)};
        else items[index] = {id,...capture()};
    }
    return validateLibrary({token:uniqueId(),items});
}

// Each imported channel gets an isolated request-only preset. Never reuse a
// preset whose editable text may contain information from the current chat.
export function appendDraft(value,entry,{asDefault=false,preset:includePreset=false,apps=false}={}) {
    const p = entry.profile;
    const config = readConfig(value);
    check(config.profiles.length < 40 && config.presets.length < 40,'本聊天的连接或预设已满，请先整理。');
    const names = new Set(config.profiles.map(row => row.name));
    const name = label(p.name);
    let title = name, i = 2;
    while (names.has(title)) title = name.slice(0,54)+' ('+(i++)+')';
    const preset = includePreset && entry.preset ? {...entry.preset,id:uniqueId()} :
        {...blank().presets[0],id:uniqueId(),name:('仅本次要求 · '+title).slice(0,60)};
    const row = {...portable(p,title),id:uniqueId(),preset:preset.id};
    config.profiles.push(row);
    config.presets.push(preset);
    if (apps && entry.apps?.length) {
        config.routes = config.routes.filter(r=>!entry.apps.includes(r.app));
        for (const app of entry.apps) config.routes.push({app,id:row.id});
    }
    if (asDefault) config.defaultId = row.id;
    return readConfig(config);
}

export function fromHost(ctx) {
    const s = ctx.chatCompletionSettings;
    check(ctx.mainApi === 'openai' && s,'当前酒馆没有可复制的聊天补全连接。');
    const provider = s.chat_completion_source;
    const builtins = {openai:'https://api.openai.com/v1',openrouter:'https://openrouter.ai/api/v1'};
    check(provider === 'custom' || Object.hasOwn(builtins,provider),'仅支持 OpenAI、OpenRouter 或自定义聊天补全。');
    check(!s.reverse_proxy && !s[provider+'_endpoint'] && !Object.keys(s.additional_parameters?.[provider] ?? {}).length &&
        !(provider === 'custom' && ([s.custom_include_body,s.custom_exclude_body,s.custom_include_headers].some(x=>String(x??'').trim())
            || ctx.customProviders?.active?.())), '酒馆连接存在代理、额外参数或自定义提供方，请手动核对地址和模型。');
    const address = provider === 'custom' ? s.custom_url : builtins[provider];
    const model = s[provider+'_model'];
    check(typeof model === 'string' && model.trim(),'当前酒馆没有明确的模型名称。');
    return portable({...profile(),mode:'direct',base:baseURL(address),model},'酒馆 · '+provider);
}
