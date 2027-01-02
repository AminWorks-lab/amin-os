import { settingsOf } from './draft.js';
import { sources } from './candidates.js';
import { directionControls } from './directions.js';
import { presetEditor } from './preset-editor.js';

export function createSettings(ui, {material, styles, settings, quick}, ctx, floor, initial, changed, signal, saveSettings) {
    const { add, field } = ui;
    const { host } = ctx;
    const source = add(material, 'div', 'row');
    const check = add(source, 'label', 'check');
    const recent = add(check, 'input', '', '', 'recent');
    recent.type = 'checkbox';
    const scope = add(check, 'span');
    const preview = add(material, 'details', '', '', 'preview');
    const summary = add(preview, 'summary', '', '预览参考消息');
    const excerpt = add(preview, 'div', 'stack');
    excerpt.style.maxHeight = '14rem';
    excerpt.style.overflow = 'auto';
    const options = add(settings, 'div', 'stack');
    const grid = add(options, 'div', 'pair');

    function select(label, id, groups, group = grid) {
        const el = add(add(group, 'label', 'field', label), 'select', '', '', id);
        for (const [value, title] of Object.entries(groups)) add(el, 'option', '', title).value = value;
        return el;
    }
    const mode = select('创作模式', 'mode', {reply: '聊天回复', author: '作者构想'});
    const count = select('候选数量', 'count', {1:'1 条', 2:'2 条', 3:'3 条', 4:'4 条', 5:'5 条', 6:'6 条'});
    const length = select('每条长度', 'length', {auto:'自然', short:'约 40 字', medium:'约 120 字', long:'约 300 字'});
    const perspective = select('人称', 'perspective', {auto:'自然', first:'第一人称', second:'第二人称', third:'第三人称'});
    const depth = select('参考上限', 'depth', Object.fromEntries(Array.from({length: 40}, (_, i) => [i + 1, i + 1 + ' 条'])), source);
    const fill = select('填入方式', 'fill-mode', {replace:'替换', append:'追加'});
    const form = select('回复形式', 'form', { mixed:'对白与动作', dialogue:'仅对白', action:'动作描写为主' });
    const language = select('语言', 'language', { follow:'跟随聊天', zh:'中文' });
    const subject = add(add(options, 'label', 'field', '主体'), 'input', '', '', 'subject');
    subject.type = 'text';
    subject.placeholder = '可指定卡中的具体人物，留空时默认代用户拟写';
    subject.maxLength = 100;
    const role = field(options, '模式定位', 'role', 2, '', '');
    const request = field(options, '补充要求', 'request', 2, '', '');
    const group = add(options, 'details', '', '', 'direction-panel');
    const title = add(group, 'summary');
    const area = add(group, 'div', 'stack');
    const directions = field(area, '批量编辑 · 每行一项，[ ] 表示停用', 'directions', 3, '', '每行一个方向');
    const draw = directionControls(ui, area, directions, changed);
    const presets = presetEditor(ui, styles, quick, ctx.preferences, signal, changed);
    const style = field(styles, '补充文风要求', 'style', 2, '', '如口语化，多用短句');
    style.maxLength = 2000;
    function actionsFor(parent, prefix = '') {
        const actions = add(parent, 'div', 'row');
        ui.button(actions, '记住本聊天设置', prefix + 'remember', async () => {
            await saveSettings();
            if (!signal.aborted) ui.back();
        }, 'primary');
        ui.button(actions, '载入本聊天设置', prefix + 'load-settings', ui.loadSettings, 'quiet');
        ui.button(actions, '返回写作', prefix + 'back', ui.back, 'quiet');
        add(parent, 'span', 'muted', '修改立即用于生成。记住设置只保存创作选项和风格选择，不保存草稿或触发朗读。');
    }
    if (ctx.pages) actionsFor(styles, 'style-');
    actionsFor(options);

    const controls = { mode, count, length, perspective, depth, fill, subject, form, language };
    let profiles, current;
    function remember() {
        profiles[current] = { role: role.value, request: request.value, directions: directions.value };
    }
    function selectMode() {
        current = mode.value;
        const author = current === 'author';
        for (const el of [form, subject, perspective]) el.parentElement.hidden = author;
        role.placeholder = author ? '作为编剧，规划情节走向' : '为指定主体拟写自然的反应';
        request.placeholder = author ? '如放慢节奏，留下悬念' : '如委婉拒绝，留有余地';
        title.textContent = author ? '剧情方向' : '回复方向';
        for (const [key, el] of Object.entries({ role, request, directions })) el.value = profiles[current][key];
        draw();
    }
    function load(record) {
        for (const [name, el] of Object.entries(controls)) el.value = record.settings[name];
        const s = record.settings;
        profiles = {
            reply: {role: s.replyRole, request: s.replyRequest, directions: s.directions},
            author: {role: s.authorRole, request: s.authorRequest, directions: s.authorDirections},
        };
        selectMode();
        presets.load(s);
        recent.checked = record.settings.recent;
        style.value = record.style;
        showScope();
    }
    function read() {
        remember();
        return {
            style: style.value,
            settings: settingsOf({
                mode: mode.value, count: Number(count.value), length: length.value,
                perspective: perspective.value, depth: Number(depth.value), fill: fill.value,
                subject: subject.value, recent: recent.checked,
                form: form.value, language: language.value, ...presets.read(),
                directionVersion: 1, directions: profiles.reply.directions, authorDirections: profiles.author.directions,
                replyRole: profiles.reply.role, replyRequest: profiles.reply.request,
                authorRole: profiles.author.role, authorRequest: profiles.author.request,
            }),
        };
    }
    function showScope() {
        scope.textContent = (floor ? '参考截至本楼的 ' : '参考最近 ') + depth.value + ' 条非系统消息';
        preview.hidden = !recent.checked;
        if (!recent.checked) preview.open = false;
        showPreview();
    }
    function showPreview() {
        excerpt.replaceChildren();
        summary.textContent = '预览参考消息';
        if (!preview.open || !recent.checked) return;
        try {
            const items = sources(host, floor, read().settings);
            summary.textContent = '参考消息 · ' + items.length + ' 条';
            for (const item of items) {
                const tag = item.isUser ? '用户消息' : '非用户消息';
                const row = add(excerpt, 'div', '', tag + (item.name ? ' · 来源 ' + item.name : '') + '\n' + item.text);
                row.style.whiteSpace = 'pre-wrap';
                row.style.overflowWrap = 'anywhere';
            }
        } catch (error) {
            add(excerpt, 'span', 'error', error.message);
        }
    }
    preview.ontoggle = showPreview;
    for (const el of [style, subject, role, request]) el.oninput = changed;
    for (const el of [count, length, perspective, fill, form, language]) el.onchange = changed;
    mode.onchange = () => { remember(); selectMode(); changed(); };
    recent.onchange = depth.onchange = () => { showScope(); changed(); };
    load(initial);
    return { read, load, presets, dispose() { preview.ontoggle = null; } };
}
