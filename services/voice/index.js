import { route, engine } from './engine.js';
import { createArchive } from './archive.js';
import { safeSource } from './config.js';
import { gainChannel } from './gain.js';
import { uuid } from './cloud.js';

export function createVoiceService({
    getSettings, confirm, assertActive, signal: lifetime, scopeKey, library, session = {}, voiceEpoch, verifyVoice,
    request = globalThis.fetch, createAudio = () => new Audio(), urls = URL, libraryFor,
    AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext,
}) {
    let current, disposed = false;
    const shutdown = new AbortController();
    const active = AbortSignal.any([shutdown.signal, lifetime].filter(Boolean));
    function ensure() {
        active.throwIfAborted();
        assertActive();
    }
    const archive = createArchive({
        session, scopeKey, voiceEpoch, verifyVoice, library, getSettings, check: ensure, stop, lifetime: active, confirm, libraryFor,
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
        generateOnly = false, source, retryId } = {}, { replayId, regenerateId, probe, foreign } = {}) {
        stop();
        if (disposed || lifetime?.aborted || caller?.aborted) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, lifetime, caller, foreign && archive.other.signal()].filter(Boolean));
        const job = current = { controller };
        const output = gainChannel(AudioContext);
        let audio, url, timer, snapshot, retryInfo, invalid = false;
        let message = '已停止朗读';

        function clear() {
            job.toggle = null;
            output.detach();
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
            const supported = output.attach(player, part.volume);
            player.preservesPitch = true;
            player.playbackRate = rate;
            return new Promise((resolve, reject) => {
                let paused = false, attempt = 0;
                player.onended = resolve;
                player.onerror = () => reject(Error('播放失败'));
                function resume() {
                    const epoch = ++attempt;
                    paused = false;
                    status('playing', '正在播放 ' + label + (supported ? '' : ' · 增益不可用，按 100% 播放'));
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
                        if (paused) {
                            if (!output.blocked()) return resume();
                            const epoch = ++attempt;
                            Promise.resolve(output.resume()).then(() => {
                                if (player !== audio || signal.aborted || epoch !== attempt) return;
                                check();
                                if (output.blocked()) throw Error('增益通道未激活');
                                resume();
                            }).catch(reject);
                            return;
                        }
                        attempt++;
                        paused = true;
                        player.pause();
                        status('paused', '已暂停');
                    } catch (error) { reject(error); }
                };
                if (output.blocked()) {
                    paused = true;
                    status('paused', '请点击继续以启用本段音量增益');
                } else resume();
            });
        }

        signal.addEventListener('abort', clear, { once: true });
        try {
            check();
            timer = setInterval(() => { try { check(); } catch { /* check aborts the operation */ } }, 300);
            if (replayId !== undefined) {
                status('loading', '正在读取音频');
                const item = await wait(() => foreign ? archive.other.lookup(replayId, signal) : archive.lookup(replayId, signal));
                await wait(() => listen(item.blob, item, item.rate, '历史音频'));
                message = '重听完成';
                return;
            }
            if (regenerateId !== undefined) {
                const item = await wait(() => archive.lookup(regenerateId, signal));
                const { text, type, speed, volume, pauseMs, batch, position, total } = item;
                input = [{ text, type, speed, volume, pauseMs, batch, position, total }];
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
            let parts = structuredClone(input);
            if (!Array.isArray(parts) || !parts.length || parts.some(p =>
                !['dialogue', 'narration'].includes(p.type) || typeof p.text !== 'string' || !p.text.trim() ||
                ![p.speed, p.volume, p.pauseMs].every(Number.isFinite) || p.speed < .5 || p.speed > 2 ||
                p.volume < 0 || p.volume > 2 || p.pauseMs < 0 || p.pauseMs > 60000)) throw Error();
            // Preserve submitted order across parallel completion and retries.
            // Batch ids are created here, not trusted from caller-provided parts.
            if (!retryId && regenerateId === undefined && !probe) {
                const batch = uuid();
                parts = parts.map((p, i) => ({ ...p, batch, position: i + 1, total: parts.length }));
            }
            await wait(() => archive.begin(signal));
            const service = engine(config, parts, {
                wait, delay, signal, confirm, generateOnly, retry: Boolean(retryId),
                request: async (...args) => {
                    if (verifyVoice) await archive.verify(signal);
                    check();
                    return request(...args);
                },
            });
            if (probe) {
                const result = await service.probe();
                check();
                message = result || '已取消检测';
                return result;
            }
            status('loading', '等待确认语音请求');
            const approved = await service.start();
            check();
            if (!approved) {
                message = '已取消朗读';
                return;
            }
            // A retry ticket is single-use as soon as this batch can start
            // charging. A stopped retry must not resubmit already-sent work.
            if (retryId) archive.consume(retryId);
            const failedIndices = new Set();
            const limit = Math.min(parts.length, service.capacity());
            let temporary = 0, cursor = 0, completed = 0;
            async function worker() {
                while (cursor < parts.length) {
                    check();
                    const i = cursor++, part = parts[i];
                    const label = (i + 1) + '/' + parts.length + ' 段';
                    status('loading', '正在合成 ' + label + (limit > 1 ? ' · 并行上限 ' + limit + ' · 已处理 ' + completed : ''));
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
                        failedIndices.add(i);
                        completed++;
                        continue;
                    }
                    if (await wait(() => archive.save(blob, part, service.rate(i), config, source, signal))) temporary++;
                    if (verifyVoice) await wait(() => archive.verify(signal));
                    completed++;
                    if (generateOnly) continue;
                    await wait(() => listen(blob, part, service.rate(i), label));
                    clear();
                    if (i + 1 < parts.length && part.pauseMs) {
                        status('loading', '段后停顿');
                        await delay(part.pauseMs);
                    }
                }
            }
            await Promise.all(Array.from({ length: limit }, worker));
            check();
            const failed = parts.filter((_, index) => failedIndices.has(index));
            message = generateOnly ? '已生成 ' + (parts.length - failed.length) + '/' + parts.length + ' 段' : '朗读完成';
            if (failed.length) message += '，失败 ' + failed.length + ' 段';
            if (temporary && scopeKey) message += '，其中 ' + temporary + ' 段仅临时保留';
            return archive.result(failed, parts.length, temporary, source, retryId);
        } catch (error) {
            if (signal.aborted && !invalid) return;
            message = error?.code === 'VOICE_EXPIRED' ? '朗读应用状态已变化，请重新载入。'
                : invalid ? '当前内容或语音设置已变化，请重新确认'
                : probe ? '检测失败，请核对服务地址、模型、凭据、网络及浏览器跨域设置。' : '朗读失败，请检查语音配置、连接与播放权限';
            throw Object.assign(Error(message), retryInfo);
        } finally {
            clearInterval(timer);
            controller.abort();
            output.close();
            if (current === job) {
                current = null;
                onStatus({ phase: 'idle', message });
            }
        }
    }

    return {
        ...archive.api, available, toggle: () => current?.toggle?.(), stop, dispose,
        supportsGain: () => typeof AudioContext === 'function',
        check({ signal } = {}) {
            if (current) throw Error('请先等待当前任务结束或停止朗读。');
            return run([{ text: '你好，语音测试。', type: 'narration', speed: 1, volume: 1, pauseMs: 0 }],
                { signal }, { probe: true });
        },
        play: (parts, options) => run(parts, options),
        replay: (replayId, options) => run([], options, { replayId }),
        replayOther: (replayId, options) => run([], options, { replayId, foreign: true }),
        regenerate: (regenerateId, options) => run([], options, { regenerateId }),
    };
}
