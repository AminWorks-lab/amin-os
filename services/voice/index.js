import { route, engine } from './engine.js';
import { createArchive } from './archive.js';
import { safeSource } from './config.js';

export function createVoiceService({
    getSettings, confirm, assertActive, signal: lifetime, scopeKey, library, session = {}, voiceEpoch, verifyVoice,
    request = globalThis.fetch, createAudio = () => new Audio(), urls = URL,
}) {
    let current, disposed = false;
    const shutdown = new AbortController();
    const active = AbortSignal.any([shutdown.signal, lifetime].filter(Boolean));
    function ensure() {
        active.throwIfAborted();
        assertActive();
    }
    const archive = createArchive({
        session, scopeKey, voiceEpoch, verifyVoice, library, getSettings, check: ensure, stop, lifetime: active,
    });

    function available() {
        if (disposed || lifetime?.aborted) return null;
        try {
            assertActive();
            return route(archive.read());
        } catch { return null; }
    }

    function stop() { current?.controller.abort(); }
    function dispose() { disposed = true; shutdown.abort(); stop(); }

    async function run(input, { signal: caller, onStatus = () => {}, assertActive: checkFloor,
        generateOnly = false, source, retryId } = {}, replayId, regenerateId) {
        stop();
        if (disposed || lifetime?.aborted || caller?.aborted) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, lifetime, caller].filter(Boolean));
        const job = current = { controller };
        let audio, url, timer, snapshot, retryInfo, invalid = false;
        let message = '已停止朗读';

        function clear() {
            job.toggle = null;
            if (audio) {
                audio.onended = audio.onerror = null;
                audio.pause();
                audio.removeAttribute('src');
                audio.load();
                audio = null;
            }
            if (url) urls.revokeObjectURL(url);
            url = null;
        }
        function check() {
            signal.throwIfAborted();
            try {
                assertActive();
                checkFloor?.();
                if (snapshot !== undefined && JSON.stringify(archive.read()) !== snapshot) throw Error();
            } catch {
                invalid = true;
                controller.abort();
            }
            signal.throwIfAborted();
        }

        // A dialog or custom transport may ignore its signal. Settle promptly
        // even then, and never use its late result to initiate another action.
        async function wait(action) {
            check();
            let abort;
            const stopped = new Promise((_, reject) => {
                abort = () => reject(signal.reason);
                signal.addEventListener('abort', abort, { once: true });
            });
            try {
                const value = await Promise.race([stopped, Promise.resolve().then(() => {
                    check();
                    return action();
                })]);
                check();
                return value;
            } finally {
                signal.removeEventListener('abort', abort);
            }
        }

        async function delay(ms) {
            let id;
            try { await wait(() => new Promise(resolve => { id = setTimeout(resolve, ms); })); }
            finally { clearTimeout(id); }
        }

        function status(phase, message) {
            check();
            onStatus({ phase, message });
            check();
        }

        function listen(blob, part, rate, label) {
            if (!blob.type.startsWith('audio/') || blob.size < 44) throw Error('音频无效');
            const player = audio = createAudio();
            url = urls.createObjectURL(blob);
            player.src = url;
            player.volume = part.volume;
            player.preservesPitch = true;
            player.playbackRate = rate;
            return new Promise((resolve, reject) => {
                let paused = false, attempt = 0;
                player.onended = resolve;
                player.onerror = () => reject(Error('播放失败'));
                function resume() {
                    const epoch = ++attempt;
                    paused = false;
                    status('playing', '正在播放 ' + label);
                    if (epoch !== attempt) return;
                    Promise.resolve(player.play()).then(() => {
                        if (player === audio) check();
                    }, error => {
                        if (player !== audio || epoch !== attempt || signal.aborted) return;
                        if (error.name !== 'NotAllowedError') return reject(error);
                        paused = true;
                        status('paused', '音频已就绪，请点击继续播放');
                    }).catch(reject);
                }
                job.toggle = () => {
                    try {
                        check();
                        if (paused) return resume();
                        attempt++;
                        paused = true;
                        player.pause();
                        status('paused', '已暂停');
                    } catch (error) { reject(error); }
                };
                resume();
            });
        }

        signal.addEventListener('abort', clear, { once: true });
        try {
            check();
            timer = setInterval(() => { try { check(); } catch { /* check aborts the operation */ } }, 300);
            if (replayId !== undefined) {
                status('loading', '正在读取音频');
                const item = await wait(() => archive.lookup(replayId, signal));
                await wait(() => listen(item.blob, item, item.rate, '历史音频'));
                message = '重听完成';
                return;
            }
            if (regenerateId !== undefined) {
                const item = await wait(() => archive.lookup(regenerateId, signal));
                const { text, type, speed, volume, pauseMs } = item;
                input = [{ text, type, speed, volume, pauseMs }];
                source = item.source;
                retryId = null;
                generateOnly = true;
            } else if (retryId) {
                const retry = archive.retry(retryId);
                input = retry.parts;
                source = retry.source;
                generateOnly = true;
            }
            source = safeSource(source);
            snapshot = JSON.stringify(archive.read());
            const config = { voicePrompt: '', ...JSON.parse(snapshot) };
            const parts = structuredClone(input);
            if (!Array.isArray(parts) || !parts.length || parts.some(p =>
                !['dialogue', 'narration'].includes(p.type) || typeof p.text !== 'string' || !p.text.trim() ||
                ![p.speed, p.volume, p.pauseMs].every(Number.isFinite) || p.speed < .5 || p.speed > 2 ||
                p.volume < 0 || p.volume > 1 || p.pauseMs < 0 || p.pauseMs > 60000)) throw Error();
            await wait(() => archive.begin(signal));
            const service = engine(config, parts, {
                wait, delay, signal, confirm, generateOnly,
                request: async (...args) => {
                    if (verifyVoice) await archive.verify(signal);
                    check();
                    return request(...args);
                },
            });
            status('loading', '等待确认语音请求');
            const approved = await service.start();
            check();
            if (!approved) {
                message = '已取消朗读';
                return;
            }
            const failed = [];
            let temporary = 0;
            for (const [i, part] of parts.entries()) {
                const label = (i + 1) + '/' + parts.length + ' 段';
                status('loading', '正在合成 ' + label);
                let blob;
                try {
                    blob = await service.synthesize(i);
                    check();
                    if (!blob.type.startsWith('audio/') || blob.size < 44) throw Error();
                } catch (error) {
                    check();
                    if (error?.code === 'VOICE_EXPIRED' || error?.code === 'STORAGE') throw error;
                    if (!generateOnly) {
                        retryInfo = archive.result(parts.slice(i), parts.length, temporary, source, retryId);
                        throw Error();
                    }
                    failed.push(part);
                    continue;
                }
                if (await wait(() => archive.save(blob, part, service.rate(i), config, source, signal))) temporary++;
                if (verifyVoice) await wait(() => archive.verify(signal));
                if (generateOnly) continue;
                await wait(() => listen(blob, part, service.rate(i), label));
                clear();
                if (i + 1 < parts.length && part.pauseMs) {
                    status('loading', '段后停顿');
                    await delay(part.pauseMs);
                }
            }
            check();
            message = generateOnly ? '已生成 ' + (parts.length - failed.length) + '/' + parts.length + ' 段' : '朗读完成';
            if (failed.length) message += '，失败 ' + failed.length + ' 段';
            if (temporary && scopeKey) message += '，其中 ' + temporary + ' 段仅临时保留';
            return archive.result(failed, parts.length, temporary, source, retryId);
        } catch (error) {
            if (signal.aborted && !invalid) return;
            message = error?.code === 'VOICE_EXPIRED' ? '朗读应用状态已变化，请重新载入。'
                : invalid ? '当前内容或语音设置已变化，请重新确认' : '朗读失败，请检查语音配置、连接与播放权限';
            throw Object.assign(Error(message), retryInfo);
        } finally {
            clearInterval(timer);
            controller.abort();
            if (current === job) {
                current = null;
                onStatus({ phase: 'idle', message });
            }
        }
    }

    return {
        ...archive.api, available, toggle: () => current?.toggle?.(), stop, dispose,
        play: (parts, options) => run(parts, options),
        replay: (id, options) => run([], options, id),
        regenerate: (id, options) => run([], options, undefined, id),
    };
}
