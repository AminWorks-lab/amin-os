import { ensure, object, own, packageId } from './guard.js';

function list(value, allowed) {
    return Array.isArray(value) && new Set(value).size === value.length &&
        value.every(name => typeof name === 'string' && allowed.includes(name));
}

function validate(m, contracts) {
    ensure(m?.manifest === 1 && m.api === 1 && m.kind === 'app' && packageId(m.id) &&
        typeof m.name === 'string' && m.name.trim() && /^\d+\.\d+\.\d+$/u.test(m.version) &&
        Number.isSafeInteger(m.dataVersion) && m.dataVersion >= 1, 'MANIFEST', '应用身份或版本不兼容。');
    ensure(list(m.surfaces, ['window', 'floor']) && m.surfaces.includes('window') &&
        (!m.surfaces.includes('floor') || (object(m.floor) && m.floor.label)) &&
        list(m.stores, ['chat', 'progress']) && m.stores.length <= 1 &&
        list(m.permissions, ['input', 'recent', 'generate', 'voice', 'sources', 'bookLibrary', 'references', 'preferences',
            'batch', 'worldbooks', 'timeline', 'modelSettings', 'analysis', 'protectInput', 'research', 'people', 'rangePresets', 'sharedLibrary']) &&
        list(m.provides, Object.keys(contracts)) && list(m.uses, Object.keys(contracts)) &&
        list(m.background, ['self.saved@1']), 'MANIFEST', '包含未知接口或权限。');
    if (m.automation) ensure(m.stores.includes('chat') && m.background.includes('self.saved@1') &&
        m.uses.includes(m.automation.name) && typeof m.automation.field === 'string' && m.automation.label,
        'MANIFEST', '自动规则与清单不一致。');
}

export function createDirectory(catalog, contracts) {
    const packages = new Map(), errors = [];
    for (const { manifest, load, loadModel, loadLibrary } of catalog) {
        try {
            validate(manifest, contracts);
            ensure(!packages.has(manifest.id) && typeof load === 'function', 'DUPLICATE', '重复或缺失的应用入口。');
            ensure(!manifest.stores.includes('progress') || typeof loadModel === 'function',
                'MANIFEST', '进度应用缺少内容校验器。');
            const shared = manifest.permissions.includes('sharedLibrary');
            ensure(!shared || (typeof loadLibrary === 'function' && !manifest.permissions.includes('rangePresets')),
                'MANIFEST', '共用库需要独立的资料校验器。');
            ensure((!manifest.sharedDesktop || (shared && manifest.stores.includes('progress'))) &&
                (manifest.libraryMiB === undefined || (shared && [8,32].includes(manifest.libraryMiB))),
                'MANIFEST', '共用库桌面入口或容量设置无效。');
            packages.set(manifest.id, { manifest: structuredClone(manifest), load, loadModel, loadLibrary });
        } catch (error) { errors.push((manifest?.name || '未知应用') + ' · ' + error.message); }
    }
    const get = id => {
        const item = packages.get(id);
        ensure(item, 'UNAVAILABLE', '当前目录没有此应用。');
        return item;
    };
    const compatible = (state, id) => {
        if (!packages.has(id)) return false;
        const m = get(id).manifest, progress = state.progress?.owners?.[id];
        if (m.stores.includes('progress')) return !own(state.data, id) && (!progress || progress.schema === m.dataVersion);
        return !progress && (!own(state.data, id) || state.data[id].schema === m.dataVersion);
    };
    return {
        get, errors, compatible,
        list: () => [...packages.values()].map(entry => structuredClone(entry.manifest)),
        providers(state, source, name) {
            ensure(get(source).manifest.uses.includes(name), 'DENIED', '该应用未声明这个能力。');
            return [...packages.keys()].filter(id => id !== source && state.apps[id]?.enabled &&
                compatible(state, id) && get(id).manifest.provides.includes(name));
        },
    };
}
