// The SDK owns chat and installation isolation. Keep a detached allowlist of
// form values here, never the editor, host service, input elements or secrets.
const privateText = /(?:\b(?:authorization|api[_-]?key|password|passphrase|access[_-]?token|secret|token|cookie|x-api-key)\s*["']?\s*[:=]|\bbearer\s+\S+|\b(?:sk|rk|pk|sess)-[\w-]{6,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|https?:\/\/[^\s/]*@|[?&](?:key|secret|token|auth|signature)=|密钥\s*[:：=]|口令\s*[:：=])/iu;
const resemblesKey = value => privateText.test(value) || /[a-zA-Z0-9_-]{40,}/u.test(value);
function safeAddress(value) {
    if (!value) return true;
    if (resemblesKey(value) || /[?#@%\\\s]|(?:^|\/)(?:key|api[_-]?key|token|auth|secret|password)(?:\/|$)/iu.test(value)) return false;
    try {
        const url = new URL(value);
        return !url.username && !url.password &&
            (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)));
    } catch { return false; }
}

export function formDraft(config, admin, {version,selected,preset,page,missing}) {
    const clean = value => {
        if (typeof value === 'string' && !resemblesKey(value)) return value;
        missing = true;
        return '';
    };
    function params(input) {
        try {
            // Rebuild via the same field and type allowlist as a real save.
            const values = admin.parameters(input);
            if (values.stop !== undefined && [values.stop].flat().some(resemblesKey)) throw Error();
            return values;
        } catch {
            missing = true;
            return ''; // cannot silently become a valid empty parameter object
        }
    }
    const profiles = config.profiles.map(p => {
        const {id,mode,maxTokens,timeout,parallel,stream,structured,preset} = p;
        const base = safeAddress(p.base) ? p.base : '';
        if (base !== p.base) missing = true;
        return {id,mode,maxTokens,timeout,parallel,stream,structured,preset,base,
            name:clean(p.name),model:clean(p.model),connection:clean(p.connection),params:params(p.params)};
    });
    const presets = config.presets.map(p => ({
        id:p.id,name:clean(p.name),
        blocks:p.blocks.map(({type,role,enabled,text})=>({type,role,enabled,text:type==='text'?clean(text):''})),
    }));
    const routes = config.routes.map(({app,id})=>({app,id}));
    return {dirty:true,version,selected,preset,page,missing,
        value:{version:config.version,defaultId:config.defaultId,profiles,presets,routes}};
}
