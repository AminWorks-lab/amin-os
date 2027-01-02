import { normalizeConfig } from './engine.js';
import { loadPresets, savePreset, validateSharedLibrary } from './model.js';

function preview({name, settings:s}) {
    const rules = s.mode === 'generic' ? s.formula : s.mode === 'dnd' ?
        ['D20', {normal:'普通',advantage:'优势',disadvantage:'劣势'}[s.advantage],
            {check:'检定',attack:'攻击',house:'自订自然骰'}[s.critical],
            '修正 ' + s.modifier, '目标 ' + (s.dc ?? '未设置')].join(' · ') :
        ['CoC 7', '技能 ' + s.skill, {regular:'普通',hard:'困难',extreme:'极难'}[s.difficulty],
            '奖励骰 ' + s.bonus, '惩罚骰 ' + s.penalty].join(' · ');
    return [name, s.label && '判定名称 · ' + s.label, rules, s.batch + ' 次'].filter(Boolean).join('\n');
}

export function presetPanel(panel, picker, ui, options, form) {
    const { sharedLibrary:library, preferences, signal, newId, confirm } = options;
    const { add, field, button, fold, live, say } = ui;
    const life = new AbortController();
    const close = () => {
        life.abort();
        signal.removeEventListener('abort', close);
    };
    signal.addEventListener('abort', close, {once:true});
    function active() {
        if (life.signal.aborted || !live()) return false;
        try { options.assertActive?.(); return true; }
        catch { say('当前聊天或候选已变化，请重新打开骰子。',true); return false; }
    }
    const prefs = fold(panel, 'presets', library ? '管理预设' : '本聊天预设');
    const fields = add(prefs, 'div', library && preferences ? 'pair' : 'stack');
    const name = field(fields, 'preset-name', '预设名', '');
    name.maxLength = 60;
    const scope = library && preferences ? field(fields, 'preset-scope', '保存范围', 'shared',
        [['shared','账号共用'],['local','仅本聊天']]) : {value:library ? 'shared' : 'local'};
    const actions = add(prefs, 'div', 'row');
    const create = button(actions, 'save-preset', '保存当前设置为预设', () => edit('add', scope.value));
    const update = button(actions, 'update-preset', '更新选中预设', () =>
        selected && edit('update', selected.kind, selected.entry));
    const header = library && add(prefs, 'div', 'row');
    const status = library && add(header, 'span', 'muted stretch', '', 'shared-status');
    if (library) button(header, 'refresh-shared', '刷新共用库', refresh, 'quiet');
    const list = add(prefs, 'div', 'stack');
    const stores = {};
    const labels = {shared:'共用', local:'本聊'};
    const expanded = new Set();
    let selected, loading = 0, busy = false;
    const snapshot = () => JSON.stringify([scope.value, name.value, form.stamp()]);

    function scopeChanged() {
        if (library) create.textContent = scope.value === 'shared' ? '新建共用预设' : '新建本聊预设';
        update.hidden = !selected || selected.kind !== scope.value;
        if (!update.hidden) update.textContent = '更新' + labels[selected.kind] + '“' + selected.entry.name + '”';
    }
    scope.onchange = scopeChanged;
    function choose(kind, entry) {
        if (busy || !active() || !stores[kind]?.entries.includes(entry)) return;
        form.set(entry.settings);
        name.value = entry.name;
        scope.value = kind;
        selected = {kind, entry};
        scopeChanged();
        say('已填入' + labels[kind] + '预设“' + entry.name + '”，没有掷骰。');
    }
    function draw() {
        list.replaceChildren();
        picker.replaceChildren();
        const choices = new Map();
        for (const kind of ['shared','local']) {
            const entries = stores[kind]?.entries;
            if (!entries?.length) continue;
            const shared = kind === 'shared';
            if (library) add(list, 'strong', '', shared ? '账号共用' : '仅本聊天');
            for (const [i,entry] of entries.entries()) {
                const load = () => choose(kind,entry);
                choices.set(kind + ':' + entry.id, [labels[kind] + ' · ' + entry.name, load]);
                if (library && i >= 8 && !expanded.has(kind)) continue;
                const row = add(list, 'div', 'row');
                button(row, (shared ? 'shared-load-' : 'load-') + i, entry.name, load, 'stretch');
                if (library && !shared) button(row, 'copy-shared-' + i, '复制到共用',
                    () => edit('copy', 'shared', entry), 'quiet');
                button(row, (shared ? 'remove-shared-' : 'remove-preset-') + i, '删除',
                    () => edit('delete',kind,entry), 'quiet');
            }
            if (library && entries.length > 8) button(list, 'more-' + kind + '-presets',
                expanded.has(kind) ? '收起列表' : '展开另 ' + (entries.length - 8) + ' 份预设', () => {
                    if (expanded.has(kind)) expanded.delete(kind);
                    else expanded.add(kind);
                    draw();
                }, 'quiet');
        }
        picker.hidden = !choices.size;
        if (choices.size) {
            const select = field(picker, 'preset-picker', '选用预设', '',
                [['','选择后填入，不掷骰'], ...Array.from(choices, ([key,[title]]) => [key,title])]);
            select.onchange = () => {
                const action = choices.get(select.value)?.[1];
                select.value = '';
                if (picker.contains(select)) action?.();
            };
        }
        scopeChanged();
    }
    function localSnapshot() {
        const current = preferences.read();
        const entries = loadPresets(current.value);
        if (JSON.stringify(entries) !== JSON.stringify(stores.local.entries))
            throw Error('本聊预设已变化，请重新打开核对。');
        return current;
    }
    function sharedStatus() {
        status.textContent = '共用库已载入 · ' + stores.shared.entries.length + ' 份';
    }
    async function refresh() {
        if (busy || !active()) return;
        const request = ++loading;
        delete stores.shared;
        if (selected?.kind === 'shared') selected = null;
        status.textContent = '正在读取共用库…';
        draw();
        try {
            const {value,version} = await library.read(life.signal);
            if (request !== loading || !active()) return;
            if (typeof version !== 'string') throw Error('共用库版本无效。');
            if (value !== null) validateSharedLibrary(value);
            stores.shared = {entries:structuredClone(value?.presets ?? []),version};
            sharedStatus();
            draw();
        } catch (error) {
            if (request === loading && live() && !life.signal.aborted)
                status.textContent = '无法读取共用库，请刷新。' + error.message;
        }
    }
    async function edit(action,kind,entry) {
        if (busy || !active()) return;
        const store = stores[kind], shared = kind === 'shared';
        if (!store) throw Error(shared ? '共用库尚未就绪，请等待或刷新。' : '本聊预设不可用。');
        const {entries,version} = store;
        const copying = action === 'copy', removing = action === 'delete';
        const changing = action === 'update';
        if (entry && !stores[copying ? 'local' : kind]?.entries.includes(entry)) return;
        const before = snapshot();
        let next, target;
        if (removing) {
            next = entries.filter(row => row !== entry);
            target = entry;
        } else if (changing) {
            target = {...entry, name:name.value.trim(), settings:normalizeConfig(form.config())};
            next = entries.map(row => row === entry ? target : row);
        } else {
            next = savePreset(entries, copying ? entry.name : name.value, copying ? entry.settings : form.config(), newId);
            target = next.at(-1);
        }
        // Deliberately construct a fresh envelope. Chat preferences also contain message links.
        const payload = {presets:next};
        validateSharedLibrary(payload);
        busy = true;
        try {
            if (shared || removing || changing) {
                const verb = removing ? '删除' : changing ? '更新' : copying ? '复制到共用库' : '新建';
                const ok = await confirm({title:verb + '“' + (entry ?? target).name + '”？',
                    description:(shared ? '此操作影响本账号所有聊天的共用预设。' : '只影响本聊天的预设。') +
                        (copying ? '复制已保存的设置，保留本聊原件。' : '') + '不会掷骰或改变历史结果。',
                    preview:preview(target),accept:verb,dangerous:removing,signal:life.signal});
                if (!ok || !active()) return;
                if (before !== snapshot() || stores[kind] !== store) throw Error('表单或预设已变化，请重新核对。');
            }
            if (copying) localSnapshot();
            let saved;
            if (shared) {
                try {
                    saved = await library.write(payload,version,life.signal);
                    if (typeof saved?.version !== 'string') throw Error('无法核验共用库版本。');
                } catch (error) {
                    if (!life.signal.aborted && live()) {
                        delete stores.shared;
                        if (selected?.kind === 'shared') selected = null;
                        status.textContent = '共用库保存未确认，请刷新后核对。';
                        draw();
                    }
                    throw error;
                }
            } else {
                const current = localSnapshot();
                saved = await preferences.write({...current.value,...payload},current.version);
            }
            if (!active()) return;
            stores[kind] = {entries:next,version:saved.version};
            if (shared) sharedStatus();
            if (selected?.kind === kind && !next.includes(selected.entry)) selected = null;
            if (!copying && !removing && before === snapshot()) {
                selected = null;
                name.value = '';
            }
            draw();
            say(copying ? '已复制到共用库，本聊原件保留。' :
                labels[kind] + '预设' + (removing ? '已删除，历史结果保留。' : '已保存，没有掷骰。'));
        } finally { busy = false; }
    }
    if (preferences) {
        try { stores.local = {entries:loadPresets(preferences.read().value)}; }
        catch (error) { add(prefs,'p','notice error',error.message); }
    }
    draw();
    if (library) void refresh();
    return close;
}
