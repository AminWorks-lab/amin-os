// This host is excluded from the installable extension. It never sends a request.
const rooms = {
    a: { label: '甲 · 车站', opener: '我们还有多久出发？', replies: [
        '林岚收起车票。“还有十分钟，去三号站台吧。”', '广播忽然响起。“列车晚点了，要不要去楼下等？”'] },
    b: { label: '乙 · 书房', opener: '你上次看的那本书在哪里？', replies: [
        '她指了指书架。“靠窗的第二排，夹着一片银杏叶。”', '“我把书借给朋友了。”林岚从桌上拿起一本笔记。'] },
    g: { label: '群聊 · 海边', opener: '我们今天走哪条路？', replies: [
        '阿澈看了一眼潮汐表。“沿着灯塔往北走吧。”', '“去码头等船怎么样？”林岚摊开了地图。'] },
    t: { label: '车票 · 读档示例', opener: '我带了一百元。今天的末班车还赶得上吗？', replies: [
        '林岚和我一起上了车。我花了三十元买票，她把靠窗的位置让给了我。',
        '广播说末班车停运了。林岚向我道别，我把没花出去的钱放回口袋。'] },
    j: { label: '港口 · 联动示例', opener: '我们从钟楼出发。我带了 100 元，船票还买得到吗？', replies: [
        '我花了30元买了一张船票。林岚在钟楼旁等我。',
        '售票处已经关门，我没买票。林岚指了指大钟，提议明天再来。'] },
};
const element = id => document.getElementById(id);
const eventTypes = Object.fromEntries(['CHAT_CHANGED', 'MESSAGE_SENT', 'MESSAGE_SWIPED', 'APP_READY',
    'MESSAGE_EDITED', 'MESSAGE_UPDATED', 'MESSAGE_RECEIVED', 'MESSAGE_SWIPE_DELETED', 'MESSAGE_DELETED',
    'GENERATION_STARTED', 'GENERATION_STOPPED', 'GENERATION_ENDED', 'GENERATION_AFTER_COMMANDS',
    'GENERATE_AFTER_DATA', 'WORLD_INFO_ACTIVATED', 'WORLDINFO_ENTRIES_LOADED']
    .map(name => [name, name]));
const wrapped = new Map();
const eventSource = {
    on(name, fn) {
        if (!wrapped.has(name)) wrapped.set(name, new Set());
        wrapped.get(name).add(fn);
    },
    removeListener(name, fn) { wrapped.get(name)?.delete(fn); },
    emit(name, ...args) { return Promise.all([...(wrapped.get(name) ?? [])].map(fn => fn(...args))); },
};
let current;
const ctx = {
    aminPreview: true, user: { handle: 'isolated-preview' }, mainApi: 'openai',
    name1: '我', powerUserSettings: { persona_description: '来自南岸的旅人，习惯随身携带纸笔。' },
    maxContext: 16384, amountGen: 1000,
    chatCompletionSettings: { openai_max_context: 16384, openai_max_tokens: 1000 },
    characters: [
        { name: '林岚', avatar: 'example.png', data: { description: '一位刚认识的旅人。', personality: '细心。',
            extensions: { world: '旅行手册' } } },
        { name: '阿澈', avatar: 'guest.png', data: { description: '喜欢徒步的朋友。' } },
    ],
    groups: [{ id: 'guests', name: '远足计划', members: ['example.png', 'guest.png'] }],
    readPreviewWorld: async name => name === '旅行手册' ? { entries: {
        0: { uid: 0, comment: '末班车', content: '列车还没有出发。' },
        1: { uid: 1, comment: '灯塔', content: '码头北侧有一座白色的灯塔。' },
    } } : null,
    saveChat() { rooms[current].saved = structuredClone([{ chat_metadata: ctx.chatMetadata }, ...ctx.chat]); },
    readPreviewChat() { return structuredClone(rooms[current].saved); },
    extensionSettings: {}, eventTypes, eventSource,
    getCurrentChatId: () => rooms[current].label,
    async generateRaw({ prompt }) {
        const origin = current;
        if (prompt.startsWith('根据选中材料与用户要求整理状态')) {
            const { 用户, 参考资料, 要求, 名单, 跟踪对象, 内容预设 } = JSON.parse(prompt.split('\n').at(-1));
            if (跟踪对象 === '已选字段') return '{"edits":[]}';
            // The offline host only knows its synthetic cast. It does not
            // extract names from arbitrary card titles or call a remote model.
            const known = ['林岚', '阿澈'].filter(name =>
                参考资料.some(row => row.title.startsWith('角色资料 · ') && (row.title.endsWith(' · ' + name) || row.text.includes(name))));
            const named = 跟踪对象 === '指定人物';
            const people = named ? 名单 : [...new Set([...known, 用户].filter(Boolean))];
            const item = ({ 日常生活:'近况', 人际关系:'近期互动', 冒险探索:'行踪', 悬疑调查:'已知线索' })[内容预设] || '近况';
            const groups = people.map(title => ({ title, fields:[
                { name:item, type:'text', value:'待确认' },
            ] }));
            const fields = [];
            for (const { title, text } of 参考资料) {
                if (title.endsWith(' · 末班车')) fields.push({ name: '车次', type: 'text', value: text });
                if (title.endsWith(' · 灯塔')) fields.push({ name: '地标', type: 'text', value: text });
            }
            if (!groups.length && !fields.length) fields.push({ name:'备注', type:'text', value:(要求 || 参考资料[0]?.text || '').slice(0, 200) });
            if (!named && fields.length) groups.push({ title:'旅途', fields });
            return JSON.stringify({ groups });
        }
        if (prompt.startsWith('按指定对象从编号材料中整理可核实的新字段')) {
            const data = JSON.parse(prompt.split('\n').at(-1).slice(3));
            if (data.名称 && data.名称 !== '灯塔') return JSON.stringify({ name:data.名称, fields:[] });
            return JSON.stringify({ name: '灯塔', fields: [
                { group: '地理', label: '位置', value: '码头北侧', source: 1 },
                { group: '外观', label: '颜色', value: '白色', source: 1 },
            ] });
        }
        if (prompt.startsWith('从编号材料补齐缺少的对象')) {
            const kinds = JSON.parse(prompt.split('\n')[1].split('类别的键 ')[1].slice(0, -1));
            return JSON.stringify({ items: [
                { kind: 'organization', name: '白帆船行', date: '', situation: '准备出航', source: 1 },
                { kind: 'region', name: '南岸', date: '', situation: '潮水上涨', source: 1 },
            ].filter(row => Object.hasOwn(kinds, row.kind)) });
        }
        if (prompt.split('\n').some(line => line.startsWith('AminOS 剧情核对 v1'))) {
            const { reply, fields } = JSON.parse(prompt.split('\n').find(line => line.startsWith('{"floor":')));
            const events = [], ready = fields.find(f => f.usage === '仅可购入');
            const count = fields.find(f => f.usage === '允许建议' && f.title.endsWith('行程 · 人数'));
            if (ready && reply.startsWith('我花了30元买了一张船票。')) {
                events.push({ quote: '我花了30元买了一张船票。', reason: '支付船票费用并收下船票',
                    changes: [{ field: ready.field, purchase: { item: '船票', amount: '30.00', quantity: 1 } }] });
            }
            if (count && count.value !== '3' && reply === '行程 · 人数=3') {
                events.push({ quote: reply, reason: '核对新人数', changes: [{ field: count.field, after: '3' }] });
            }
            await new Promise(resolve => setTimeout(resolve, 220));
            return JSON.stringify({ events });
        }
        if (prompt.startsWith('按用户说明和所选资料为剧情应用首次建档')) {
            const list = JSON.parse(prompt.split('\n').find(row => row.startsWith('应用：')).slice(3));
            const { fields } = JSON.parse(prompt.split('\n').at(-1).slice(3));
            if (fields?.length) return JSON.stringify({ items: fields.map(({ owner, field, kind }) =>
                ({ owner, field, value: kind === 'number' ? '2' : '按依据核对后更新' })) });
            return JSON.stringify({ items: list.map(row => ({ owner: row.owner, data: row.example })) });
        }
        if (prompt.startsWith('把选定剧情中已发生的事件按先后写成简短编年史。')) {
            const rows = JSON.parse(prompt.split('\n').at(-1)).选定剧情;
            return JSON.stringify({ text:rows.map(row => row.text).filter(Boolean).join('\n') });
        }
        if (prompt.startsWith('请起草一段简短、明确的中文剧情提醒。')) return JSON.stringify({ text:'核对本楼已经发生的行动，再决定是否采用。' });
        if (prompt.startsWith('只根据以下面板和摘录推演变化') || prompt.startsWith('独立评估 · 优势、限制及风险')) {
            return JSON.stringify({ text:'离线示例。请根据已选材料核对人物与当前情况。' });
        }
        if (prompt.startsWith('只转换原文的文风')) {
            const text = JSON.parse(prompt.split('\n').at(-1)).原文;
            return JSON.stringify({ options:[text + '。', '「' + text + '」', text + '……'] });
        }
        if (!prompt.includes('{"options":[')) throw Error('本例没有模拟此类生成。');
        const material = JSON.parse(prompt.split('\n').at(-1));
        const draft = material.草稿;
        const alternate = ctx.chat[1]?.swipe_id === 1;
        const budget = material.本次参考?.find(item => item.项目.endsWith(' · 余额'))?.内容;
        const money = /^\d{1,6}$/u.test(budget ?? '') ? '我把剩下的' + budget + '元收好。' : '';
        await new Promise(resolve => setTimeout(resolve, 400));
        const samples = {
            j: ['我收好船票，朝钟楼旁的林岚招手。', '“到东港的路还有多远？”我问。', '我看了看时间，和她一起出发。'],
            a: ['我先确认一下车次，免得跑错站台。', '“一起走吧。”我接过她手里的行李。', '我抬头望向电子屏，寻找最近的检票口。'],
            b: ['我走向窗边，指尖拂过旧书脊。', '“那片叶子是你留下的吗？”', '我把灯调亮了一些，拉开书桌旁的椅子。'],
            g: ['“潮涨之前能回来吗？”', '我给两个人递了水，朝北面望过去。', '不如先去码头看一看，再决定今天的路线。'],
            t: alternate ? [money + '我看了一眼明天的班次。', '“路上小心，明天见。”', '我转身去问售票员还有没有别的路线。']
                : [money + '我坐到窗边，向她道谢。', '“下一站到了，我来叫你。”', '我靠着车窗，看站台慢慢退到身后。'],
        };
        return JSON.stringify({ options:samples[origin].map(s => draft ? draft + ' ' + s : s) });
    },
};
function response(name, swipes, stamp) {
    return { name, mes: swipes[0], swipes: [...swipes], swipe_id: 0, send_date: stamp, extra: {},
        swipe_info: swipes.map(() => ({ send_date: stamp, extra: {} })) };
}
function activate(reply, id) {
    reply.swipe_id = id;
    reply.mes = reply.swipes[id];
    reply.send_date = reply.swipe_info[id].send_date;
    reply.extra = structuredClone(reply.swipe_info[id].extra);
}
function render() {
    const room = rooms[current];
    element('who').textContent = (current === 'g' ? '远足计划' : '林岚') + ' · ' + room.label;
    const rows = ctx.chat.map(({ name, mes, swipes, swipe_id }, index) => {
        const row = document.createElement('article');
        row.className = 'mes';
        row.setAttribute('mesid', index);
        const body = document.createElement('div'), title = document.createElement('small');
        body.className = 'mes_block';
        title.textContent = name + ' · 第 ' + (index + 1) + ' 楼';
        if (swipes) {
            const button = document.createElement('button');
            button.className = 'choice';
            button.textContent = '切换候选 ' + (swipe_id + 1) + '/' + swipes.length;
            button.onclick = () => {
                const reply = ctx.chat[index];
                activate(reply, (reply.swipe_id + 1) % reply.swipes.length);
                render();
                eventSource.emit('MESSAGE_SWIPED', index);
            };
            body.append(button);
        }
        const text = document.createElement('div');
        text.className = 'mes_text';
        text.textContent = mes;
        body.append(title, text);
        row.append(body);
        return row;
    });
    element('chat').replaceChildren(...rows);
    element('rewind').disabled = ctx.chat.length <= 2;
    element('regenerate').disabled = element('twin').disabled = !ctx.chat.at(-1)?.swipes;
}
function select(id) {
    const room = rooms[id];
    if (current) rooms[current].draft = element('send_textarea').value;
    current = id;
    element('ticket-help').hidden = id !== 't';
    element('harbor-help').hidden = id !== 'j';
    element('prompt-result').hidden = true;
    element('prompt-result').querySelector('pre').textContent = '';
    ctx.characterId = 0;
    ctx.groupId = id === 'g' ? 'guests' : null;
    ctx.chatMetadata = room.metadata ??= { integrity: 'sample-' + id };
    ctx.chat = room.messages ??= [
        { name: '我', mes: room.opener, is_user: true },
        response(id === 'g' ? '阿澈' : '林岚', room.replies, 'opening'),
    ];
    for (const button of document.querySelectorAll('[data-room]')) {
        button.setAttribute('aria-pressed', String(button.dataset.room === current));
    }
    element('send_textarea').value = room.draft || '';
    element('sending').textContent = '填入后可编辑，发送由你决定';
    render();
    eventSource.emit('CHAT_CHANGED', ctx.getCurrentChatId());
}

// An opt-in example in a separate preview chat. Seed once through the same
// version model and atomic transaction as the editors. Never re-seed changes.
async function prepareTicket() {
    const room = rooms.t;
    const [{ describeChat }, { selection }, { createStorage }, { apply, emptyGraph, encode, locate },
        { uniqueId }, status, copies] = await Promise.all([
        import('./host/tavern.js'), import('./host/selection.js'), import('./core/storage.js'),
        import('./services/progress/model.js'), import('./core/guard.js'),
        import('./apps/status/model.js'), import('./apps/copies/model.js'),
    ]);
    const reply = response('林岚', room.replies, 'opening');
    const mock = { ...ctx, chat: [{ name: '我', mes: room.opener, is_user: true }, reply],
        groupId: null, characterId: 0, chatMetadata: { integrity: 'sample-t' }, getCurrentChatId: () => room.label };
    const { key } = describeChat(mock);
    const storage = createStorage({ name: 'amin-os-platform-preview-v1' });
    try {
        const before = await storage.load(key);
        if (before.revision) return;
        const next = { ...structuredClone(before), revision: 1, token: uniqueId() };
        const S = 'amin.status', C = 'amin.copies';
        for (const id of [S, C, 'amin.writing', 'amin.reading']) next.apps[id] = { instance: uniqueId(), enabled: true };
        const models = new Map([[S, { ...status, schema: 1 }], [C, { ...copies, schema: 1 }]]);
        let graph = emptyGraph(key);
        const path = () => selection({ context: () => mock, assertActive() {} }).tokens;
        function save(tokens, owner, job) {
            graph = apply(graph, tokens, owner, models, { ...job, head: locate(graph, tokens).head });
        }
        function checkpoint(tokens, balance, person, journey) {
            save(tokens, S, { type: 'edit', value: { groups: [{ id: 'trip', title: '行程', fields: [
                { id: 'money', name: '余额', type: 'number', value: balance },
            ] }] } });
            save(tokens, C, { type: 'edit', value: { items: [
                { id: 'friend', title: '林岚', kind: 'character', text: person, origin: null, baseline: null },
                { id: 'train', title: '末班车', kind: 'world', text: journey, origin: null, baseline: null },
            ] } });
        }
        const start = path().slice(0, 1);
        checkpoint(start, '100', '初识', '未发车');
        save(start, S, { type: 'pin', title: '出发前' });
        checkpoint(path(), '70', '同行', '已发车');
        activate(reply, 1);
        checkpoint(path(), '100', '道别', '停运');
        const payload = encode(graph, key, models);
        next.progress = payload.meta;
        await storage.commit(before, next, () => {}, undefined, { ...payload, previous: undefined });
    } finally { await storage.close(); }
}
async function prepareHarbor() {
    const room = rooms.j;
    const [{ describeChat }, { selection }, { createStorage }, { apply, emptyGraph, encode, locate }, { uniqueId },
        status, copies, { createSheet }, { defaults }, inventory, map, scene, { harbor }, effects, library] = await Promise.all([
        import('./host/tavern.js'), import('./host/selection.js'), import('./core/storage.js'),
        import('./services/progress/model.js'), import('./core/guard.js'),
        import('./apps/status/model.js'), import('./apps/copies/model.js'), import('./apps/copies/tree.js'),
        import('./apps/copies/rules.js'), import('./apps/inventory/model.js'), import('./apps/map/model.js'),
        import('./apps/scene/model.js'), import('./apps/map/sample.js'), import('./apps/effects/model.js'),
        import('./apps/effects/library.js'),
    ]);
    const mock = { ...ctx, chat: [{ name: '我', mes: room.opener, is_user: true }], groupId: null, characterId: 0,
        chatMetadata: { integrity: 'sample-j' }, getCurrentChatId: () => room.label };
    const { key } = describeChat(mock);
    const storage = createStorage({ name: 'amin-os-platform-preview-v1' });
    try {
        const before = await storage.load(key);
        if (before.revision) return;
        const next = { ...structuredClone(before), revision: 1, token: uniqueId(), preferences: {} };
        const models = new Map();
        const tokens = selection({ context: () => mock, assertActive() {} }).tokens;
        let graph = emptyGraph(key);
        function save(id, model, value) {
            models.set(id, { ...model, schema: 1 });
            graph = apply(graph, tokens, id, models, { type: 'edit', value, head: locate(graph, tokens).head });
        }
        save('amin.status', status, { groups: [{ id: 'trip', title: '行程', fields: [
            { id: 'travelers', name: '人数', type: 'number', value: '2' },
        ] }] });
        const atlas = harbor(uniqueId);
        save('amin.map', map, atlas);
        const here = map.currentLocation(atlas), world = scene.empty();
        const town = { ...scene.place('clocktower', here.name), nodeId: here.id, mapId: here.mapId, share: true,
            description: '钟楼旁就是售票处。', weather: '晴朗，海风微凉。', people: '我，林岚' };
        Object.assign(world, { clock: 510, shareClock: true, places: [town], current: town.id });
        save('amin.scene', scene, world);
        save('amin.inventory', inventory, inventory.transact(inventory.empty(),
            { type: 'account', id: 'cash', amount: '100.00', data: { owner: '我', name: '钱包', unit: '元' } }));
        const panel = (id, title, kind, text) => ({ id, title, kind, text, origin: null, baseline: null,
            sheet: createSheet(text, uniqueId) });
        const items = [
            panel('guide', '林岚', 'character', '林岚=[\n性格:[\n喜好：海风\n]\n外貌:[\n衣服：蓝色风衣\n]\n]'),
            panel('shore', '东港', 'world', '东港=[\n航线:[\n状态：通航\n]\n]'),
        ];
        save('amin.copies', copies, { items });
        next.preferences['amin.copies'] = { version: 1,
            value: { panels: items.map(item => ({ ...defaults(item), enabled: true })) } };
        const skill = { ...library.definition('bird', { title: '听懂鸟语', source: '旅人手册', text: '听懂海鸟的对话' }),
            mode: 'direct', rule: '使用者能听懂身边海鸟的叫声。', scope: '沿海驿路', condition: '离开海岸' };
        const skills = { ...library.defaults(), skills: [skill] };
        library.validatePreferences(skills);
        next.preferences['amin.effects'] = { version: 1, value: skills };
        save('amin.effects', effects, effects.launch(effects.empty(), skill,
            { ...effects.activation(skill), user: '我', target: '', notify: true }, 'seagulls'));
        graph = apply(graph, tokens, 'amin.status', models, { type: 'pin', head: locate(graph, tokens).head, title: '购票前' });
        for (const id of ['amin.linkage', ...models.keys(), 'amin.writing', 'amin.reading']) {
            next.apps[id] = { instance: uniqueId(), enabled: true };
        }
        const payload = encode(graph, key, models);
        next.progress = payload.meta;
        await storage.commit(before, next, () => {}, undefined, { ...payload, previous: undefined });
    } finally { await storage.close(); }
}
let roomRequest = 0;
for (const button of document.querySelectorAll('[data-room]')) button.onclick = async () => {
    const id = button.dataset.room, request = ++roomRequest;
    const error = element('example-error');
    error.hidden = true;
    try {
        if (id === 't') await prepareTicket();
        if (id === 'j') await prepareHarbor();
        if (request !== roomRequest) return;
        select(id);
        if (id === 't' || id === 'j') globalThis.AminOSPlatform?.open();
    } catch {
        if (request !== roomRequest) return;
        error.textContent = '当前浏览器暂时无法打开示例，请检查本机存储后重试。其他聊天仍可使用。';
        error.hidden = false;
    }
};
element('send').onclick = () => {
    const input = element('send_textarea');
    if (!input.value.trim()) return;
    ctx.chat.push({ name: '我', is_user: true, mes: input.value });
    input.value = '';
    element('sending').textContent = '仅在本次示例中发送';
    render();
    eventSource.emit('MESSAGE_SENT', ctx.chat.length - 1);
};
element('show').onclick = () => globalThis.AminOSPlatform?.open();
async function preparePrompt(type) {
    const id = current, rows = ctx.chat, seq = roomRequest, host = element('prompt-result');
    const opts = {};
    await eventSource.emit('GENERATION_STARTED', type, opts, false);
    if (id !== current || seq !== roomRequest) return false;
    await eventSource.emit('GENERATION_AFTER_COMMANDS', type, opts, false);
    const { entries } = await ctx.readPreviewWorld('旅行手册');
    const lore = { globalLore: [], chatLore: [], personaLore: [], characterLore:
        Object.values(entries).map(row => ({ world: '旅行手册', ...row })) };
    await eventSource.emit('WORLDINFO_ENTRIES_LOADED', lore);
    if (id !== current || seq !== roomRequest || rows !== ctx.chat) return false;
    const excluded = lore.characterLore.filter(row => row.disable).map(row => row.comment);
    const prompt = rows.slice(0, type === 'swipe' ? -1 : undefined).map(row =>
        ({ role: row.is_user ? 'user' : 'assistant', content: row.mes }));
    const data = { type, prompt };
    await eventSource.emit('GENERATE_AFTER_DATA', data, false);
    if (id !== current || seq !== roomRequest || rows !== ctx.chat) return false;
    const additions = data.prompt.filter(row => row.role === 'system').map(row => row.content);
    host.hidden = false;
    host.querySelector('pre').textContent = (additions.join('\n') || '本次没有附加资料。') +
        (excluded.length ? '\n世界书模拟扫描已排除 ' + excluded.join('、') + '。' : '');
    return { additions };
}
function withInline(reply, { additions }) {
    const instruction = additions.find(text => /<!--AMINOS:[a-f0-9]{32}\n/u.test(text));
    if (!instruction) return reply;
    const marker = instruction.match(/<!--AMINOS:[a-f0-9]{32}\n/u)[0];
    const {fields} = JSON.parse(instruction.split('\n').find(line => line.startsWith('{"fields":')));
    const count = fields.find(f => f.usage === '允许建议' && f.title.endsWith('行程 · 人数'));
    const events = count && count.value !== '3' && reply === '行程 · 人数=3'
        ? [{ quote: reply, reason: '核对新人数', changes: [{ field:count.field, after:'3' }] }] : [];
    return reply + '\n' + marker + JSON.stringify({ events }) + '\n-->';
}
element('advance').onclick = async () => {
    const prepared = await preparePrompt('normal');
    if (!prepared) return;
    const next = current === 'a' ? ['“车票三十元，我们一起上车吧。”', '“停运了，改天再见吧。”']
        : current === 'j' ? ['行程 · 人数=3', '林岚对我说：“只有我们两个人。”']
        : current === 'b' ? ['她取下那本书，递了过来。', '那本书被夹在两本词典中间。']
            : ['我们赶在涨潮前到了灯塔。', '我们坐上了去小岛的渡船。'];
    next[0] = withInline(next[0], prepared);
    ctx.chat.push(response('林岚', next, 'step-' + ctx.chat.length));
    await eventSource.emit('MESSAGE_RECEIVED', ctx.chat.length - 1);
    render();
    eventSource.emit('GENERATION_ENDED', ctx.chat.length);
};
async function appendCandidate(twin) {
    const reply = ctx.chat.at(-1);
    if (!reply?.swipes) return;
    const prepared = await preparePrompt('swipe');
    if (!prepared) return;
    const i = reply.swipes.length;
    reply.swipes.push(withInline(twin ? reply.mes : '另一种走向 · ' + (i + 1) + '。林岚想了想，决定再等一会儿。', prepared));
    reply.swipe_info.push(twin ? structuredClone(reply.swipe_info[reply.swipe_id])
        : { send_date: 'regenerated-' + i, extra: {} });
    activate(reply, i);
    await eventSource.emit('MESSAGE_SWIPED', ctx.chat.length - 1);
    await eventSource.emit('MESSAGE_RECEIVED', ctx.chat.length - 1, 'swipe');
    render();
    eventSource.emit('GENERATION_ENDED', ctx.chat.length);
}
element('regenerate').onclick = () => appendCandidate(false);
element('twin').onclick = () => appendCandidate(true);
element('rewind').onclick = () => {
    if (ctx.chat.length <= 2) return;
    ctx.chat.pop();
    render();
    eventSource.emit('MESSAGE_DELETED', ctx.chat.length);
};
globalThis.SillyTavern = { getContext: () => ctx };
select('a');
await import('./index.js');
if (globalThis.AminOSPlatform?.version) element('preview-version').textContent = globalThis.AminOSPlatform.version + ' · 本机试用';
