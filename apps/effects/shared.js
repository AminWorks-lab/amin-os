import { defaults, requireValue, validatePreferences, validateSharedLibrary } from './library.js';

const ownLibrary = prefs => ({ groups:prefs.groups, skills:prefs.skills });
const empty = () => ({ groups:[], skills:[] });
const conflict = '共用能力库已变化，请重读后核对。未覆盖已有内容。';

// New shared IDs have their own prefix. Old local IDs remain untouched, even
// for a user-supplied local ID that happens to equal an account ID.
function project(local, shared) {
    const localIds = new Set([...local.groups,...local.skills].map(row=>row.id));
    const sharedIds = new Set([...shared.groups,...shared.skills].map(row=>row.id));
    const taken = new Set([...localIds,...sharedIds]);
    const aliases = new Map();
    for (const key of [...localIds].sort()) {
        if (!sharedIds.has(key)) continue;
        let alias, suffix=0;
        do {
            const prefix='shared_'+ (++suffix) + '_';
            alias=prefix+key.slice(0,128-prefix.length);
        } while (taken.has(alias));
        aliases.set(key,alias);
        taken.add(alias);
    }
    const mapped = key => aliases.get(key) ?? key;
    const groups = shared.groups.map(group => ({ ...group,id:mapped(group.id) }));
    const skills = shared.skills.map(skill => ({ ...skill,id:mapped(skill.id),group:mapped(skill.group) }));
    return { groups,skills };
}

// Presentation only. Neither library's capacity limit applies to the combined
// view. Only the caller's local reminders and quota accompany the projection.
export function desktopPreferences(localPrefs, sharedValue) {
    const local = { ...defaults(), ...localPrefs };
    if (sharedValue == null) return local;
    const shared = project(local,sharedValue);
    return { ...local, groups:[...local.groups,...shared.groups],skills:[...local.skills,...shared.skills],
        sharedSkills: new Set(shared.skills.map(item=>item.id)) };
}

// Keep the local identity for stacking/refresh when this user just published
// a copy. Different rules or groups must remain independently selectable.
export function launchChoices(library, prefs) {
    const choices = prefs.skills.filter(s => !s.hidden && !s.deleted);
    if (!library.available || !library.local.skills.length) return choices;
    const names = new Map(prefs.groups.map(g => [g.id,g.name]));
    const local = new Map();
    return choices.filter(s => {
        const sameName = local.get(s.name) ?? [];
        if (library.source(s)==='local') {
            sameName.push(s);
            local.set(s.name,sameName);
            return true;
        }
        return !sameName.some(row => names.get(row.group)===names.get(s.group) &&
            row.sourceId===s.sourceId && Object.keys(s).every(key=>key==='id' || key==='group' || row[key]===s[key]));
    });
}

const label = source => source.replace(/^(全局已启用|人设绑定) · /u,'世界书 · ');
function duplicate(a,b) {
    if (a.sourceId && b.sourceId) return a.sourceId === b.sourceId;
    if (a.source && b.source && label(a.source) === label(b.source)) {
        if (/ · \d+$/u.test(a.source) || a.name === b.name) return true;
    }
    return a.name.trim() === b.name.trim() && a.original.trim() === b.original.trim();
}

export function copyDefinitions(source, destination, selected, newId) {
    const groups=destination.groups.slice(), skills=destination.skills.slice();
    const mapped=new Map(), skipped=[], added=[];
    for (const skill of selected) {
        if (skill.deleted || skills.some(item=>duplicate(item,skill))) {
            skipped.push(skill.name);
            continue;
        }
        if (skill.group && !mapped.has(skill.group)) {
            const name=source.groups.find(g=>g.id===skill.group)?.name;
            requireValue(name,'请核对来源分组。');
            const matches=destination.groups.filter(g=>g.name===name);
            const reuse=matches.length===1 && source.groups.filter(g=>g.name===name).length===1;
            const group=reuse ? matches[0] : {id:newId(),name};
            if (!reuse) groups.push(group);
            mapped.set(skill.group,group.id);
        }
        const next={...skill,id:newId(),group:mapped.get(skill.group) ?? ''};
        skills.push(next);
        added.push(next.name);
    }
    const next={...destination,groups,skills};
    validatePreferences(next);
    return {next,skipped,added};
}

export function libraries({preferences,sharedLibrary,readOnly,newId},signal) {
    const stored=readOnly ? null : preferences?.read();
    const api=!readOnly && sharedLibrary;
    let local=structuredClone(stored?.value ?? defaults()), version=stored?.version ?? 0;
    validatePreferences(local);
    let shared=empty(), revision, projection, byId, reserved;
    const filters={all:{},local:{},shared:{}};
    function refresh() {
        projection=project(local,shared);
        byId=new Map(projection.skills.map((s,i)=>[s.id,shared.skills[i]]));
        reserved=new Set([local,shared,projection].flatMap(p=>[...p.skills,...p.groups].map(row=>row.id)));
    }
    refresh();
    async function read() {
        const result=await api.read(signal);
        requireValue(typeof result?.version==='string','无法核对共用库版本。');
        if (result.value!==null) validateSharedLibrary(result.value);
        return result;
    }
    const store={
        available:!!api, scope:api?'all':'local',
        get ready(){return revision!==undefined;},
        get target(){return store.scope==='local'?'local':'shared';},
        get local(){return local;},
        prefs(area=store.target){
            if (area==='local') return local;
            requireValue(store.ready,'请先读取共用能力库。');
            return {...defaults(),...shared};
        },
        get all(){
            return {...local,groups:[...local.groups,...projection.groups],skills:[...local.skills,...projection.skills]};
        },
        get visible(){return store.scope==='all'?store.all:store.scope==='local'?local:projection;},
        get filters(){return filters[store.scope];},
        clearFilters(){filters[store.scope]={};},
        id(area=store.target){
            const base=(area==='shared'?'shared_':'')+newId();
            let key=base.slice(0,128), suffix=0;
            while (reserved.has(key)) {
                const end='_'+(++suffix);
                key=base.slice(0,128-end.length)+end;
            }
            reserved.add(key);
            return key;
        },
        source(skill){return byId.has(skill.id)?'shared':'local';},
        raw(skill){return byId.get(skill.id) ?? skill;},
        groupId(key){
            if (store.target==='local') return local.groups.find(g=>g.id===key)?.id ?? '';
            return shared.groups[projection.groups.findIndex(g=>g.id===key)]?.id ?? '';
        },
        async load(verify){
            const result=await read();
            verify();
            shared=structuredClone(result.value ?? empty());
            revision=result.version;
            refresh();
        },
        async verify(skill, verify){
            if (!api || (skill && !byId.has(skill.id))) return;
            const result=await read();
            verify();
            if (!skill) requireValue(result.version===revision,conflict);
            else {
                const item=byId.get(skill.id);
                const fresh=result.value?.skills.find(s=>s.id===item.id);
                requireValue(fresh && JSON.stringify(fresh)===JSON.stringify(item),conflict);
            }
        },
        async write(next,area){
            validatePreferences(next);
            if (area==='shared') {
                requireValue(api && store.ready,'请先读取共用能力库。');
                const payload=ownLibrary(next);
                validateSharedLibrary(payload);
                const saved=await api.write(structuredClone(payload),revision,signal);
                requireValue(typeof saved?.version==='string','请重新读取共用能力库并核对保存结果。');
                shared=payload;
                revision=saved.version;
            } else {
                const saved=preferences ? await preferences.write(structuredClone(next),version) : {version};
                local=next;
                version=saved.version;
            }
            refresh();
        },
    };
    return store;
}
