import { startPlatform } from './system.js';
import { createStorage } from './core/storage.js';

let installed;
const getContext = () => globalThis.SillyTavern?.getContext?.();
export function initialize() {
    if (installed) return installed;
    const ctx = getContext();
    if (!document.body || !ctx?.extensionSettings) return;
    const preview = ctx.aminPreview === true;
    const name = preview ? 'amin-os-platform-preview-v1' : 'amin-os-platform-v1';
    let channel;
    try { channel = new BroadcastChannel(name); } catch { /* optional cross-tab invalidation */ }
    installed = startPlatform({ document, getContext, preview, channel, storage: createStorage({ name }),
        surface: globalThis.__TAURITAVERN__?.api?.chatSurface });
    globalThis.AminOSPlatform = Object.freeze({
        version: '0.8.2', open: installed.open, close: installed.close, openApp: installed.openApp,
    });
    return installed;
}

// TT requires synchronous registration of its managed floor participant before
// projecting the first message. Storage loads and app activation are separate.
export function registerChatSurface() { initialize(); }

function start() {
    if (initialize()) return;
    const ctx = getContext(), types = ctx?.eventTypes ?? ctx?.event_types;
    for (const name of ['APP_INITIALIZED', 'APP_READY']) {
        if (types?.[name]) ctx.eventSource?.on(types[name], initialize);
    }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
