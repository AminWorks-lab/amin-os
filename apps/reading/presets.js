// Script filters and voice presets occupy one versioned per-chat record.
// Serialize partial updates from this window; let the store reject stale windows.
export function readingPreferences(preferences, signal) {
    if (!preferences) return;
    let record = preferences.read();
    let chain = Promise.resolve();
    return {
        read: () => record,
        write(patch) {
            const task = chain.then(async () => {
                signal.throwIfAborted();
                const value = { ...record.value, ...patch };
                const { version } = await preferences.write(value, record.version);
                record = { value, version };
                return record;
            });
            chain = task.catch(() => {});
            return task;
        },
    };
}

function text(value, limit) {
    if (typeof value !== 'string' || value.length > limit) throw Error('请检查方案字段长度。');
    return value.trim();
}

// Never serialize the form or copy unknown fields from a previously saved preset.
function preset(name, form) {
    name = text(name, 32);
    if (!name) throw Error('请填写方案名称。');
    const provider = form.provider;
    if (!['azuma', 'mimo', 'mimo-direct', 'volcengine'].includes(provider)) throw Error('不支持此服务。');
    const result = { name, provider };
    if (provider === 'azuma' || provider === 'mimo') {
        const remote = provider === 'mimo' && form.remote === true;
        let url;
        try { url = new URL(text(form.url, 512)); } catch { throw Error('服务地址无效。'); }
        if (url.href !== url.origin + '/' || url.username || url.password ||
            (remote ? url.protocol !== 'https:' : !['http:', 'https:'].includes(url.protocol) ||
            !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
            throw Error('只可保存不含凭据和路径的本机地址或远程 HTTPS 根地址。');
        }
        result.url = url.origin;
        result.remote = remote;
    }
    if (provider === 'azuma') {
        if (!Number.isSafeInteger(form.seed) || form.seed < 0 || form.seed > 4294967295) throw Error('随机种子无效。');
        result.seed = form.seed;
        return result;
    }
    if (provider === 'mimo') {
        if (![.5, .75].includes(form.ratio)) throw Error('索引比例无效。');
        result.ratio = form.ratio;
    }
    const volc = provider === 'volcengine';
    if (volc) result.cloud = { speaker: text(form.cloud.speaker, 256), resource: text(form.cloud.resource, 256) };
    else result.voicePrompt = text(form.voicePrompt, 2000);
    result.profiles = {};
    for (const key of ['dialogue', 'narration']) {
        const p = form.profiles[key];
        result.profiles[key] = volc ? { volcEmotion: text(p.volcEmotion, 128) } : { emotion: text(p.emotion, 256) };
    }
    return result;
}

export function mountPresets({ form, preferences, add, button, signal, collect, fill, busy, providers }) {
    if (!preferences) return;
    const saved = preferences.read().value?.voicePresets;
    let rows = [];
    if (Array.isArray(saved)) for (const row of saved.slice(0, 10)) {
        try { rows.push(preset(row.name, row)); } catch { /* Ignore invalid entries. */ }
    }
    const group = add(form, 'div', 'stack panel');
    add(group, 'strong', '', '本聊天常用语音方案');
    const choose = add(group, 'div', 'row');
    const list = add(choose, 'select', 'stretch', '', 'preset-list');
    list.setAttribute('aria-label', '已存语音方案');
    const load = button(choose, '载入参数', 'preset-load', () => {
        const row = rows[list.value];
        if (pending || busy() || !row) return;
        fill(row);
        name.value = row.name;
        info.textContent = '已回填「' + row.name + '」并清空凭据。仅供核对，需检查并应用才会生效。';
    });
    const remove = button(choose, '删除', 'preset-delete', () => change(true));
    const row = add(group, 'div', 'row');
    const name = add(row, 'input', 'stretch', '', 'preset-name');
    name.placeholder = '方案名称（最多 32 字）';
    name.setAttribute('aria-label', name.placeholder);
    name.maxLength = 32;
    const save = button(row, '保存表单为方案', 'preset-save', () => change(false));
    add(group, 'small', 'muted', '最多 10 份。保存服务地址、声线和情绪等参数，不含密钥、朗读稿或语速音量。请勿在普通字段填写凭据。');
    const info = add(group, 'span', 'muted', '', 'preset-status');
    info.setAttribute('role', 'status');
    let pending = false;
    function render(selected = 0) {
        list.replaceChildren();
        choose.hidden = !rows.length;
        rows.forEach((p, i) => {
            const label = p.provider === 'mimo' ? (p.remote ? 'DXL1 远程' : 'DXL1 本机') : providers[p.provider];
            add(list, 'option', '', p.name + ' · ' + label).value = String(i);
        });
        list.value = String(selected);
    }
    async function change(deleting) {
        if (pending || busy() || signal.aborted) return;
        const next = [...rows];
        let selected = 0;
        try {
            if (deleting) {
                const row = next[list.value];
                if (!row || !form.ownerDocument.defaultView.confirm('删除「' + row.name + '」？当前服务不受影响。')) return;
                next.splice(Number(list.value), 1);
            } else {
                const row = preset(name.value, collect(true));
                selected = next.findIndex(item => item.name === row.name);
                if (selected >= 0) {
                    if (!form.ownerDocument.defaultView.confirm('用当前表单覆盖「' + row.name + '」？')) return;
                    next[selected] = row;
                } else {
                    if (next.length >= 10) throw Error('方案已满，请先删除一份。');
                    selected = next.push(row) - 1;
                }
            }
            pending = load.disabled = remove.disabled = save.disabled = true;
            await preferences.write({ voicePresets: next });
            if (signal.aborted) return;
            rows = next;
            render(selected);
            if (deleting) name.value = '';
            info.textContent = deleting ? '已删除。当前服务不变。' : '已保存到本聊天。当前服务不变。';
        } catch (error) {
            if (!signal.aborted) info.textContent = pending ? '未能保存，请重新打开朗读核对版本。' : error.message;
        } finally { pending = load.disabled = remove.disabled = save.disabled = false; }
    }
    render();
    return () => pending;
}
