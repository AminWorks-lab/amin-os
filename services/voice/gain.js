// Only route this job's media element. Never adjust the system mixer or any
// audio context belonging to the host. Sub-unity levels need no Web Audio.
export function gainChannel(Context) {
    let context, source, gain, limiter;
    function detach() {
        source?.disconnect();
        gain?.disconnect();
        limiter?.disconnect();
        source = gain = limiter = undefined;
    }
    function close() {
        detach();
        if (context) Promise.resolve(context.close()).catch(() => {});
        context = undefined;
    }
    function attach(player, volume) {
        const level = Math.max(0, Math.min(2, volume));
        player.volume = Math.min(1, level);
        if (level <= 1) return true;
        if (!Context) return false;
        try {
            context ??= new Context();
            gain = context.createGain();
            gain.gain.value = level;
            if (context.createDynamicsCompressor) {
                limiter = context.createDynamicsCompressor();
                limiter.threshold.value = -2;
                limiter.knee.value = 2;
                limiter.ratio.value = 16;
                limiter.attack.value = .003;
                limiter.release.value = .15;
                limiter.connect(context.destination);
            }
            gain.connect(limiter || context.destination);
            source = context.createMediaElementSource(player);
            source.connect(gain);
            return true;
        } catch {
            const attached = Boolean(source);
            close();
            // Once captured, the element cannot safely switch back to its
            // default output. Stop rather than pretend silent playback worked.
            if (attached) throw Error('音频增益连接失败');
            return false;
        }
    }
    return {
        attach, detach, close,
        blocked: () => Boolean(source && context.state !== 'running'),
        resume: () => context.resume(),
    };
}
