// The directory is the one registration point. Entry modules load on demand.
const version = '0.8.8';
function entry(id, name, description, category, color, permissions, load, loadModel, label, extra, loadLibrary) {
    return {
        manifest: {
            manifest: 1, api: 1, id: 'amin.' + id, name, kind: 'app', version, dataVersion: 1,
            description, category, icon: id, color, surfaces: label ? ['window', 'floor'] : ['window'],
            ...(label ? { floor: { label } } : {}), stores: [loadModel ? 'progress' : 'chat'],
            permissions, provides: [], uses: [], background: [], ...extra,
        },
        load, loadModel, loadLibrary,
    };
}
const assistance = ['recent', 'generate', 'references', 'preferences'];
export const catalog = [
    {
        manifest: {
            manifest: 1, api: 1, id: 'amin.writing', name: '写作', kind: 'app', version, dataVersion: 1, category: '写作',
            description: '结合聊天拟写回复、扩写草稿，选好后填回输入框。',
            icon: 'pen', color: 'jade', surfaces: ['window', 'floor'], floor: { label: '拟写回复' },
            stores: ['chat'], shareBackup: true, backupLibrary: true, permissions: ['input', 'protectInput', 'sources', 'sharedLibrary', ...assistance],
            provides: [], uses: ['speech.speak@1'], background: ['self.saved@1'],
            automation: {
                name: 'speech.speak@1', field: 'text', label: '保存草稿后朗读',
                description: '每次手动保存写作草稿后，只把本次保存的正文交给本机朗读。文风、聊天摘录和其他资料不会传递。',
            },
        },
        load: () => import('./apps/writing/index.js'),
        loadLibrary: () => import('./apps/writing/library.js'),
    },
    {
        manifest: {
            manifest: 1, api: 1, id: 'amin.reading', name: '朗读', kind: 'app', version, dataVersion: 1, category: '写作',
            description: '听一条消息或自己输入的文字，可分别调整旁白与对话。',
            icon: 'wave', color: 'apricot', surfaces: ['window', 'floor'], floor: { label: '朗读本楼', action: 'play', single: true },
            stores: ['chat'], shareBackup: true, permissions: ['voice', 'preferences'], provides: ['speech.speak@1'], uses: [], background: [],
        },
        load: () => import('./apps/reading/index.js'),
    },
    {
        manifest: {
            manifest: 1, api: 1, id: 'amin.status', name: '状态面板', kind: 'app', version, dataVersion: 1, category: '资料',
            description: '自定义项目和字段，记下此刻的地点、进度或余额。切换候选时查看各自的记录。',
            icon: 'status', color: 'sky', surfaces: ['window', 'floor'], floor: { label: '看状态' }, showPrevious: true,
            stores: ['progress'], permissions: [...assistance, 'sources', 'sharedLibrary'], provides: [], uses: [], background: [],
        },
        load: () => import('./apps/status/index.js'),
        loadModel: () => import('./apps/status/model.js'),
        loadLibrary: () => import('./apps/status/templates.js'),
    },
    {
        manifest: {
            manifest: 1, api: 1, id: 'amin.copies', name: '资料副本', kind: 'app', version, dataVersion: 1, category: '资料',
            description: '摘录角色与世界设定，分别开启人物面板和世界面板，按权限改写副本。',
            icon: 'copies', color: 'lilac', surfaces: ['window', 'floor'], floor: { label: '看资料' },
            stores: ['progress'], permissions: ['sources', 'input', ...assistance], provides: [], uses: [], background: [],
        },
        load: () => import('./apps/copies/index.js'),
        loadModel: () => import('./apps/copies/model.js'),
    },
    entry('map', '地图', '查找地点、规划路线、估算行程。可以连同场景和时间一起出发。', '世界', 'aqua',
        [...assistance, 'batch', 'sources'], () => import('./apps/map/index.js'), () => import('./apps/map/model.js'), '看地图',
        { locationSource: true, shortcutTargets: ['travel'] }),
    entry('effects', '能力面板', '整理能力，选择使用者和对象，管理生效、暂停与到期。', '资料', 'lilac',
        ['sources', 'bookLibrary', 'generate', 'preferences', 'sharedLibrary', 'batch', 'references'], () => import('./apps/effects/index.js'), () => import('./apps/effects/model.js'), '看能力',
        { namePicker: true, checkConsumer: true, sharedDesktop: true, libraryMiB: 32 }, () => import('./apps/effects/library.js')),
    entry('characters', '人物卡', '整理人物经历、外观和近况，按需引用已保存的设定。', '资料', 'rose',
        [...assistance, 'batch', 'people'], () => import('./apps/characters/index.js'), () => import('./apps/characters/model.js'), '看人物',
        { nameSource: true, shortcutSource: 'person', journalSource: 'person' }),
    entry('relationships', '人物关系', '记录谁认识谁、彼此怎么看，追踪关系的变化。', '资料', 'sky',
        [...assistance], () => import('./apps/relationships/index.js'), () => import('./apps/relationships/model.js'), '看关系',
        { namePicker: true, shortcutTargets: ['relationship'] }),
    entry('scene', '场景与时间', '管理当前场景、在场人物与故事中的时钟。', '世界', 'sand',
        [...assistance, 'timeline'], () => import('./apps/scene/index.js'), () => import('./apps/scene/model.js'), '看场景',
        { clock: true, namePicker: true, locationPicker: true, journalSource: 'place', shortcutSource: 'scene', shortcutTargets: ['plan'] }),
    entry('journal', '剧情档案', '整理关键事件、摘要、任务和线索，回到对应进度核对。', '资料', 'jade',
        [...assistance, 'timeline'], () => import('./apps/journal/index.js'), () => import('./apps/journal/model.js'), '看档案',
        { namePicker: true, journalLinks: true, shortcutTargets: ['memory'] }),
    entry('inventory', '背包与账本', '记录物品归属、数量和收支，核对余额与每笔变动。', '资料', 'apricot',
        ['input', 'references'], () => import('./apps/inventory/index.js'), () => import('./apps/inventory/model.js'), '看背包',
        { namePicker: true, journalSource: 'item', shortcutTargets: ['item', 'account'] }),
    entry('information', '信息面板', '查询和推演信息，记录来源及可信程度。', '世界', 'sky',
        [...assistance, 'research', 'sources'], () => import('./apps/information/index.js'), () => import('./apps/information/model.js'), '看信息',
        { directoryLinks: true, namePicker: true }),
    entry('organizations', '势力概览', '整理组织、成员、资源和各方往来。', '世界', 'slate',
        [...assistance, 'sources'], () => import('./apps/organizations/index.js'), () => import('./apps/organizations/model.js'), '看势力'),
    entry('worldbooks', '世界书管理', '浏览酒馆世界书，整理本聊天需要的条目组合。', '世界', 'jade',
        ['worldbooks'], () => import('./apps/worldbooks/index.js'), undefined, '世界书管理',
        { floor: { label: '世界书管理', single: true } }),
    entry('ai', 'AI 设置', '为不同任务选连接和预设，查看请求结果和失败原因。', '工具', 'slate',
        ['modelSettings'], () => import('./apps/ai/index.js')),
    entry('linkage', '剧情联动', '正文完成后核对变化建议，按来源逐项采纳，一次保存或撤销。', '工具', 'aqua',
        ['analysis', 'batch', 'generate', 'timeline', 'preferences', 'references', 'sources', 'rangePresets'], () => import('./apps/linkage/index.js')),
    entry('dice', '骰子与检定', '可选的掷骰、检定与规则结算。结果可附到输入框。', '规则', 'rose',
        ['input', 'recent', 'preferences', 'sharedLibrary', 'batch', 'timeline', 'references'], () => import('./apps/dice/index.js'),
        () => import('./apps/dice/model.js'), '掷骰', { preservesInputs: true, shortcutTargets: ['check'] }, () => import('./apps/dice/model.js')),
    entry('extensions', '扩展工坊', '在当前聊天试装本地声明式小应用，管理保留的数据。', '工具', 'sand',
        [], () => import('./apps/extensions/index.js')),
];

// Keep the original Windows 10 start screen's pairings. Independent apps
// can still be installed in any combination. Ranks leave room for the
// system history and settings tiles, without a dependency on the shell.
const startTiles = {
    characters: [10, '#356099', 'wide'], inventory: [20, '#77572A'],
    scene: [30, '#326B4D', 'wide'], journal: [40, '#825A48'],
    map: [50, '#167271', 'wide'], status: [60, '#85459C'],
    effects: [70, '#A32959', 'wide'], relationships: [80, '#96506D'],
    information: [90, '#286CA3', 'wide'],
    writing: [110, '#A04722'], reading: [120, '#824433'],
    linkage: [140, '#2E6378', 'slimWide'], copies: [150, '#8A4B6B'],
    organizations: [160, '#776825'], worldbooks: [170, '#4E6632'],
    ai: [180, '#445188'], dice: [190, '#6E4FA2'], extensions: [200, '#465A64'],
};
// Adjacent tools are hints for the desktop, never install dependencies.
// The app directory controls availability and each launch is explicit.
const related = {
    writing: ['reading', 'ai'], reading: ['writing'],
    copies: ['worldbooks', 'information', 'organizations', 'characters'],
    worldbooks: ['copies', 'effects', 'information', 'organizations'],
    information: ['copies', 'worldbooks', 'organizations', 'relationships'],
    organizations: ['information', 'relationships', 'worldbooks', 'copies'],
    characters: ['relationships', 'effects', 'copies', 'dice'],
    relationships: ['characters', 'information', 'organizations'],
    status: ['characters', 'copies', 'linkage'],
    journal: ['characters', 'scene', 'inventory', 'linkage'],
    inventory: ['characters', 'journal', 'effects'],
    map: ['scene', 'organizations'], scene: ['map', 'journal', 'characters'],
    effects: ['dice', 'characters', 'worldbooks'], dice: ['effects', 'characters'],
    linkage: ['ai', 'status', 'journal'], ai: ['linkage', 'writing'],
};
const promptSources = new Set(['characters', 'copies', 'effects', 'information', 'journal',
    'map', 'organizations', 'relationships', 'scene', 'status']);
for (const { manifest } of catalog) {
    const [rank, fill, size = 'medium'] = startTiles[manifest.id.slice(5)] ?? [500, '#365F83'];
    manifest.start = { rank, fill, size };
    const nearby = related[manifest.id.slice(5)];
    if (nearby) manifest.related = nearby.map(id => 'amin.' + id);
    if (manifest.id === 'amin.copies') {
        manifest.panels = [{ role: 'character', name: '人物面板' }, { role: 'world', name: '世界面板' }];
    }
    if (promptSources.has(manifest.id.slice(5))) manifest.promptSource = true;
}

// Starting points for the editor only. Saving takes a fixed snapshot of
// the selected packages, never a live subscription to future additions.
export const presetExamples = [
    { name: '写作与朗读', apps: ['amin.writing', 'amin.reading'] },
    { name: '人物与世界', apps: ['amin.copies', 'amin.characters', 'amin.relationships', 'amin.organizations', 'amin.worldbooks'] },
    { name: '剧情管理', apps: ['amin.status', 'amin.copies', 'amin.characters', 'amin.relationships', 'amin.scene',
        'amin.map', 'amin.journal', 'amin.inventory', 'amin.effects', 'amin.linkage'] },
];

const only = (value, key) => value !== null && typeof value === 'object' &&
    Object.keys(value).length === 1 && Object.hasOwn(value, key);

export const contracts = {
    'speech.speak@1': {
        label: '朗读', preview: input => input.text,
        explanation: '仅将下方文字交给本机声音朗读一次。不会覆盖朗读应用里的文本。',
        input: value => only(value, 'text') && typeof value.text === 'string' && !!value.text.trim() && value.text.length <= 100000,
        acceptsField: (input, field) => input?.text === field,
        output: value => only(value, 'accepted') && value.accepted === true,
    },
};
