import { ensure } from '../core/guard.js';
import { readRenderedMessage } from './rendered.js';
import { floorSort } from '../ui/floor-order.js';
import { floorWindows } from '../ui/floor-windows.js';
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
    const originalRows = new WeakMap();
    let active, frame, disposed, observer;
    function drop(element) {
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
            previous.delete(element);
            schedule();
            return () => { owned.delete(element); drop(element); };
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
        const before = previous.get(element);
        // A context may already have changed while the old DOM is still visible.
        if (before && before.key !== bound.scope.key && before.area === area &&
            before.first === area.firstChild && before.raw === area.textContent) return;
        previous.set(element, { key: bound.scope.key, area, first: area.firstChild, raw: area.textContent });
        const body = message.mes, swipe = message.swipe_id, stamp = generationStamp(message);
        const node = document.createElement('div');
        node.className = 'amin-platform-actions';
        node.dataset.align = bound.align;
        node.setAttribute('role', 'group');
        node.setAttribute('aria-label', '第 ' + (index + 1) + ' 楼应用');
        function validate() {
            const ctx = bound.scope.context();
            ensure(bound === active && controls.get(element)?.node === node && element.isConnected &&
                node.isConnected && element.getAttribute('mesid') === String(index) && ctx.chat[index] === message &&
                message.mes === body && message.swipe_id === swipe && generationStamp(message) === stamp &&
                area === element.querySelector('.mes_text'),
                'EXPIRED', '这条消息已经变化，请从当前楼层重新打开。');
        }
        function readFloor() {
            validate();
            const text = readRenderedMessage(element);
            ensure(text, 'EMPTY', '本楼没有可见正文。');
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
            return { index, text, ...floorLabels(index, message), assertActive, draftIdentity };
        }
        const windows=floorWindows(node,services);
        let sorter, detachQuick, more, overflow;
        const info={ node,index,message,body,swipe,generation:stamp,area,readFloor,render,dispose(){
            detachQuick?.();sorter?.dispose();windows.dispose();
        }};
        function makeButton(app) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = app.floor.label;
            button.dataset.aminApp = app.id;
            button.setAttribute('aria-label', '第 ' + (index + 1) + ' 楼 · ' + app.floor.label);
            button.onclick = () => {
                try {
                    if (!node.contains(button)) return;
                    const floor=readFloor();
                    Promise.resolve(!app.floor.single && bound.prefs.floorWindows && services.session && services.styleURL
                        ? windows.open(app,floor,bound.prefs)
                        : openApp(app.id, { action: app.floor.action, floor }))
                        .catch(error => { if (bound === active) onError(error); });
                } catch (error) { onError(error); }
            };
            sorter?.bind(button,app.id);
            return button;
        }
        function reveal(show) {
            if (!overflow) return;
            if (show && !overflow.childElementCount) {
                for (const app of bound.apps.slice(bound.limit)) overflow.append(makeButton(app));
            }
            overflow.hidden = !show;
            more.setAttribute('aria-expanded', String(show));
            more.textContent = show ? '收起' : '更多 · ' + (bound.apps.length - bound.limit);
        }
        function render(isLast) {
            const summary=summaryLabel(bound,index);
            const stamp=JSON.stringify([bound.signature,isLast,summary]);
            if (info.stamp===stamp) return;
            info.stamp=stamp;
            detachQuick?.();sorter?.dispose();
            windows.sync(bound.apps.filter(app=>!app.floor.single),bound.prefs);
            node.replaceChildren();
            node.dataset.align=bound.align;
            node.dataset.latest=String(isLast);
            node.onkeydown=null;
            more=overflow=null;
            const session=services.session?.();
            if (session?.setAppearance && bound.apps.length>1) {
                sorter=floorSort(node,{
                    order:bound.apps.map(app=>app.id),reveal:()=>reveal(true),report:onError,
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
                node.onkeydown = event => {
                    if (event.key === 'Escape' && !rest.hidden) {
                        event.stopPropagation();
                        reveal(false);
                        more.focus();
                    }
                };
                reveal(false);
                node.append(more, rest);
            }
            if (summary) {
                const button=document.createElement('button');
                button.type='button';button.dataset.testid='floor-summary';
                button.title=button.textContent=summary;
                button.onclick=async()=>{
                    try {await services.openSummary(readFloor());}
                    catch (error) {if (bound===active) onError(error);}
                };
                node.append(button);
            }
            if (isLast && bound.history) {
                const button=document.createElement('button');
                button.type='button';button.dataset.testid='floor-history';
                button.textContent='存档与历史';
                button.onclick=async()=>{
                    try {
                        const floor=readFloor();
                        const assertActive=()=>{
                            floor.assertActive();
                            ensure(bound.history && index===latestIndex(bound.scope.context().chat),
                                'EXPIRED','最新楼层或存档入口已改变，请重新打开。');
                        };
                        assertActive();
                        await services.openHistory({...floor,assertActive});
                    } catch (error) {if (bound===active) onError(error);}
                };
                node.append(button);
            }
            if (isLast && bound.quick.length) detachQuick=quickPanel(node,session,bound.quick,()=>{
                validate();
                ensure(index===latestIndex(bound.scope.context().chat),'EXPIRED','最新楼层已变化，请重新打开。');
                return readFloor();
            });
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
    function latest(id) {
        const bound = active;
        ensure(bound?.apps.some(app => app.id === id), 'UNAVAILABLE', '请先在应用中心打开该应用的楼层入口。');
        const index = latestIndex(bound.scope.context().chat);
        const source = [...controls.values()].find(row => row.index === index && row.node.isConnected);
        ensure(source, 'MISSING', '最新楼层尚未显示，请先滚动到聊天末尾。');
        const floor = source.readFloor();
        return { ...floor, assertActive() {
            floor.assertActive();
            ensure(index === latestIndex(bound.scope.context().chat), 'EXPIRED', '最新楼层已改变，请重新打开。');
        } };
    }
    function refresh() {
        if (!active || disposed) return;
        let chat;
        try { chat = active.scope.context().chat; } catch { return; }
        const latest = latestIndex(chat);
        const elements = managed ? owned : document.querySelectorAll('#chat .mes[mesid]');
        for (const [element, info] of controls) {
            if ((active.latest && info.index !== latest) || !element.isConnected || !info.node.isConnected || info.message !== chat[info.index] ||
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
            quick.map(a=>a.id),prefs.floorWindows,prefs.theme,prefs.zoom,prefs.overrides]);
        const visible=layout.apps.length || services.summary && services.openSummary && entries.some(e=>e.enabled && e.compatible);
        if (active && scope===active.scope && visible) {
            Object.assign(active,layout,{prefs,signature,quick});
            schedule();return;
        }
        observer?.disconnect();
        for (const element of controls.keys()) drop(element);
        active = scope && visible ?
            { scope, ...layout, signature,prefs,quick } : null;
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
    return { reset, latest, dispose() {
        disposed = true;
        reset(null);
        owned.clear();
        if (frame) view.cancelAnimationFrame(frame);
        if (typeof registration === 'function') registration();
        else registration?.dispose?.();
    } };
}
