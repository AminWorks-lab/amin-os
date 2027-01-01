import { ensure, failure, uniqueId } from '../../core/guard.js';
import { sha256HexSync } from '../progress/digest.js';
import { blank, independent, readConfig } from './config.js';
import { portable, validateLibrary } from './library.js';

const encoder = new TextEncoder();
const hash = (...parts) => sha256HexSync(JSON.stringify(parts));
const slot = chat => 'amin.ai.locked.1.' + hash(chat);
const destination = (chat, install, p) => hash('amin.ai.1',chat,install,p.id,p.mode,p.base);
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const decode = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));

function storage(action) {
    try { return action(globalThis.localStorage); }
    catch { throw failure('LOCAL','本机存储不可用或已满，请检查浏览器权限。'); }
}
function read(key) { return storage(store => store.getItem(key)); }
function write(key, value) {
    storage(store => value == null ? store.removeItem(key) : store.setItem(key,JSON.stringify(value)));
}

function records(chat) {
    const raw = read(slot(chat));
    if (!raw) return [];
    try {
        const rows = JSON.parse(raw);
        if (Array.isArray(rows) && rows.length <= 40 && rows.every(r =>
            typeof r?.binding === 'string' && typeof r.salt === 'string' && typeof r.iv === 'string' &&
            typeof r.data === 'string' && r.data.length <= 6000)) return rows;
    } catch { /* don't include malformed input in an error */ }
    throw failure('LOCAL','本聊天的加密记录已损坏，请清除后重新保存。');
}

export function clearLocalKeys(chat) { write(slot(chat),null); }
export function keepLocalKeys(chat, install, profiles) {
    const allowed = new Set(profiles.filter(independent).map(p => destination(chat,install,p)));
    const previous = records(chat);
    const kept = previous.filter(row => allowed.has(row.binding));
    if (kept.length !== previous.length) write(slot(chat),kept.length ? kept : null);
}
export function localEntry(chat, install, p) {
    const binding = destination(chat,install,p);
    return records(chat).find(row => row.binding === binding);
}
export function replaceLocal(chat, install, p, entry) {
    const binding = destination(chat,install,p);
    const kept = records(chat).filter(row => row.binding !== binding);
    if (entry) {
        ensure(entry.binding === binding && kept.length < 40,'LOCAL','密钥的连接已变化或本聊天已达保存上限。');
        kept.push(entry);
    }
    write(slot(chat),kept.length ? kept : null);
}

async function derive(pass, salt, operation) {
    ensure(globalThis.crypto?.subtle,'LOCAL','当前环境不支持安全加密，请仅使用本页密钥。');
    ensure(typeof pass === 'string' && pass.trim().length >= 12 && pass.length <= 512,
        'LOCAL','请使用 12 至 512 个字符的独立长口令。');
    const input = await crypto.subtle.importKey('raw',encoder.encode(pass),'PBKDF2',false,['deriveKey']);
    return crypto.subtle.deriveKey({ name:'PBKDF2',salt,iterations:600000,hash:'SHA-256' },
        input,{ name:'AES-GCM',length:256 },false,[operation]);
}
export async function seal(chat, install, p, value, pass) {
    ensure(pass !== value,'LOCAL','口令不能与密钥相同。');
    const binding = destination(chat,install,p);
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await derive(pass,salt,'encrypt');
    const bytes = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(binding)},key,encoder.encode(value));
    return {binding,salt:encode(salt),iv:encode(iv),data:encode(bytes)};
}
export async function unseal(chat, install, p, row, pass) {
    const binding = destination(chat,install,p);
    ensure(row && row.binding === binding,'LOCAL','此连接没有可解锁的密钥。');
    try {
        const key = await derive(pass,decode(row.salt),'decrypt');
        const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(row.iv),additionalData:encoder.encode(binding)},key,decode(row.data));
        return new TextDecoder().decode(bytes);
    } catch (error) {
        if (error.code === 'LOCAL') throw error;
        throw failure('LOCAL','无法解锁，请检查口令和加密记录。');
    }
}

// One explicitly published connection, no app assignments, chat-specific
// prompt blocks, profile IDs or reference material.
function templateKey(account) {
    ensure(typeof account === 'string' && account,'LOCAL','当前账号无法辨认，未启用跨聊天模板。');
    return 'amin.ai.default.1.' + hash(account);
}
function templateProfile(p) {
    return {...portable(p,p.name),id:'host',preset:'basic'};
}
export function publishTemplate(account, p) {
    write(templateKey(account),p ? templateProfile(p) : null);
}
export function readTemplate(account) {
    const raw = read(templateKey(account));
    if (!raw) return null;
    try { return templateProfile(JSON.parse(raw)); }
    catch { throw failure('LOCAL','模板格式无效，请清除并重新建立。'); }
}
export function copyTemplate(account, previous, config) {
    const template = readTemplate(account);
    ensure(template && JSON.stringify(previous) === JSON.stringify(template),'LOCAL','默认模板已经变化，请重新查看。');
    const next = readConfig(config);
    const preset = {...blank().presets[0],id:uniqueId(),name:'模板 · 仅本次要求'};
    const p = {...template,id:uniqueId(),preset:preset.id};
    next.profiles.push(p);
    next.presets.push(preset);
    next.defaultId = p.id;
    return readConfig(next);
}

function libraryKey(account) {
    ensure(typeof account === 'string' && account,'LOCAL','当前账号无法辨认，未启用本机连接库。');
    return 'amin.ai.library.1.' + hash(account);
}

export function libraryOf(account,expected) {
    const raw = read(libraryKey(account));
    let value = {token:'',items:[]};
    if (raw !== null) {
        try { value = validateLibrary(JSON.parse(raw)); }
        catch { throw failure('LOCAL','本机连接库无法读取，已保留原记录。'); }
    }
    ensure(expected === undefined || expected === value.token,'CONFLICT','本机连接库已在别处修改，请刷新后重新核对。');
    return value;
}

export async function saveLibrary(account,before,next,check) {
    const key = libraryKey(account);
    const writeChecked = () => {
        check();
        const latest = libraryOf(account,before.token);
        ensure(JSON.stringify(latest) === JSON.stringify(before),'CONFLICT','本机连接库已变化，请刷新后重试。');
        write(key,next);
    };
    if (globalThis.navigator?.locks?.request) await navigator.locks.request(key,async () => writeChecked());
    else writeChecked();
}
