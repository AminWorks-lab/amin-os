import { checkLive, connect, ensure, uniqueId } from '../../core/guard.js';
import { selection, identify, hydrate } from '../../host/selection.js';
import { mountWorkspace, mountUnavailable } from '../../ui/progress.js';
import { apply, applyBatch, comparison, content, decode, destination, encode, erase, findPin, locate, parts, receipts } from './model.js';
import * as history from './history.js';
import { sha256HexSync } from './digest.js';
import { startBranch } from './branch.js';
import { createShortcuts } from './shortcuts.js';
import { createJournalLinks } from './journal-links.js';
import { createFloorRecords } from './floor-records.js';

// Bind only the current editor's scoped host. No directory or selections are shared.
export async function bindSourcePicker(host) {
    if (typeof host?.listSourceBooks !== 'function' || typeof host.listSources !== 'function') return;
    const { sourcePicker } = await import('../../ui/source-picker.js');
    return (ui, invalidate) => sourcePicker(host, ui, invalidate);
}

const verbs = { undo: '撤销上次修改', rewind: '撤销本楼全部变化', recover: '恢复历史版本', load: '读取存档' };
const actionLabels = { ...verbs, edit: '保存', erased: '已清除', restoreFile: '恢复文件中的进度' };
const conflict = '其他操作已更新这份资料，请重新打开并核对。';

// This service can see all retained participants for verification and atomic
// restores. Each editor is given only its own copied fragment and host methods.
export function createProgress({ scope, directory, storage, signal, confirm, drafts, current, commit,
    checkpoints = () => ({}), setCheckpoints, backups = () => [], openApp, shortcutState, shortcutEnabled }) {
    const models = new Map();
    const routes = { directory, scope, drafts, inspect, confirm, openApp,
        current: shortcutState, enabled: shortcutEnabled };
    const shortcuts = createShortcuts(routes);
    const journalLinks = createJournalLinks(routes);
    const name = id => directory.get(id).manifest.name;
    const guard = () => { checkLive(signal); scope.assertActive(); };
    const assertMeta = meta => {
        guard();
        ensure(current()?.digest === meta?.digest, 'CONFLICT', conflict);
    };
    async function loadModels(ids, active) {
        for (const id of ids) {
            if (models.has(id)) continue;
            const item = directory.get(id);
            ensure(item.manifest.stores.includes('progress') && item.loadModel, 'PROGRESS_SCHEMA',
                '有进度资料缺少校验器。原内容已保留，请先导出。');
            const module = await item.loadModel();
            active();
            models.set(id, { ...module, schema: item.manifest.dataVersion });
        }
    }
    async function read(owner, active) {
        active();
        const meta = current();
        await loadModels(new Set([...Object.keys(meta?.owners ?? {}), owner]), active);
        active();
        const raw = await storage.rawProgress(scope.key, signal);
        active();
        assertMeta(meta);
        return { graph: decode(scope.key, meta, raw, models), raw, meta };
    }

    async function verified(owner, active) {
        active();
        const expected = current();
        const checkDisk = async () => {
            const stored = await storage.load(scope.key, signal);
            active();
            assertMeta(expected);
            ensure(JSON.stringify(stored.progress) === JSON.stringify(expected), 'CONFLICT', conflict);
        };
        await checkDisk();
        const snapshot = await read(owner, active);
        await checkDisk();
        return snapshot;
    }

    async function verify() {
        guard();
        const owner = Object.keys(current()?.owners ?? {})[0];
        ensure(owner, 'EMPTY', '本聊天暂无已保存的进度。');
        const { graph, meta } = await verified(owner, guard);
        return { bytes: meta.bytes, pins: graph.pins.length, owners: Object.keys(graph.owners).length,
            versions: graph.changes.length };
    }

    async function write(snapshot, graph, guard, dropPreferences, vault, effectPrompt) {
        guard();
        const { raw, meta } = graph === null ? {} : encode(graph, scope.key, models);
        const expected = snapshot.meta;
        const verify = () => { guard(); assertMeta(expected); };
        verify();
        await commit({ previous: snapshot.raw, raw, meta, uncertain: snapshot.uncertain, dropPreferences,
            ...(vault ? { backups: vault } : {}), ...(typeof effectPrompt === 'boolean' ? { effectPrompt } : {}) }, verify, () => {
            Object.assign(snapshot, { raw, graph, meta });
        });
    }

    async function clear(owner, active) {
        const snapshot = await read(owner, active);
        let vault;
        const previous = backups();
        const ready = () => {
            active();
            ensure(JSON.stringify(previous) === JSON.stringify(backups()), 'CONFLICT', conflict);
        };
        if (previous.some(item => item.owners.includes(owner))) {
            const { redact } = await import('./vault.js');
            vault = await redact({ owner, index: previous, models, loadModels, active: ready, storage, scope, signal });
        }
        const graph = snapshot.graph.owners[owner] ? erase(snapshot.graph, owner) : snapshot.meta ? snapshot.graph : null;
        ensure(vault || graph !== snapshot.graph && snapshot.meta, 'PROGRESS_OWNER', '找不到需要清除的进度资料。');
        await write(snapshot, graph, ready, owner, vault);
    }

    // Internal read frame. Callers receive scoped projections, never these
    // codecs, the graph, the contents of disabled apps or raw chat records.
    async function inspect(ids, active, { floor, ticket = selection(scope, floor), matches = () => true } = {}) {
        const live = () => { guard(); active(); ticket.assertActive(); };
        live();
        ensure(ids?.length, 'UNAVAILABLE', '请先启用至少一个进度应用。');
        await loadModels(ids, live);
        const snapshot = await read(ids[0], live);
        const { graph, meta } = snapshot;
        const check = () => { live(); assertMeta(meta); };
        const { head } = locate(graph, ticket.tokens);
        const entries = new Map(ids.map(id => {
            const model = models.get(id);
            return [id, { model, value: content(graph, head, id, model) }];
        }));
        async function verify() {
            check();
            const stored = await storage.load(scope.key, signal);
            check();
            ensure(stored.progress?.digest === meta?.digest && matches(stored), 'CONFLICT',
                '其他窗口更新了进度、偏好或授权，请重新载入。');
        }
        async function submit({ values, claims, label, auto = false, caller, confirmText, evidence, verifySources }) {
            const ready = () => {
                check();
                checkLive(caller);
                ensure(!ticket.readOnly, 'READ_ONLY', '只可在当前候选提交联合操作。');
                for (const id of Object.keys(values)) {
                    ensure(entries.has(id), 'DENIED', '本次操作包含未获授权的应用。');
                    ensure(!drafts.get(id)?.memory.draft?.entries?.[ticket.key], 'DIRTY',
                        '请先保存或放弃“' + name(id) + '”的未保存编辑。');
                }
            };
            ready();
            const updated = applyBatch(graph, ticket.tokens, models, { head, values, label, claims, evidence });
            const destination = updated.changes.length - 1;
            if (!auto) {
                const changes = comparison(graph, head, { ...updated, owners: Object.fromEntries(
                    Object.keys(values).map(id => [id, updated.owners[id]])) }, destination, models, name);
                const ok = await confirm({ title: '确认' + label + '？',
                    description: scope.label + ' · ' + ticket.label + '。这些变化将一起保存，之后可一并撤销。' +
                        (confirmText ? '\n' + confirmText : ''),
                    ...changes, detail: changes.detail.replaceAll('\n恢复后\n', '\n提交后\n'),
                    accept: '一起保存', signal: caller ?? signal });
                if (ok !== true) return false;
            }
            ready();
            // Host originals can change while the user is reading the diff.
            if (verifySources) {
                await verifySources();
                ready();
            }
            await verify();
            await write(snapshot, updated, ready);
            return true;
        }
        let cited;
        function cite(at, quote) {
            check();
            const row = scope.context().chat[ticket.end];
            ensure(row && !row.is_user && !row.is_system && Number.isSafeInteger(at) && at >= 0 &&
                typeof quote === 'string' && quote.trim() && quote.length <= 1600 &&
                row.mes.slice(at, at + quote.length) === quote, 'EXPIRED', '本楼原文已经变化，请重新分析。');
            // Match host/selection.timeline's ancestry hash, once per immutable ticket.
            cited ??= { floor: ticket.end + 1, candidate: ticket.tokens.at(-1),
                revision: ticket.tokens.reduce((previous, token) => sha256HexSync(previous + '/' + token), '') };
            return { ...cited };
        }
        return { entries, check, verify, submit, cite, key: ticket.key, head, label: ticket.label,
            receipts: receipts(graph, head), readOnly: ticket.readOnly };
    }

    async function material({ owners, active, prefs, matches, excludeLast, preparing, clock }) {
        const ticket = selection(scope, undefined, { preparing, excludeLast });
        const frame = await inspect([...new Set([...owners, ...(clock ? [clock] : [])])], active, { ticket, matches });
        const time = frame.entries.get(clock);
        const now = time && time.model.minutes(time.value);
        const reminders = [], replacements = [];
        for (const owner of owners) {
            const { model, value } = frame.entries.get(owner);
            const add = (rows, output) => {
                for (const row of rows ?? []) {
                    if (!row || !row.text?.trim()) continue;
                    output.push({ ...row, id: JSON.stringify([owner, row.id]) });
                }
            };
            add(model.reminders?.(value, prefs(owner), now, ticket.end + 1), reminders);
            add(model.replacements?.(value, prefs(owner)), replacements);
        }
        await frame.verify();
        return { reminders, replacements, assertActive: frame.verify, check: frame.check };
    }

    // No data (including the list of field names) reaches the requesting app
    // until the user has picked exact rows in a system-owned dialog.
    async function pick({ owners, receiver, floor, caller, check, matches, prefs, purpose = 'tool', includeRef = false,
        clock = owners.find(id => directory.get(id).manifest.clock) }) {
        check();
        const ticket = selection(scope, floor);
        const active = () => { check(); ticket.assertActive(); };
        const { graph, meta } = await read(owners[0], active);
        const checkSelection = () => {
            active();
            ensure(meta && current()?.digest === meta.digest, 'EXPIRED', '参考资料已变化，请重新选择。');
        };
        const verify = async () => {
            checkSelection();
            const stored = await storage.load(scope.key, caller);
            checkSelection();
            ensure(stored.progress?.digest === meta.digest && matches(stored), 'EXPIRED',
                '其他窗口已修改应用或参考资料，请重新载入本聊天。');
        };
        const { head } = locate(graph, ticket.tokens);
        const time = clock && models.get(clock);
        const now = time?.minutes?.(content(graph, head, clock, time));
        const choices = owners.flatMap(id => {
            const codec = models.get(id);
            if (!codec.references) return [];
            return codec.references(content(graph, head, id, codec), prefs?.(id), purpose, now).map(row => ({
                owner: id, title: name(id) + ' · ' + row.title, text: row.text, ...(includeRef ? { ref: row.id } : {}),
            }));
        });
        ensure(choices.length, 'EMPTY', '这条候选在该楼层还没有保存过可用的参考内容。');
        await verify();
        const selected = await confirm({
            title: '本次' + receiver + '参考什么？',
            description: scope.label + ' · ' + ticket.label + ' · 已保存的版本 ' + (head + 1) +
                '。只分享勾选的内容。生成前仍需确认，下一次要重新选择。',
            choices, accept: '加入本次' + receiver, signal: caller,
        });
        if (selected === false) return null;
        ensure(Array.isArray(selected) && selected.length && new Set(selected).size === selected.length &&
            selected.every(i => Number.isSafeInteger(i) && i >= 0 && i < choices.length),
            'DECLINED', '未选择参考内容。');
        await verify();
        return { items: selected.map(i => ({ ...choices[i] })), assertActive: checkSelection, verify };
    }

    async function open(owner, ctx, { floor, viewSignal, beforeWrite, historyOwners } = {}) {
        const ticket = selection(scope, floor);
        const active = () => {
            guard();
            checkLive(viewSignal);
            ctx.assertActive();
            ticket.assertActive();
        };
        const snapshot = await read(owner, active), model = models.get(owner);
        const check = () => { active(); assertMeta(snapshot.meta); };
        const positions = () => locate(snapshot.graph, ticket.tokens);
        const stash = () => ctx.scratch.draft?.entries?.[ticket.key];
        const owners = () => Object.keys(snapshot.graph.owners);
        const names = () => owners().map(name);
        const known = entry => entry === undefined ? null : entry;
        function keep(entry) {
            if (ticket.readOnly || viewSignal?.aborted || ctx.signal.aborted) return;
            if (entry) {
                const bucket = ctx.scratch.draft ??= { entries: {} };
                bucket.entries[ticket.key] = entry;
            } else if (ctx.scratch.draft) {
                const entries = ctx.scratch.draft.entries;
                delete entries[ticket.key];
                if (!Object.keys(entries).length) delete ctx.scratch.draft;
            }
        }
        // Derive expiry against the very same candidate and clock provider as
        // generation. The editor only gets flags, not another app's clock value.
        function sceneMinute(graph, head) {
            const clock = directory.list().find(m => m.clock && graph.owners[m.id] && shortcutEnabled?.(m.id));
            const scene = clock && models.get(clock.id);
            return scene?.minutes?.(content(graph, head, clock.id, scene));
        }
        function effectTiming(graph, head, saved) {
            const now = sceneMinute(graph, head);
            return { behind: Number.isSafeInteger(now) && (saved.clock === null || now > saved.clock),
                expired: new Set(saved.effects.filter(r => model.state(r, now ?? null) === 'expired').map(r => r.id)) };
        }
        function readView() {
            check();
            const graph = snapshot.graph, position = positions(), revision = position.head;
            const ref = known(parts(graph, revision)[owner]);
            const saved = content(graph, revision, owner, model);
            const included = historyOwners?.().filter(id => graph.owners[id]);
            function describePin(version) {
                if (!included) return model.summary(content(graph, version, owner, model));
                const selected = parts(graph, version);
                const lines = included.filter(id => selected[id] !== undefined).map(id => {
                    const codec = models.get(id);
                    const summary = String(codec.summary(content(graph, version, id, codec)) ?? '');
                    return name(id) + ' · ' + (summary.length > 130 ? summary.slice(0, 130) + '…' : summary);
                });
                const others = Object.keys(selected).length - lines.length;
                if (others) lines.push('另有 ' + others + ' 款未启用应用的保留资料');
                return lines.join('\n') || '此处尚无已保存的资料';
            }
            let previousSaved = null;
            if (directory.get(owner).manifest.showPrevious && revision >= 0 && ref !== null) {
                // Follow only the successful edits that led to this head. A
                // neighbouring version may belong to a different candidate.
                for (let i = graph.changes[revision].before; i >= 0; i = graph.changes[i].before) {
                    const prior = parts(graph, i)[owner];
                    if (prior === ref) continue;
                    if (prior !== undefined) previousSaved = content(graph, i, owner, model);
                    break;
                }
            }
            const local = ticket.readOnly ? null : stash();
            const changed = !!local && JSON.stringify(local.value) !== JSON.stringify(saved);
            if (local && !changed) keep(null);
            return {
                ...(effectMode ? { effectTiming: effectTiming(graph, revision, saved) } : {}),
                ...position, saved, previousSaved, ref, originalRef: local?.ref, draft: changed ? structuredClone(local.value) : null,
                draftScope: { key: sha256HexSync(JSON.stringify([scope.key, ticket.key])),
                    head: position.head, version: snapshot.meta?.digest ?? '' },
                autoPoints: [...(graph.autoPoints ?? [])], retention: graph.retention ?? 10,
                changedElsewhere: changed && local.ref !== ref, readOnly: ticket.readOnly, label: ticket.label,
                canUndo: position.own && graph.changes[revision]?.action !== 'erased',
                names: names(), bytes: snapshot.meta?.bytes || 0,
                history: history.historyDetails(graph, name, snapshot.meta, ticket.tokens, scope.context().chat),
                pins: graph.pins.slice().reverse().map(p => ({ id: p.id, title: p.title, when: p.when, note: p.note ?? '',
                    version: p.version, summary: describePin(p.version) })),
                versions: graph.changes.map((entry, version) => ({
                    version, when: entry.when, title: entry.action === 'edit' ?
                        name(entry.owner) + ' · 保存' : entry.action === 'batch' ? entry.label : actionLabels[entry.action],
                    here: position.exact && entry.node === position.node,
                    erased: entry.action === 'erased',
                })).reverse().filter(entry => !entry.erased),
            };
        }
        // Authorization belongs to the chat installation, never the shared
        // library, a candidate, an imported backup or an editor-supplied flag.
        const effectMode = owner === 'amin.effects' && shortcutState ? () => {
            const app = shortcutState().apps[owner];
            return app?.effectHistory ? (app.prompt ? 'on' : 'off') : (app?.prompt ? 'legacy' : 'new');
        } : undefined;
        let busy = false;
        async function run(command, effect) {
            check();
            ensure(!ticket.readOnly, 'READ_ONLY', '历史楼层只供查看，请返回当前进度操作。');
            ensure(!busy, 'BUSY', '请等待上一次保存完成。');
            ensure(command.head === positions().head, 'CONFLICT', conflict);
            busy = true;
            try {
                const { graph } = snapshot;
                const job = structuredClone(command);
                // An inline editor can start or revise a draft while a quick
                // action or another persistence request is still awaiting I/O.
                const originalDraft = stash();
                let request, effectPrompt;
                const revision = effect && shortcutState?.().token;
                if (effect) {
                    ensure(effectMode && job.type === 'edit', 'DENIED', '只能在能力面板确认本候选的操作。');
                    model.validate(job.value);
                    const mode = effectMode();
                    const { kind, title, description, preview, accept, dangerous } = effect;
                    if ((mode === 'new' || mode === 'legacy') && !['remove','clock'].includes(kind) && job.value.effects.length) {
                        const story = model.preview(job.value, sceneMinute(graph, job.head));
                        request = {
                            title: (kind === 'launch' ? '发动' : '保存变更') + '并用于正文？',
                            description: ticket.label + ' · 不立即发消息。开启后，本聊天生成正文时会向模型提供本候选全部发动与变更记录，' +
                                '包括此前未勾选和读档恢复的记录。解除保留历史，彻底撤销才移除。',
                            alternate: mode === 'legacy' ? '只保存并关闭正文' : '只保存',
                            preview: [effect.warning, story.text].filter(Boolean).join('\n\n'),
                            accept: kind === 'launch' ? '发动并开启正文' : '保存并开启正文', dangerous,
                        };
                    } else if (title) {
                        request = { title, description: description + (mode === 'off' ? ' 正文提示已关闭，只保存到本聊天。' : ''),
                            preview, accept, dangerous };
                    }
                }
                if (job.type === 'unpin') {
                    const pin = findPin(graph, job.pin);
                    request = { title: '删除存档“' + pin.title + '”？',
                        description: '只删除这份命名存档的入口，当前进度和历史版本仍会保留。',
                        accept: '删除存档', dangerous: true };
                } else if (job.type === 'edit') {
                    const local = stash();
                    if (local && local.ref !== known(parts(graph, job.head)[owner])) {
                        ensure(!effect, 'CONFLICT', '这份能力草稿的保存版本已经变化，请先处理草稿。');
                        request = { title: '覆盖已更新的' + name(owner) + '？',
                            description: '其他窗口或操作修改过保存版本，请核对后再决定。',
                            preview: '当前保存\n' + model.describe(content(graph, job.head, owner, model)) +
                                '\n\n你的编辑\n' + model.describe(job.value), accept: '保存我的编辑' };
                    }
                } else {
                    const dirty = [...drafts].find(([, app]) => app.memory.draft?.entries?.[ticket.key]);
                    ensure(!dirty, 'DIRTY', '请先保存或放弃“' + (dirty ? name(dirty[0]) : '') + '”的未保存编辑。');
                    if (!['pin', 'annotate'].includes(job.type)) {
                        const to = destination(graph, positions(), job);
                        const label = job.type === 'load' ? '“' + findPin(graph, job.pin).title + '”' :
                            job.type === 'recover' ? ' · 版本 ' + (to + 1) : '';
                        request = {
                            title: verbs[job.type] + label + '？',
                            description: (job.type === 'rewind' ? '包括本楼手动编辑、联动和读档，回到' +
                                (to < 0 ? '初始空白' : '楼前版本 ' + (to + 1)) + '。' : '') +
                                ticket.label + ' 的进度将一起恢复。保留修改前版本、聊天原文、原卡、原世界书、应用设置和授权。' +
                                '不会运行模型或联动。',
                            ...comparison(graph, job.head, graph, to, models, name),
                            accept: verbs[job.type],
                        };
                    }
                }
                if (request) {
                    const allowed = await confirm({ ...request, signal: viewSignal ?? ctx.signal });
                    check();
                    if (request.alternate && allowed === 'alternate') effectPrompt = false;
                    else if (allowed !== true) return false;
                    else if (request.alternate) effectPrompt = true;
                }
                if (effect) await effect.verify?.();
                const ready = () => {
                    active();
                    beforeWrite?.();
                    if (effect) {
                        ensure(shortcutState().token === revision, 'CONFLICT', '能力资料或正文授权已经变化，请重新核对。');
                        effect.check?.();
                    }
                    if (job.type === 'edit') ensure(stash() === originalDraft, 'DIRTY',
                        '保存期间出现了新的编辑，已保留草稿。请核对后再试。');
                    if (!['edit', 'unpin'].includes(job.type)) {
                        const dirty = [...drafts].find(([, app]) => app.memory.draft?.entries?.[ticket.key]);
                        ensure(!dirty, 'DIRTY', '“' + (dirty ? name(dirty[0]) : '') + '”出现了新的未保存编辑，请先处理。');
                    }
                };
                ready();
                const updated = apply(graph, ticket.tokens, owner, models, job);
                await write(snapshot, updated, ready, undefined, undefined, effectPrompt);
                check();
                if (job.type === 'edit' && stash() === originalDraft) keep(null);
                return true;
            } finally { busy = false; }
        }
        const manifest = directory.get(owner).manifest;
        const checks = manifest.checkConsumer && directory.list().filter(m =>
            m.stores.includes('progress') && m.shortcutTargets?.includes('check'));
        // A saved die roll is a new progress head. Keep the activation form
        // mounted only when that is the sole change on this candidate.
        async function refreshForChecks() {
            active();
            ensure(!busy && !ticket.readOnly, 'BUSY', '请在当前候选等待保存结束。');
            if (current()?.digest === snapshot.meta?.digest) return;
            const target = checks?.length === 1 && checks[0].id;
            ensure(target && shortcutEnabled?.(target), 'UNAVAILABLE', '请先启用检定应用。');
            const original = stash(), previousHead = positions().head, graph = snapshot.graph;
            const ready = () => {
                active();
                ensure(shortcutEnabled?.(target) && stash() === original, 'CONFLICT', conflict);
            };
            busy = true;
            try {
                const next = await verified(owner, ready);
                ready();
                let pos = locate(next.graph, ticket.tokens).head;
                const saved = content(graph, previousHead, owner, model);
                const updated = content(next.graph, pos, owner, model);
                ensure(pos > previousHead && JSON.stringify(saved) === JSON.stringify(updated) &&
                    graph.changes[previousHead]?.id === next.graph.changes[previousHead]?.id, 'CONFLICT', conflict);
                while (pos !== previousHead) {
                    const change = next.graph.changes[pos];
                    ensure(change?.action === 'edit' && change.owner === target && change.before >= previousHead &&
                        change.before < pos, 'CONFLICT', '除了检定还有其他进度变化，请重新打开后再核对。');
                    pos = change.before;
                }
                Object.assign(snapshot, next);
                return readView();
            } finally { busy = false; }
        }
        return { read: readView, keep, run, check, effectMode, verifySelection: ticket.assertActive, writable: !ticket.readOnly,
            ...(checks?.length === 1 && !ticket.readOnly && shortcutEnabled?.(checks[0].id) ? { refreshForChecks } : {}),
            floorRecords: manifest.showPrevious ? createFloorRecords({
                owner, scope, check, model, snapshot, storage, signal: viewSignal ?? signal,
            }) : undefined,
            async reload() {
                check();
                ensure(!busy, 'BUSY', '请等待上一次保存结束。');
                busy = true;
                try {
                    const latest = await verified(owner, check);
                    Object.assign(snapshot, latest);
                    return readView();
                } finally { busy = false; }
            },
            async branch(pin) {
                check();
                return startBranch({ scope, graph: snapshot.graph, models, pin, check, confirm, signal: viewSignal, drafts,
                    verify: async () => {
                        check();
                        ensure(await storage.rawProgress(scope.key, viewSignal) === snapshot.raw, 'CONFLICT', conflict);
                        check();
                    } });
            },
            checkpoints() { check(); return checkpoints(); },
            backups() { check(); return backups(); },
            async protect(action, options) {
                check();
                ensure(!ticket.readOnly && !busy, 'READ_ONLY', '请回到当前进度并等待保存结束。');
                busy = true;
                try {
                    const result = await protect(action, options, active, viewSignal);
                    if (result) Object.assign(snapshot, await read(owner, active));
                    check();
                    return result;
                } finally { busy = false; }
            },
            setCheckpoints(config) { check(); return setCheckpoints(config, check); },
            async restoreFile(file) {
                check();
                ensure(!ticket.readOnly, 'READ_ONLY', '请回到当前进度找回存档。');
                const message = await restore(file, active, viewSignal);
                if (message) Object.assign(snapshot, await read(owner, active));
                check();
                return message;
            },
            exportVersion(version) { check(); return history.exportVersion(snapshot.graph, version, scope.key, models); },
            exportPoint(pin) { check(); return history.exportPoint(snapshot.graph, pin, scope.key, models); },
            exportAll() {
                check();
                ensure(snapshot.meta, 'EMPTY', '本聊天尚无已保存的进度。');
                return { format: 'amin-app-content/1', progress: { index: structuredClone(snapshot.meta),
                    raw: snapshot.raw, uncertain: [...(scope.uncertain ?? [])] } };
            },
        };
    }

    // A floor and the desktop share a single draft bucket for the current
    // candidate. Do not let an asynchronous second mount overwrite its owner.
    // Historical comparisons and the history browser have no editable draft.
    const writers = new Map();
    function activate(owner, module, ctx) {
        ensure(typeof module.mountEditor === 'function', 'BAD_ENTRY', '应用缺少编辑器。');
        return { mount: async (root, options = {}) => {
            const controller = new AbortController();
            const detach = [connect(ctx.signal, controller), connect(options.viewSignal, controller)];
            const life = controller.signal;
            let release, unwatch, timer, retries = 0;
            const unsubscribe = ctx.capabilities?.subscribe?.(() => release?.resume?.());
            if (unsubscribe) detach.push(unsubscribe);
            const stop = () => {
                if (writers.get(owner) === life) writers.delete(owner);
                unwatch?.();
                clearTimeout(timer);
                release?.();
                release = null;
                for (const remove of detach) remove();
            };
            life.addEventListener('abort', stop, { once: true });
            const ask = settings => confirm({ ...settings, signal: life });
            // Preserve only the visible section across a same-window refresh.
            // Forms, selection tickets and authorization still belong to the new view.
            const pageMemory = new Map();
            async function show() {
                checkLive(life);
                clearTimeout(timer);
                unwatch?.();
                release?.();
                release = null;
                root.replaceChildren();
                try {
                    const view = await open(owner, ctx, { ...options, viewSignal: life });
                    checkLive(life);
                    if (view.writable && !options.historyOnly) {
                        ensure(!writers.has(owner) || writers.get(owner) === life,
                            'BUSY', '这份资料正在另一处编辑。请先关闭原面板，再在这里重试。');
                        writers.set(owner, life);
                    }
                    const batch = ctx.batch && {
                        open: request => ctx.batch.open({ ...request, floor: options.floor,
                            assertActive: view.check, refresh: show }),
                    };
                    const host = ctx.host && Object.freeze(Object.fromEntries(Object.entries(ctx.host).map(([key, fn]) =>
                        [key, typeof fn !== 'function' ? fn : (...args) => {
                            view.check();
                            if (key === 'generate') {
                                const opts = args[1] ?? {}, extra = opts.assertActive;
                                args[1] = { ...opts, assertActive() { view.check(); extra?.(); } };
                            }
                            if (key === 'recent' && options.floor) args[1] = Math.min(options.floor.index, args[1] ?? Infinity);
                            if (key === 'timeline' && options.floor) return fn(...args).filter(row => row.floor <= options.floor.index + 1);
                            return fn(...args);
                        }])));
                    const writable = view.writable && !options.historyOnly && options.historyVersion === undefined;
                    const refs = ctx.references && { ...ctx.references,
                        ...(writable ? journalLinks.bind(owner, view.check, life, options.floor) : {}),
                        ...(ctx.references.pickLocation ? {
                            canPickLocation: () => writable && ctx.references.canPickLocation(),
                            async pickLocation(opts) {
                                view.check();
                                ensure(writable, 'READ_ONLY', '请在当前候选选择地点。');
                                const task = new AbortController();
                                const detach = [connect(life, task), connect(opts?.signal, task)];
                                try {
                                    const result = await ctx.references.pickLocation({ signal: task.signal });
                                    view.check();
                                    return result && Object.freeze({ ...result, verify() {
                                        view.check();
                                        checkLive(opts?.signal);
                                        return result.verify();
                                    } });
                                } finally { for (const unbind of detach) unbind(); }
                            },
                        } : {}),
                        ...(ctx.references.pickNames ? { async pickNames(opts) {
                            view.check();
                            const task = new AbortController();
                            const detach = [connect(life, task), connect(opts?.signal, task)];
                            try {
                                const result = await ctx.references.pickNames({
                                    multiple: opts?.multiple, floor: options.floor, signal: task.signal,
                                });
                                view.check();
                                return result;
                            } finally { for (const unbind of detach) unbind(); }
                        } } : {}),
                        ...(ctx.references.people ? { people: opts => {
                            view.check(); return ctx.references.people({ ...opts, floor: options.floor });
                        } } : {}),
                        ...(ctx.references.resolve ? { resolve: (items, opts) => {
                            view.check(); return ctx.references.resolve(items, { ...opts, floor: options.floor });
                        } } : {}),
                        pick: opts => { view.check(); return ctx.references.pick({ ...opts, floor: options.floor }); } };
                    const picker = writable ? await bindSourcePicker(host) : undefined;
                    view.check();
                    if (options.linkTicket || options.shortcutTicket) {
                        ensure(writable && !options.floor && !(options.linkTicket && options.shortcutTicket),
                            'READ_ONLY', '请从当前候选重新打开。');
                    }
                    let origin;
                    if (options.journalOrigin) {
                        ensure(writable && !options.floor && !options.linkTicket && !options.shortcutTicket && !options.focusId,
                            'READ_ONLY', '请从当前档案返回。');
                        origin = journalLinks.takeOrigin(owner, options.journalOrigin, view);
                    }
                    const focus = options.linkTicket ? await journalLinks.take(owner, options.linkTicket, view.check) : null;
                    let shortcut;
                    if (options.shortcutTicket) {
                        shortcut = await shortcuts.take(owner, options.shortcutTicket);
                        view.check();
                    }
                    let panelRole = ['world', 'character'].includes(options.panelRole) ? options.panelRole : null;
                    const mountEditor = (editor, fields) => {
                        const startPanel = panelRole;
                        panelRole = null;
                        const first = shortcut?.();
                        shortcut = undefined;
                        const routes = !fields.readOnly && !options.historyOnly && options.historyVersion === undefined &&
                            shortcuts.bind(owner, view.check, life);
                        // Account definitions are available only to the live editor.
                        // Keep selection and editor lifetime checks through the IDB write.
                        const library = writable && !fields.readOnly && options.historyVersion === undefined &&
                            !options.historyOnly && ctx.sharedLibrary;
                        const live = () => { checkLive(life); checkLive(fields.signal); view.check(); };
                        const sharedLibrary = library && Object.freeze({
                            read: caller => library.read(caller ?? fields.signal, live),
                            write: (value, version, caller) => library.write(value, version, caller ?? fields.signal, live),
                        });
                        return module.mountEditor(editor, { ...fields, ...(routes ? { shortcuts: routes } : {}),
                            ...(sharedLibrary ? { sharedLibrary } : {}),
                            ...(writable && options.related ? { related: options.related } : {}),
                            ...(picker && !fields.readOnly ? { sourcePicker: picker } : {}),
                            ...(startPanel && !fields.focusId ? { panelRole: startPanel } : {}),
                            ...(origin && fields.focusId === origin ? { returningToRecord: true } : {}),
                            ...(first ? { shortcut: first } : {}) });
                    };
                    release = mountWorkspace(root, { view, mountEditor, pageMemory, focusId: focus ? focus() : origin ?? options.focusId,
                        historyVersion: options.historyVersion, historyOnly: options.historyOnly,
                        signal: life, confirm: ask, host, newId: uniqueId, name: name(owner),
                        reopen: () => { view.verifySelection(); return show(); },
                        preferences: ctx.preferences, references: refs, batch, floor: options.floor,
                        prompt: models.get(owner)?.reminders || models.get(owner)?.replacements ? ctx.prompt : null });
                    // Retrying a changed view must never redeem a one-shot route again.
                    options = { ...options, shortcutTicket: undefined, linkTicket: undefined,
                        journalOrigin: undefined, panelRole: undefined, focusId: undefined };
                    unwatch = scope.observeSelection?.(view.verifySelection);
                } catch (error) {
                    checkLive(life);
                    const remedy = error.code === 'AMBIGUOUS'
                        ? () => identify(scope, error.index, { signal: life, confirm: ask })
                        : error.code === 'COLD' ? async () => {
                            await hydrate(scope, options.floor?.index ?? Infinity, life);
                            return true;
                        } : null;
                    release = mountUnavailable(root, { error, remedy, retry: show, signal: life });
                    // A stopped swipe can announce its end before restoring the
                    // original message, with no following swipe event.
                    if (error.code === 'UNSETTLED' && retries++ < 8) {
                        timer = setTimeout(() => { if (!life.aborted) void show().catch(() => {}); }, 350);
                    }
                }
            }
            try { await show(); }
            catch (error) { controller.abort(); throw error; }
            const dispose = () => controller.abort();
            dispose.resume = options => release?.resume?.(options);
            return dispose;
        } };
    }
    async function restore(file, active = guard, caller = signal) {
        active();
        const ticket = selection(scope);
        const { restoreProgress } = await import('./restore.js');
        return restoreProgress({ file, ticket, scope, models, storage, current, name, guard: active, drafts,
            loadModels, write, confirm, signal: caller });
    }
    async function protect(action, options = {}, active = guard, caller = signal) {
        active();
        const ticket = selection(scope), meta = current(), index = backups();
        const { protectProgress } = await import('./vault.js');
        return protectProgress({ action, options, ticket, scope, models, storage, meta, current, name, index, backups,
            guard: active, drafts, loadModels, read, write, confirm, signal: caller });
    }
    async function turns(owners, active) {
        const ticket = selection(scope);
        const check = () => { guard(); active(); ticket.assertActive(); };
        const { turnIndex } = await import('./turns.js');
        check();
        const { graph, meta } = await verified(owners[0], check);
        const validate = () => { check(); assertMeta(meta); };
        return turnIndex({ graph, models, name, ticket, chat: scope.context().chat, owners, validate,
            async run(command, caller, verifyFloor) {
                const ready = () => { validate(); checkLive(caller); verifyFloor(); };
                ready();
                const view = await open(owners[0], { assertActive: verifyFloor, scratch: {}, signal },
                    { viewSignal: caller, beforeWrite: ready });
                ready();
                return view.run(command);
            },
        });
    }
    return { open, activate, clear, pick, inspect, material, restore, backups, protect, verify, turns };
}
