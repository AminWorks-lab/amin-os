import { endpoint, mimoEndpoint, remoteHeaders } from './endpoints.js';
import { cloudURLs, cloudRequest, validateCloud, isCloud, decode, parseVolc } from './cloud.js';
import { localEmotion } from './emotions.js';

export function route(config) {
    switch (config?.provider) {
        case 'azuma':
            return { name: 'Azuma Bert-VITS2', destination: '本机 ' + endpoint(config.url) };
        case 'mimo':
            if (!config.url || (config.remote != null && typeof config.remote !== 'boolean')) break;
            return {
                name: 'MiMo → DXL1',
                destination: (config.remote ? '远程 ' : '本机 ') + mimoEndpoint(config) + '（服务会将文本交给 MiMo 云端）',
            };
        case 'mimo-direct':
        case 'volcengine':
            validateCloud(config);
            return {
                name: config.provider === 'mimo-direct' ? 'MiMo 直连' : '火山引擎',
                destination: '远程 ' + cloudURLs[config.provider],
            };
    }
    throw Error('未配置语音服务');
}

function prepare(config, part, basePrompt) {
    const profile = config.profiles?.[part.type];
    const { text, speed } = part;
    if (isCloud(config)) {
        const req = cloudRequest({ text, speed, emotion: profile?.emotion ?? '日常', volcEmotion: profile?.volcEmotion }, config);
        return { ...req, prompt: req.body.messages?.[0].content ?? req.body.req_params.audio_params.emotion };
    }
    if (config.provider === 'azuma') {
        // Match the original engine's supported range. The player applies the rest.
        return { body: { text, speed: Math.max(.7, Math.min(1.3, speed)), seed: config.seed ?? 42 } };
    }
    const direction = localEmotion(config.voicePrompt.trim() || basePrompt, profile?.emotion ?? '日常');
    if (typeof direction.prompt !== 'string' || direction.prompt.length > 2000) throw Error('声线配置无效');
    return {
        body: { text, ...direction, pitch: 0, rvc: true, ratio: config.ratio ?? .5 },
        prompt: [direction.prompt, direction.emotion].join('\n'),
    };
}

export function capacity(config, health) {
    if (isCloud(config)) return 3;
    const count = health?.batch_concurrency;
    return config.provider === 'mimo' && Number.isInteger(count) && count > 0 ? Math.min(count, 3) : 1;
}

export function validateHealth(config, health) {
    if (config.provider === 'azuma') {
        if (!(health.app === 'azuma-bert-vits2' && health.ready === true &&
            health.version === '2.3' && health.weights === 'G_18200.pth')) throw Error('Azuma 服务未就绪');
    } else if (health.app !== 'mimo-rvc-studio' || health.rvc_model !== 'DXL1.pth' || !health.key_configured) {
        throw Error('DXL1 服务未就绪');
    }
}

export function engine(config, parts, { request, wait, delay, signal, confirm, generateOnly, retry }) {
    const info = route(config);
    const dxl = config.provider === 'mimo';
    const base = dxl ? mimoEndpoint(config) : isCloud(config) ? null : endpoint(config.url);
    const auth = dxl ? remoteHeaders(config) : {};
    let session, jobs, health;

    async function send(url, format, body, headers = auth) {
        const response = await wait(() => request(url, {
            ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
            headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
            credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
            signal: AbortSignal.any([signal, AbortSignal.timeout(body ? 180000 : 30000)]),
        }));
        if (!response.ok || response.redirected) throw Error('语音请求失败');
        return wait(() => response[format]());
    }

    function approve(connectOnly = false) {
        const action = generateOnly ? '发送并生成' : '发送并朗读';
        const prompts = [...new Set(jobs?.map(job => job.prompt).filter(Boolean))];
        const preview = [...prompts, ...parts.map(p => p.text)].join('\n\n');
        return wait(() => confirm({
            title: (connectOnly ? '连接语音服务 · ' : action + ' · ') + info.name,
            description: info.destination + (connectOnly
                ? '。先获取默认声线，稍后再次确认发送内容。'
                : '。共 ' + parts.length + ' 段，' +
                    (generateOnly && config.provider !== 'azuma' ? '按服务能力最多并行 3 段。' : '按顺序逐段处理。') +
                    (config.provider === 'volcengine' ? '音色 ' + config.cloud.speaker + '。' : '') +
                    '文字与音频将保存在本机当前聊天的音频库。' +
                    (config.provider === 'azuma' ? '' : '云端可能计费，停止不会撤销已提交的用量。') +
                    (retry ? '部分失败请求可能已经计费，请确认是否重试。' : '')),
            preview, accept: connectOnly ? '获取声线' : action, signal,
        }));
    }

    async function probe() {
        if (base) {
            const approved = await wait(() => confirm({
                title: '检测服务 · ' + info.name, description: info.destination +
                    '。仅读取服务状态，不提交正文或合成任务。' + (dxl && config.remote ? '将使用远程访问密钥。' : ''),
                preview: 'GET ' + base + '/health', accept: '检测连接', signal,
            }));
            if (approved !== true) return;
            health = await send(base + '/health', 'json');
            validateHealth(config, health);
            return info.name + ' 已就绪，仅生成时最多并行 ' + capacity(config, health) + ' 段。';
        }
        jobs = [prepare(config, parts[0])];
        const approved = await wait(() => confirm({
            title: '测试合成 · ' + info.name, description: info.destination +
                '。将发送一次测试合成，可能计费。仅检查返回音频，不播放、不保存。' +
                (config.provider === 'volcengine' ? '音色 ' + config.cloud.speaker + '。' : ''),
            preview: [jobs[0].prompt, parts[0].text].filter(Boolean).join('\n\n'),
            accept: '确认测试一次', signal,
        }));
        if (approved !== true) return;
        const blob = await synthesize(0);
        if (blob.size < 44 || !blob.type.startsWith('audio/')) throw Error('无效音频');
        return info.name + ' 已返回测试音频，未播放或保存。';
    }

    async function start() {
        const needPrompt = dxl && !config.voicePrompt.trim();
        if (!needPrompt) jobs = parts.map(part => prepare(config, part));
        if (await approve(needPrompt) !== true) return false;
        if (!base) return true;
        health = await send(base + '/health', 'json');
        validateHealth(config, health);
        if (!dxl) return true;
        session = await send(base + '/api/session', 'json');
        if (!session.token) throw Error('无效会话');
        if (needPrompt) {
            if (typeof session.base_prompt !== 'string') throw Error('缺少默认声线');
            jobs = parts.map(part => prepare(config, part, session.base_prompt));
            return await approve() === true;
        }
        return true;
    }

    async function synthesize(i) {
        const { url, body, headers } = jobs[i];
        if (config.provider === 'mimo-direct') {
            const result = await send(url, 'json', body, headers);
            return new Blob([decode(result.choices?.[0]?.message?.audio?.data)], { type: 'audio/wav' });
        }
        if (config.provider === 'volcengine') return parseVolc(await send(url, 'text', body, headers));
        if (!dxl) return send(base + '/api/generate', 'blob', body);
        const { id } = await send(base + '/api/generate', 'json', body, { ...auth, 'X-Local-Token': session.token });
        if (!id || !/^[\w-]+$/.test(id)) throw Error('无效任务');
        const deadline = Date.now() + 360000;
        while (Date.now() < deadline) {
            const job = await send(base + '/api/jobs/' + id, 'json');
            if (job.state === 'error' || job.state === 'cancelled') throw Error('生成失败');
            if (job.state === 'done') {
                const result = job.results.find(x => x.model === 'DXL1.pth' && x.ratio === body.ratio);
                if (!result?.url) throw Error('无效结果');
                const audio = new URL(result.url, base);
                if (audio.origin !== base || audio.protocol !== new URL(base).protocol || audio.username || audio.password)
                    throw Error('无效音频来源');
                return send(audio.href, 'blob');
            }
            await delay(600);
        }
        throw Error('合成超时');
    }

    function rate(i) {
        if (config.provider === 'volcengine') return 1;
        return parts[i].speed / (dxl || !base ? 1 : jobs[i].body.speed);
    }
    return { start, probe, synthesize, rate, capacity: () => generateOnly ? capacity(config, health) : 1 };
}
