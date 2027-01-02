import { mountPresets } from './presets.js';

export const PROVIDERS = {
    azuma: 'Azuma · 本机',
    mimo: 'MiMo 经 DXL1 · 本机或远程',
    'mimo-direct': 'MiMo · 直连',
    volcengine: '火山引擎 · 直连',
};
const emotions = ['日常', '温柔', '开心', '小吐槽', '活泼', '俏皮', '撒娇', '害羞', '平静', '认真',
    '冷淡', '低语', '悲伤', '生气', '惊讶', '紧张', '安慰', '讲故事'];
const localURL = provider => 'http://127.0.0.1:' + (provider === 'mimo' ? 9884 : 9883);

// Credentials go from their password controls into the current service session.
// Never serialize this form into app settings, a draft, or the history list.
export function mountService({ panel, voice, add, button, signal, applied, preferences, paged }) {
    if (!voice?.settings || !voice.configure) return;
    const details = paged ? panel : add(panel, 'details', '', '', 'service');
    if (!paged) add(details, 'summary', '', '语音方案、服务与声线');
    const body = add(details, 'div', 'stack');
    const info = add(body, 'div', 'muted', '', 'service-status');
    info.setAttribute('role', 'status');
    const form = add(body, 'div', 'stack');
    let loaded = false, loading = false, pending = false;
    let dispose = () => {};
    signal.addEventListener('abort', () => dispose(), { once: true });
    if (!paged) details.ontoggle = () => { if (details.open && !loaded) load(); };
    return () => { if (!loaded) load(); };
    async function load(notice = '') {
        if (loading || signal.aborted) return;
        loading = true;
        info.textContent = '正在读取服务设置…';
        try {
            const config = await voice.settings();
            if (signal.aborted) return;
            dispose();
            form.replaceChildren();
            fields(config);
            loaded = true;
            const source = config.source === 'session' ? '本次会话' : config.source === 'legacy' ? '已有配置' : '尚未配置';
            info.textContent = notice + source + ' · ' + (config.configured ? '参数可用，尚未测试连接。' : '请补充参数。');
        } catch { if (!signal.aborted) info.textContent = '无法读取服务设置，请重新打开服务方案。'; }
        finally { loading = false; }
    }
    function fields(config) {
        const secrets = [];
        const clear = () => { for (const control of secrets) control.value = ''; };
        const row = (label, parent = form) => add(parent, 'label', 'field', label);
        function input(parent, id, value = '', type = 'text') {
            const el = add(parent, type === 'textarea' ? 'textarea' : 'input', '', '', id);
            if (type !== 'textarea') el.type = type;
            el.value = value;
            el.autocomplete = 'off';
            if (type === 'password') secrets.push(el);
            return el;
        }
        function select(parent, id, options, value) {
            const el = add(parent, 'select', '', '', id);
            for (const [key, text] of Object.entries(options)) add(el, 'option', '', text).value = key;
            el.value = value;
            return el;
        }
        let checking;
        const savingPreset = mountPresets({ form, preferences, add, button, signal, collect, fill,
            busy: () => pending || loading || !!checking, providers: PROVIDERS });
        const provider = select(row('服务'), 'provider', PROVIDERS, config.provider || 'azuma');
        const hint = add(form, 'span', 'muted');
        const local = add(form, 'div', 'stack');
        const remoteField = add(local, 'label', 'check', '远程 DXL1（只用 HTTPS）');
        const remote = input(remoteField, 'remote', '', 'checkbox');
        remote.checked = config.provider === 'mimo' && config.remote === true;
        const url = input(row('服务地址', local), 'url', config.url || localURL(provider.value), 'url');
        const remoteFieldKey = row('远程访问密钥', local);
        const key = input(remoteFieldKey, 'remote-key', '', 'password');
        const seedField = row('随机种子', local);
        const seed = input(seedField, 'seed', config.seed ?? 42, 'number');
        seed.min = 0;
        seed.max = 4294967295;
        const ratioField = row('DXL1 索引比例', local);
        const ratio = select(ratioField, 'ratio', { '0.5': '0.5', '0.75': '0.75' }, String(config.ratio ?? .5));
        const direct = row('MiMo API Key');
        const mimoKey = input(direct, 'mimo-key', '', 'password');
        const volc = add(form, 'div', 'stack');
        const appId = input(row('火山 App ID', volc), 'volc-app', '', 'password');
        const token = input(row('火山 Access Token', volc), 'volc-token', '', 'password');
        const speaker = input(row('火山音色 ID', volc), 'speaker', config.cloud?.speaker || 'zh_female_vv_uranus_bigtts');
        const resource = input(row('火山资源 ID', volc), 'resource', config.cloud?.resource || 'seed-tts-2.0');
        const character = add(form, 'div', 'stack');
        const prompt = input(row('声线说明（留空用默认声线）', character), 'voice-prompt', config.voicePrompt ?? '', 'textarea');
        prompt.maxLength = 2000;
        const profiles = {}, restore = {};
        for (const [id, label] of [['dialogue', '对话'], ['narration', '旁白']]) {
            const current = config.profiles?.[id] || {};
            const emotion = current.emotion || '日常';
            const custom = !emotions.includes(emotion);
            const options = Object.fromEntries(emotions.map(name => [name, name]));
            options.custom = '自定义说明';
            const pick = select(row(label + '情绪', character), id + '-emotion', options, custom ? 'custom' : emotion);
            const instruction = row(label + '演绎说明', character);
            const customText = input(instruction, id + '-instruction', custom ? emotion : '');
            customText.maxLength = 256;
            pick.onchange = () => { instruction.hidden = pick.value !== 'custom'; };
            pick.onchange();
            const volcEmotion = input(row(label + '情绪代码（可选）', volc), id + '-volc-emotion', current.volcEmotion || '');
            restore[id] = profile => {
                if (profile.volcEmotion !== undefined) volcEmotion.value = profile.volcEmotion;
                else {
                    pick.value = emotions.includes(profile.emotion) ? profile.emotion : 'custom';
                    customText.value = pick.value === 'custom' ? profile.emotion : '';
                    pick.onchange();
                }
            };
            profiles[id] = () => ({
                emotion: pick.value === 'custom' ? customText.value.trim() : pick.value,
                volcEmotion: volcEmotion.value.trim(),
            });
        }
        const startup = add(local, 'div', 'muted');
        const tools = add(local, 'div', 'row');
        const configPage = button(tools, '打开本机配置页', 'open-config', () => {
            const p = provider.value;
            if (!['azuma', 'mimo'].includes(p) || remote.checked || url.value !== localURL(p)) return;
            const origin = localURL(p);
            const doc = panel.ownerDocument;
            if (!doc.defaultView.confirm('在新标签页打开本机配置页 ' + origin + '？不会启动程序或传入凭据。')) return;
            if (signal.aborted) return;
            const link = doc.createElement('a');
            link.href = origin + '/';
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.click();
            info.textContent = '已请求打开 ' + origin + '。若页面未出现，请检查弹窗权限和服务状态。';
        });
        function reflect() {
            const p = provider.value;
            const dxl = p === 'mimo';
            local.hidden = p !== 'azuma' && !dxl;
            seedField.hidden = p !== 'azuma';
            remoteField.hidden = ratioField.hidden = !dxl;
            remoteFieldKey.hidden = !dxl || !remote.checked;
            configPage.hidden = local.hidden || remote.checked || url.value !== localURL(p);
            character.hidden = !dxl && p !== 'mimo-direct';
            direct.hidden = p !== 'mimo-direct';
            volc.hidden = p !== 'volcengine';
            startup.textContent = dxl && remote.checked
                ? '请在运行 DXL1 的电脑上启动服务，填写该电脑的 HTTPS 地址和远程访问密钥。'
                : '先在服务电脑上运行模型目录内的「启动试听.cmd」。本机配置页仅支持默认地址 ' +
                    localURL(p) + '。自定义地址请自行在浏览器核对。';
            hint.textContent = {
                azuma: '本机合成，使用模型自带声线，不支持指定情绪。请先在电脑上启动 Azuma 服务。',
                mimo: 'DXL1 会把文本交给 MiMo 云端，可能计费。请先在服务所在电脑启动工作室并配置密钥。',
                'mimo-direct': '直连 MiMo 云端，按声线和演绎说明合成，可能计费。',
                volcengine: '直连火山引擎，可能计费。情绪代码须与音色匹配，不支持自定义演绎说明。',
            }[p];
        }
        // These drafts exist only until this form is replaced. Never retain
        // userinfo, query strings, paths, or the password controls.
        const addresses = new Map();
        let slot = remote.checked ? 'remote' : provider.value;
        function switchAddress(next) {
            clear();
            const raw = url.value.trim();
            addresses.delete(slot);
            try {
                const parsed = new URL(raw);
                const allowed = slot === 'remote' ? parsed.protocol === 'https:' :
                    ['azuma', 'mimo'].includes(slot) && ['http:', 'https:'].includes(parsed.protocol) &&
                    ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
                if (allowed && !parsed.username && !parsed.password && parsed.href === parsed.origin + '/') {
                    addresses.set(slot, parsed.origin);
                }
            } catch { /* An incomplete address is not reusable. */ }
            slot = next;
            url.value = addresses.get(slot) ?? (['azuma', 'mimo'].includes(slot) ? localURL(slot) : '');
            reflect();
        }
        dispose = () => { clear(); addresses.clear(); url.value = ''; };
        provider.onchange = () => {
            remote.checked = false;
            switchAddress(provider.value);
        };
        remote.onchange = () => switchAddress(remote.checked ? 'remote' : provider.value);
        url.oninput = () => { clear(); reflect(); };
        function fill(row) {
            provider.value = row.provider;
            remote.checked = row.remote === true;
            switchAddress(remote.checked ? 'remote' : row.provider);
            if (row.url) url.value = row.url;
            if (row.seed != null) seed.value = String(row.seed);
            if (row.ratio) ratio.value = String(row.ratio);
            if (row.voicePrompt != null) prompt.value = row.voicePrompt;
            if (row.cloud) {
                speaker.value = row.cloud.speaker;
                resource.value = row.cloud.resource;
            }
            if (row.profiles) for (const id of Object.keys(restore)) restore[id](row.profiles[id]);
            reflect();
        }
        reflect();
        add(form, 'span', 'muted', '仅应用到当前会话。切换服务或模式会暂存各自的有效根地址。切换或改址会清空凭据，应用时须重填。');
        const actions = add(form, 'div', 'row');
        const save = button(actions, '检查并应用', 'configure', () => apply(false), 'primary');
        const reset = button(actions, '恢复已有配置', 'clear-config', () => apply(true));
        if (voice.check && config.configured) {
            const cloud = ['mimo-direct', 'volcengine'].includes(config.provider);
            const test = button(actions, (cloud ? '测试合成（可能计费）' : '检测连接') +
                ' · ' + PROVIDERS[config.provider], 'check-service', async () => {
                if (checking || pending || signal.aborted) return;
                checking = new AbortController();
                save.disabled = reset.disabled = test.disabled = true;
                cancel.hidden = false;
                info.textContent = '等待确认检测已应用的服务…';
                try {
                    const result = await voice.check({ signal: AbortSignal.any([signal, checking.signal]) });
                    if (!signal.aborted) info.textContent = result || '已取消检测。';
                } catch (error) {
                    if (!signal.aborted) info.textContent = error.message || '服务暂不可用。';
                } finally {
                    checking = undefined;
                    save.disabled = reset.disabled = test.disabled = false;
                    cancel.hidden = true;
                }
            });
            const cancel = button(actions, '停止检测', 'cancel-check', () => checking?.abort());
            cancel.hidden = true;
            add(form, 'span', 'muted', '检测使用已应用的配置。修改参数后请先检查并应用。' +
                (cloud ? '测试只发送示例句和声线设置，不读取朗读稿。' : '仅读取服务状态，不合成。'));
        }
        function collect(presetOnly = false) {
            const p = provider.value;
            const config = { provider: p, cloud: {} };
            if (p === 'azuma' || p === 'mimo') {
                config.url = url.value.trim();
                if (!config.url) throw Error('请填写语音服务地址。');
            }
            if (p === 'azuma') {
                config.seed = Number(seed.value);
                if (seed.value === '' || !Number.isSafeInteger(config.seed) || config.seed < 0 || config.seed > 4294967295)
                    throw Error('种子必须为 0 到 4294967295 的整数。');
            }
            if (p === 'mimo') {
                config.remote = remote.checked;
                if (!presetOnly && remote.checked) config.remoteKey = key.value.trim();
                config.ratio = Number(ratio.value);
            }
            if (p === 'mimo' || p === 'mimo-direct') config.voicePrompt = prompt.value.trim();
            if (p === 'mimo-direct' && !presetOnly) config.cloud.mimoKey = mimoKey.value.trim();
            if (p === 'volcengine') {
                config.cloud = { speaker: speaker.value.trim(), resource: resource.value.trim() };
                if (!presetOnly) Object.assign(config.cloud, { volcAppId: appId.value.trim(), volcToken: token.value.trim() });
            }
            if (p !== 'azuma') config.profiles = Object.fromEntries(Object.entries(profiles).map(([id, read]) => {
                const profile = read();
                if (p === 'volcengine') return [id, { volcEmotion: profile.volcEmotion }];
                if (!profile.emotion) throw Error('请填写自定义演绎说明或选择预设情绪。');
                return [id, { emotion: profile.emotion }];
            }));
            return config;
        }
        async function apply(remove) {
            if (pending || loading || signal.aborted) return;
            if (savingPreset?.()) { info.textContent = '请等待方案保存完成。'; return; }
            pending = save.disabled = reset.disabled = true;
            try {
                const input = remove ? null : collect();
                clear();
                await voice.configure(input);
                if (signal.aborted) return;
                applied(!remove);
                await load(remove ? '已恢复。' : '已应用。');
            } catch (error) {
                if (!signal.aborted) info.textContent = error?.message || '请检查服务配置。';
            } finally {
                clear();
                pending = save.disabled = reset.disabled = false;
            }
        }
    }
}
