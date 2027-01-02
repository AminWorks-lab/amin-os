import { ensure } from '../core/guard.js';
import { readRenderedMessage } from './rendered.js';
import { floorSort } from '../ui/floor-order.js';
import { floorPanels, floorWindows } from '../ui/floor-windows.js';
import { quickChoices, quickPanel, quickPreferences } from '../ui/quick-actions.js';

// These labels accompany local audio history only. They never authorize a
// change or identify a saved progress record; the full live checks still run.
export function floorLabels(index, message) {
    const swipe = Number.isSafeInteger(message.swipe_id) && message.swipe_id >= 0 ? message.swipe_id : 0;
    const stamp = value => {
        if (value instanceof Date) return value.toJSON() || '';
        return typeof value === 'string' || Number.isFinite(value) ? String(value).slice(0, 80).trim() : '';
    };
    const sent = stamp(message.swipe_info?.[swipe]?.send_date) || stamp(message.send_date);
    const marker = message.swipe_info?.[swipe]?.extra?.aminCandidateV1 ?? message.extra?.aminCandidateV1;
    return { messageId: sent || String(index + 1),
        candidateId: typeof marker === 'string' && /^[a-f0-9-]{32,36}$/iu.test(marker) ? marker : swipe + 1 };
}

// A host may replace generation metadata in place without changing the
// rendered text or the selected swipe number. Compare only this row here.
function generationStamp(message) {
    const info = message.swipe_info?.[message.swipe_id ?? 0];
    return JSON.stringify([message.is_user, message.original_avatar, message.force_avatar, message.name,
        message.send_date, message.gen_started, message.gen_finished, message.extra?.aminCandidateV1,
        info?.send_date, info?.gen_started, info?.gen_finished, info?.extra?.aminCandidateV1,
        !!message.tt_swipe_cold].map(v=>v instanceof Date || ['number','string','boolean'].includes(typeof v) ? v : null));
}

export function floorLayout(entries, prefs = {}) {
    const pins = new Set(Array.isArray(prefs?.pins) ? prefs.pins : []);
    const order = new Map((Array.isArray(prefs?.order) ? prefs.order : []).map((id, i) => [id, i]));
    const apps = entries.filter(m => m.enabled && m.compatible && m.floorVisible && m.surfaces.includes('floor'));
    const manual = new Map((Array.isArray(prefs?.floorOrder) ? prefs.floorOrder : []).map((id,i)=>[id,i]));
    apps.sort((a,b) => (manual.get(a.id) ?? Infinity) - (manual.get(b.id) ?? Infinity) ||
        Number(pins.has(b.id)) - Number(pins.has(a.id)) ||
        (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
    const limit = [2,3,4,6,99].includes(prefs?.floorCount) ? prefs.floorCount : 4;
    const align = ['start','center','end'].includes(prefs?.floorAlign) ? prefs.floorAlign : 'start';
    return { apps, limit, align, latest: prefs?.latestOnly === true };
}

// Only attach to floors handed to us in TT's managed surface. Plain ST instead
// reconciles the visible DOM rows on mutations, including virtual row recycling.
export function createFloors(document, surface, openApp, onError, services = {}) {
    const view = document.defaultView;
    const managed = surface?.isManagedOwnershipRequired?.() === true;
    const owned = new Set(), controls = new Map(), previous = new WeakMap();
    const pendingRender = new Map();
    const originalRows = new WeakMap();
    const switching = new Map();
    let active, frame, disposed, observer;
    function singleOwner(id) {
        for (const {windows} of controls.values()) if (windows.single(id)) return windows;
    }
    function getSingle(id) { return singleOwner(id)?.single(id); }
    function closeSingle(id, expected) {
        const owner=singleOwner(id);
        if (expected && owner?.single(id)!==expected) return false;
        switching.get(id)?.abort();
        if (!owner) return false;
        if (expected) expected.check();
        owner.close(owner.single(id));
        return true;
    }
    function drop(element) {
        pendingRender.get(element)?.disconnect();
        pendingRender.delete(element);
        const info=controls.get(element);
        controls.delete(element);
        info?.dispose();
        info?.node.remove();
    }
    function schedule() {
        if (!active || disposed || frame) return;
        frame = view.requestAnimationFrame(() => { frame = null; refresh(); });
    }
    const registration = managed && surface.registerParticipant({
        id: 'amin-platform/apps', protocolVersion: surface.protocolVersion,
        didMount({ element }) {
            if (disposed) return;
            owned.add(element);
            schedule();
            // Removing the tail can promote another mounted row without a chat event.
            return () => { owned.delete(element); drop(element); schedule(); };
        },
    });
    function summaryLabel(bound,index) {
        const label=services.openSummary && services.summary?.({index,scope:bound.scope});
        return label===true ? '本楼变更' : typeof label==='string' ? label : '';
    }
    function attach(element, index, message, last) {
        const bound = active;
        const area = element.querySelector('.mes_text');
        if (!area || message.is_system || (!bound.apps.length && !summaryLabel(bound,index))) return;
        const body = message.mes, swipe = message.swipe_id, stamp = generationStamp(message);
        const before = previous.get(element);
        function firstLeaf() {
            let leaf=area.firstChild;
            while (leaf?.firstChild) leaf=leaf.firstChild;
            return leaf;
        }
        // The host can publish a new candidate before updating the same DOM row.
        // Compare source with source and rendered DOM with rendered DOM. Filters
        // can make two different candidates render to exactly the same text.
        if (before && (before.key!==bound.scope.key || before.index!==index ||
            before.body!==body || before.swipe!==(swipe ?? 0)) &&
            before.area===area && before.first===area.firstChild &&
            before.leaf===firstLeaf() && before.rendered===area.textContent) {
            // Managed rows can be patched in place without another mount event.
            if (view.MutationObserver && !pendingRender.has(element)) {
                const watcher=new view.MutationObserver(schedule);
                watcher.observe(element,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['mesid']});
                pendingRender.set(element,watcher);
            }
            return;
        }
        pendingRender.get(element)?.disconnect();
        pendingRender.delete(element);
        function rememberRender() {
            previous.set(element,{key:bound.scope.key,index,body,swipe:swipe ?? 0,
                area,first:area.firstChild,leaf:firstLeaf(),rendered:area.textContent});
        }
        rememberRender();
        const node = document.createElement('div');
        node.className = 'amin-platform-actions';
        node.dataset.align = bound.align;
        node.setAttribute('role', 'group');
        node.setAttribute('aria-label', '第 ' + (index + 1) + ' 楼应用');
        let problem;
        function showProblem(error) {
            if (bound!==active || !node.isConnected) return;
            if (!inline()) return onError(error);
            problem??=document.createElement('div');
            problem.className='amin-floor-result';
            problem.setAttribute('role','alert');
            problem.textContent=error.message || '面板打开失败，请重新打开。';
            problem.hidden=false;
            if (!node.contains(problem)) node.append(problem);
        }
        function validate() {
            const ctx = bound.scope.context();
            const current=bound === active && controls.get(element)?.node === node && element.isConnected &&
                node.isConnected && element.getAttribute('mesid') === String(index) && ctx.chat[index] === message &&
                message.mes === body && message.swipe_id === swipe && generationStamp(message) === stamp &&
                area === element.querySelector('.mes_text');
            if (!current && bound===active) schedule();
            ensure(current,'EXPIRED', '这条消息已经变化，请从当前楼层重新打开。');
        }
        function readFloor() {
            validate();
            if (problem) problem.hidden=true;
            const text = readRenderedMessage(element);
            ensure(text, 'EMPTY', '本楼没有可见正文。');
            rememberRender();
            function assertActive() {
                validate();
                ensure(readRenderedMessage(element) === text, 'EXPIRED', '本楼可见内容已变化，请重新打开。');
            }
            // Resolve only when an editor needs a stable in-memory draft.
            // No progress lookup, candidate hydration or history disclosure.
            async function draftIdentity() {
                const [{ selection }, { sha256HexSync }] = await Promise.all([
                    import('./selection.js'), import('../services/progress/digest.js'),
                ]);
                assertActive();
                let ticket;
                try { ticket = selection(bound.scope,{ index, assertActive }); }
                catch (error) {
                    if (['AMBIGUOUS','COLD','UNSETTLED','UNCONFIRMED','GENERATING'].includes(error.code))
                        return null;
                    throw error;
                }
                const info = message.swipe_info?.[swipe ?? 0] ?? message;
                const end = info.gen_finished;
                const key = sha256HexSync(JSON.stringify([bound.scope.key, ticket.key,
                    end instanceof Date || Number.isFinite(end) || typeof end === 'string' ? end : null]));
                // Replacing a whole unmarked row can leave every recorded field
                // identical. Don't infer that the replacement owns its draft.
                if (typeof floorLabels(index,message).candidateId !== 'string') {
                    const load = bound.scope.chatLoad ?? bound.scope.context().chat;
                    if (!originalRows.has(load)) originalRows.set(load,new Map());
                    const known = originalRows.get(load);
                    if (!known.has(key)) known.set(key,new WeakSet([message]));
                    else if (!known.get(key).has(message)) return null;
                }
                return { key, assertActive: ticket.assertActive };
            }
            return { index, text, latest: index === latestIndex(bound.scope.context().chat),
                ...floorLabels(index, message), assertActive, draftIdentity };
        }
        const buttons=new Map();
        function reflect(id,expanded) {
            buttons.get(id)?.setAttribute('aria-expanded',String(expanded));
        }
        const windows=floorWindows(node,services,reflect,openApp,showProblem,()=>{
            if (bound.latest && !info.latest) schedule();
        },bound.panels);
        const inline=()=>bound.prefs.floorWindows!==false && !!services.session && !!services.styleURL;
        function bindToggle(button,id) {
            buttons.set(id,button);
            reflect(id,windows.expanded(id));
        }
        async function openSingle(app,floor,checkLatest) {
            const {id}=app;
            const pending=switching.get(id);
            if (pending) {
                if (!checkLatest && pending.owner===windows) {
                    pending.abort();
                    windows.cancelPending(id);
                }
                return;
            }
            if (windows.single(id)) return windows.open(app,floor,bound.prefs,checkLatest);
            const order=bound.panels.next();
            const controller=new AbortController();
            controller.owner=windows;
            switching.set(id,controller);
            try {
                const owner=singleOwner(id), previous=owner?.single(id);
                if (previous && !await services.confirm?.({
                    title:'在这一楼打开「'+app.name+'」？',
                    description:'切换会关闭另一楼的同一应用，未保存的勾选和编辑可能丢失。',
                    accept:'切换到这里',signal:controller.signal,
                })) return;
                const valid=()=>!controller.signal.aborted && bound.panels.accepts(order) && inline() && bound.apps.some(a=>a.id===id &&
                    (a.floor.single || a.stores?.includes('progress') && index===latestIndex(bound.scope.context().chat)));
                function recheck() {
                    if (checkLatest) checkLatest();
                    else floor.assertActive();
                    ensure(valid(), 'EXPIRED', '楼层已变化，请从当前消息重新打开。');
                }
                if (!valid()) return;
                recheck();
                if (services.beforeSingle && await services.beforeSingle(id,controller.signal,recheck)===false) return;
                if (!valid()) return;
                recheck();
                // Keep the old window until the replacement actually mounts.
                return await windows.open(app,floor,bound.prefs,checkLatest,order,()=>{
                    ensure(!controller.signal.aborted,'EXPIRED','此次窗口切换已取消。');
                    if (previous && owner.single(id)===previous) owner.close(previous);
                });
            } finally {switching.delete(id);}
        }
        function openInline(app,floor,checkLatest) {
            if (app.floor.single || floor.latest && app.stores?.includes('progress')) return openSingle(app,floor,checkLatest);
            return windows.open(app,floor,bound.prefs,checkLatest);
        }
        async function locateApp(app,floor,check) {
            ensure(inline(),'UNAVAILABLE','本聊天当前使用主窗模式，请先开启在消息内展开面板。');
            render(true);
            check();
            const record=await openInline(app,floor,check);
            if (!record) return false;
            check();
            if (bound.apps.findIndex(item=>item.id===app.id)>=bound.limit) reveal(true);
            return record.locate();
        }
        let sorter, detachQuick, more, overflow;
        const info={ node,index,message,body,swipe,generation:stamp,area,readFloor,render,windows,locateApp,latest:last,dispose(){
            for (const pending of switching.values()) if (pending.owner===windows) pending.abort();
            detachQuick?.();sorter?.dispose();windows.dispose();
        }};
        function makeButton(app) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = app.floor.label;
            button.dataset.aminApp = app.id;
            button.setAttribute('aria-label', '第 ' + (index + 1) + ' 楼 · ' + app.floor.label);
            if (inline()) bindToggle(button,app.id);
            button.onclick = async () => {
                try {
                    if (!node.contains(button)) return;
                    const floor=readFloor();
                    if (app.stores?.includes('progress')) {
                        const latest=index===latestIndex(bound.scope.context().chat);
                        if (info.latest!==latest) render(latest);
                    }
                    if (!inline()) await openApp(app.id,{action:app.floor.action,floor});
                    else await openInline(app,floor);
                } catch (error) { showProblem(error); }
            };
            sorter?.bind(button,app.id);
            return button;
        }
        function reveal(show) {
            if (!overflow) return;
            if (show && !overflow.childElementCount) {
                for (const app of bound.apps.slice(bound.limit)) overflow.append(makeButton(app));
                sorter?.controls(overflow);
            }
            if (!show) sorter?.cancel();
            overflow.hidden = !show;
            more.setAttribute('aria-expanded', String(show));
            more.textContent = show ? '收起' : '更多 · ' + (bound.apps.length - bound.limit);
        }
        let summaryButton, summaryAnchor;
        function updateSummary(summary) {
            if (!summary) {
                summaryButton?.remove();
                summaryButton=null;
                buttons.delete('summary');
                return;
            }
            if (!summaryButton) {
                const session=services.session?.();
                const button=summaryButton=document.createElement('button');
                button.type='button';button.dataset.testid='floor-summary';
                if (inline() && session?.turnSummaries) bindToggle(button,'summary');
                button.onclick=async()=>{
                    try {
                        if (!node.contains(button)) return;
                        const floor=readFloor();
                        if (inline() && session?.turnSummaries) await windows.open({id:'summary',name:'本楼变更'},floor,bound.prefs);
                        else await services.openSummary(floor);
                    }
                    catch (error) {showProblem(error);}
                };
                if (summaryAnchor) summaryAnchor.after(button);
                else node.append(button);
            }
            summaryButton.title=summaryButton.textContent=summary;
        }
        function render(isLast) {
            const summary=summaryLabel(bound,index);
            const stamp=JSON.stringify([bound.signature,isLast]);
            const version=services.summaryVersion?.();
            const changedRole=info.latest!==isLast;
            const summaryChanged=info.summary!==summary;
            if (summary && (changedRole || info.version!==version || summaryChanged)) windows.refreshSummary();
            info.version=version;
            info.summary=summary;
            // The async history scan can finish between pointerdown and click.
            // Keep other buttons, focus, expanded tools and in-flight actions alive.
            if (info.stamp===stamp) {
                if (summaryChanged) {
                    windows.sync(bound.apps,bound.prefs,isLast && bound.history,summary);
                    updateSummary(summary);
                    node.hidden=!node.childElementCount;
                }
                return;
            }
            info.stamp=stamp;
            detachQuick?.();sorter?.dispose();
            // A progress editor captures its read-only role at mount. Keep independent
            // tools and their drafts alive, but reopen progress from a fresh selection.
            info.latest=isLast;
            const retained=changedRole ? bound.apps.filter(app=>!app.stores?.includes('progress')) : bound.apps;
            windows.sync(retained,bound.prefs,isLast && bound.history,summary);
            buttons.clear();
            node.replaceChildren();
            node.dataset.align=bound.align;
            node.dataset.latest=String(isLast);
            node.onkeydown=null;
            more=overflow=null;
            const session=services.session?.();
            if (session?.setAppearance && bound.apps.length>1) {
                sorter=floorSort(node,{
                    order:bound.apps.map(app=>app.id),reveal:()=>reveal(true),report:showProblem,
                    async save(order,source) {
                        validate();
                        const prefs=session.appearance();
                        await session.setAppearance({...prefs,floorOrder:order});
                        if (active!==bound || !node.isConnected) return;
                        refresh();
                        if (order.indexOf(source)>=bound.limit) reveal(true);
                        [...node.querySelectorAll('button[data-amin-app]')].find(b=>b.dataset.aminApp===source)?.focus();
                    },
                });
            } else sorter=null;
            for (const app of bound.apps.slice(0, bound.limit)) node.append(makeButton(app));
            if (bound.apps.length > bound.limit) {
                more = document.createElement('button');
                const rest = overflow = document.createElement('div');
                more.type = 'button';
                more.className = 'amin-platform-more';
                rest.className = 'amin-platform-overflow';
                more.onclick = () => reveal(rest.hidden);
                reveal(false);
                node.append(more, rest);
            } else sorter?.controls(node);
            node.onkeydown=event=>{
                if (event.key!=='Escape') return;
                if (sorter?.cancel()) event.stopPropagation();
                else if (overflow && !overflow.hidden) {
                    event.stopPropagation();
                    reveal(false);
                    more.focus();
                }
            };
            summaryButton=null;
            summaryAnchor=node.lastElementChild;
            updateSummary(summary);
            if (isLast && bound.history) {
                const button=document.createElement('button');
                button.type='button';button.dataset.testid='floor-history';
                button.textContent='存档与历史';
                if (inline() && session?.mountHistory) bindToggle(button,'history');
                button.onclick=async()=>{
                    try {
                        if (!node.contains(button)) return;
                        const floor=readFloor();
                        const assertActive=()=>{
                            floor.assertActive();
                            ensure(bound.history && index===latestIndex(bound.scope.context().chat),
                                'EXPIRED','最新楼层或存档入口已改变，请重新打开。');
                        };
                        assertActive();
                        if (inline() && session?.mountHistory) {
                            await windows.open({id:'history',name:'存档与历史'},{...floor,assertActive},bound.prefs);
                        } else await services.openHistory({...floor,assertActive});
                    } catch (error) {showProblem(error);}
                };
                node.append(button);
            }
            if (isLast && bound.quick.length) detachQuick=quickPanel(node,session,bound.quick,()=>{
                validate();
                ensure(index===latestIndex(bound.scope.context().chat),'EXPIRED','最新楼层已变化，请重新打开。');
                return readFloor();
            });
            windows.updateBatch();
            node.hidden=!node.childElementCount;
        }
        controls.set(element,info);
        render(last);
        (element.querySelector('.mes_block') || element).append(node);
    }
    function latestIndex(chat) {
        let index = chat.length - 1;
        while (index >= 0 && (!chat[index] || chat[index].is_system)) index--;
        return index;
    }
    function latestTarget(id) {
        const bound = active;
        const app=bound?.apps.find(app=>app.id===id);
        ensure(app, 'UNAVAILABLE', '请先在应用中心打开该应用的楼层入口。');
        const index = latestIndex(bound.scope.context().chat);
        const source = [...controls.values()].find(row => row.index === index && row.node.isConnected);
        ensure(source, 'MISSING', '最新楼层尚未显示，请先滚动到聊天末尾。');
        const floor = source.readFloor();
        function check() {
            floor.assertActive();
            ensure(index === latestIndex(bound.scope.context().chat), 'EXPIRED', '最新楼层已改变，请重新打开。');
            ensure(bound.apps.some(item=>item.id===id),'UNAVAILABLE','该应用的楼层入口已关闭。');
        }
        return {app,source,floor,check};
    }
    function latest(id) {
        const {floor,check}=latestTarget(id);
        return {...floor,assertActive:check};
    }
    async function openLatest(id) {
        const {app,source,floor,check}=latestTarget(id);
        return source.locateApp(app,floor,()=>{
            check();
            ensure(active.prefs.floorWindows!==false,'UNAVAILABLE','已改用主窗模式。');
        });
    }
    function refresh() {
        if (!active || disposed) return;
        let chat;
        try { chat = active.scope.context().chat; } catch { return; }
        const latest = latestIndex(chat);
        const elements = managed ? owned : document.querySelectorAll('#chat .mes[mesid]');
        for (const element of pendingRender.keys()) if (!element.isConnected) drop(element);
        for (const [element, info] of controls) {
            if ((active.latest && info.index !== latest && !info.windows.size) || !element.isConnected || !info.node.isConnected || info.message !== chat[info.index] ||
                info.index !== Number(element.getAttribute('mesid')) || info.body !== info.message.mes ||
                info.swipe !== info.message.swipe_id || info.generation !== generationStamp(info.message) ||
                info.area !== element.querySelector('.mes_text') ||
                info.message.is_system || (!active.apps.length && !summaryLabel(active,info.index))) drop(element);
            else info.render(info.index===latest);
        }
        for (const element of elements) {
            const raw = element.getAttribute('mesid');
            if (!element.isConnected || controls.has(element) || !/^(0|[1-9][0-9]*)$/.test(raw)) continue;
            const index = Number(raw);
            if (chat[index] && (!active.latest || index === latest)) attach(element, index, chat[index],index===latest);
        }
    }
    function reset(scope, entries = [], prefs) {
        const layout = floorLayout(entries, prefs);
        prefs=prefs??{};
        const quick=quickChoices(layout.apps,quickPreferences(prefs.quickActions),true);
        layout.history=typeof services.openHistory==='function' && prefs.floorSaves!==false &&
            layout.apps.some(app=>app.stores?.includes('progress'));
        const signature=JSON.stringify([layout.apps.map(m=>[m.id,!!m.floor.single]),layout.history,layout.limit,layout.align,layout.latest,
            quick.map(a=>a.id),prefs.floorWindows,prefs.floorPanelMode,prefs.theme,prefs.zoom,prefs.overrides]);
        const visible=layout.apps.length || services.summary && services.openSummary && entries.some(e=>e.enabled && e.compatible);
        if (active && scope===active.scope && visible) {
            Object.assign(active,layout,{prefs,signature,quick});
            active.panels.configure(prefs);
            schedule();return;
        }
        observer?.disconnect();
        for (const element of pendingRender.keys()) drop(element);
        for (const element of controls.keys()) drop(element);
        active = scope && visible ?
            { scope, ...layout, signature,prefs,quick,panels:floorPanels(prefs) } : null;
        if (!active) return;
        if (!managed) {
            observer ??= new view.MutationObserver(changes => {
                if (changes.some(change => change.type === 'attributes' ||
                    [...change.addedNodes, ...change.removedNodes].some(node =>
                        !node.classList?.contains('amin-platform-actions') &&
                        (change.target.closest?.('#chat') || node.id === 'chat' || node.querySelector?.('#chat'))))) schedule();
            });
            observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['mesid'] });
        }
        schedule();
    }
    return { reset, latest, openLatest, closeSingle, getSingle, hasSingle:id=>!!singleOwner(id), dispose() {
        disposed = true;
        reset(null);
        owned.clear();
        if (frame) view.cancelAnimationFrame(frame);
        if (typeof registration === 'function') registration();
        else registration?.dispose?.();
    } };
}
