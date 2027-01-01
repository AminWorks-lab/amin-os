import { createVoiceLibrary, otherChatLabel } from '../../host/voice-library.js';
import { uuid } from './cloud.js';

// Cross-chat access is confined to a single, revocable view. The application
// gets opaque handles, never storage keys or a writable target library.
export function otherLibraries({ scopeKey, store, lifetime, verifyVoice, confirm, verify,
    libraryFor = (key, voiceEpoch) => createVoiceLibrary(key, undefined, undefined, { voiceEpoch }) }) {
    if (!store?.otherChats || !verifyVoice) return {};
    let access;
    function revoke() {
        access?.controller.abort();
        access = undefined;
    }
    async function authorize({ signal: view }) {
        revoke();
        const controller = new AbortController();
        const signal = AbortSignal.any([lifetime, controller.signal, view]);
        const ticket = access = { controller, signal, chats: new Map(), records: new Map() };
        signal.addEventListener('abort', () => {
            ticket.records.clear();
            ticket.chats.clear();
            if (ticket === access) access = undefined;
        }, { once: true });
        await verify(signal);
        const approved = await confirm({
            title: '管理其他聊天的本机音频',
            description: '允许在本窗口列出本账号有录音的其他聊天，查看所选聊天的录音文字并重听。删除需逐条确认。关闭面板或切换聊天即失效。',
            preview: '仅读取本浏览器内已保存的音频库，不读取其他聊天原文，不上传或调用语音服务。',
            accept: '允许本次查看', signal,
        });
        await verify(signal);
        if (approved !== true) { revoke(); return; }
        const keys = await store.otherChats(signal);
        await verify(signal);
        const choices = [];
        for (const key of new Set(keys)) {
            const name = otherChatLabel(scopeKey, key);
            if (!name) continue;
            const id = uuid(), label = (choices.length + 1) + ' · ' + name;
            ticket.chats.set(id, { key, label });
            choices.push({ id, label });
        }
        return choices;
    }

    async function targetEpoch(signal, key) {
        signal.throwIfAborted();
        const result = await verifyVoice(signal, key);
        signal.throwIfAborted();
        if (typeof result?.voiceEpoch !== 'string') throw Error('无法核对目标聊天。');
        return result.voiceEpoch;
    }
    async function list(id) {
        const ticket = access;
        const chat = ticket?.chats.get(id);
        if (!chat) throw Error('请重新授权访问其他聊天。');
        const { signal } = ticket;
        const records = ticket.records = new Map();
        const epoch = await targetEpoch(signal, chat.key);
        const db = libraryFor(chat.key, epoch);
        const rows = await db.list(signal);
        if (epoch !== await targetEpoch(signal, chat.key) || records !== ticket.records)
            throw Error('聊天选择或音频库已变化。');
        return rows.sort((a, b) => b.updatedAt - a.updatedAt).map(row => {
            const token = uuid();
            records.set(token, { db, chat, epoch, row });
            return { id: token, text: row.text, updatedAt: row.updatedAt, size: row.size };
        });
    }
    async function act(token, remove, caller) {
        const ticket = access;
        const item = ticket?.records.get(token);
        if (!item) throw Error('请重新选择音频。');
        const { chat, epoch, db, row } = item;
        const signal = AbortSignal.any([ticket.signal, caller].filter(Boolean));
        async function validate() {
            if (await targetEpoch(signal, chat.key) !== epoch || item !== ticket.records.get(token))
                throw Error('音频库已变化，请重新选择。');
        }
        await validate();
        if (remove) {
            const approved = await confirm({
                title: '从其他聊天删除录音', description: chat.label + '。只删除以下录音，不可撤销。',
                preview: row.text, accept: '删除这段录音', signal,
            });
            await validate();
            if (approved !== true) return false;
            await db.remove(row.id, signal);
            ticket.records.delete(token);
            return true;
        }
        const audio = await db.get(row.id, signal);
        await validate();
        if (!audio || audio.id !== row.id || audio.updatedAt !== row.updatedAt || audio.text !== row.text)
            throw Error('该音频已变化或删除。');
        return audio;
    }
    return {
        api: { otherChats: authorize, otherHistory: list, removeOther: token => act(token, true), closeOther: revoke },
        lookup: (token, signal) => act(token, false, signal),
        signal: () => access?.signal,
    };
}
