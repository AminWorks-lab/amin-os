import { ensure } from '../core/guard.js';
import { readRenderedMessage } from './rendered.js';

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

export function floorLayout(entries, prefs = {}) {
    const pins = new Set(Array.isArray(prefs?.pins) ? prefs.pins : []);
    const order = new Map((Array.isArray(prefs?.order) ? prefs.order : []).map((id, i) => [id, i]));
    const apps = entries.filter(m => m.enabled && m.compatible && m.floorVisible && m.surfaces.includes('floor'));
    apps.sort((a,b) => Number(pins.has(b.id)) - Number(pins.has(a.id)) ||
        (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
    const limit = [2,3,4,6,99].includes(prefs?.floorCount) ? prefs.floorCount : 4;
    const align = ['start','center','end'].includes(prefs?.floorAlign) ? prefs.floorAlign : 'start';
    return { apps, limit, align, latest: prefs?.latestOnly === true };
}

// Only attach to floors handed to us in TT's managed surface. Plain ST instead
// reconciles the visible DOM rows on mutations, including virtual row recycling.
export function createFloors(document, surface, openApp, onError) {
    const view = document.defaultView;
    const managed = surface?.isManagedOwnershipRequired?.() === true;
    const owned = new Set(), controls = new Map(), previous = new WeakMap();
    let active, frame, disposed, observer;
    function drop(element) {
        controls.get(element)?.node.remove();
        controls.delete(element);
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
    function attach(element, index, message) {
        const bound = active;
        const area = element.querySelector('.mes_text');
        if (!area || message.is_system) return;
        const before = previous.get(element);
        // A context may already have changed while the old DOM is still visible.
        if (before && before.key !== bound.scope.key && before.area === area &&
            before.first === area.firstChild && before.raw === area.textContent) return;
        previous.set(element, { key: bound.scope.key, area, first: area.firstChild, raw: area.textContent });
        const body = message.mes, swipe = message.swipe_id;
        const node = document.createElement('div');
        node.className = 'amin-platform-actions';
        node.dataset.align = bound.align;
        node.setAttribute('role', 'group');
        node.setAttribute('aria-label', '第 ' + (index + 1) + ' 楼应用');
        function validate() {
            const ctx = bound.scope.context();
            ensure(bound === active && controls.get(element)?.node === node && element.isConnected &&
                node.isConnected && element.getAttribute('mesid') === String(index) && ctx.chat[index] === message &&
                message.mes === body && message.swipe_id === swipe && area === element.querySelector('.mes_text'),
                'EXPIRED', '这条消息已经变化，请从当前楼层重新打开。');
        }
        function readFloor() {
            validate();
            const text = readRenderedMessage(element);
            ensure(text, 'EMPTY', '本楼没有可见正文。');
            return { index, text, ...floorLabels(index, message), assertActive() {
                validate();
                ensure(readRenderedMessage(element) === text, 'EXPIRED', '本楼可见内容已变化，请重新打开。');
            } };
        }
        function makeButton(app) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = app.floor.label;
            button.dataset.aminApp = app.id;
            button.setAttribute('aria-label', '第 ' + (index + 1) + ' 楼 · ' + app.floor.label);
            button.onclick = () => {
                try {
                    Promise.resolve(openApp(app.id, { action: app.floor.action, floor: readFloor() }))
                        .catch(error => { if (bound === active) onError(error); });
                } catch (error) { onError(error); }
            };
            return button;
        }
        for (const app of bound.apps.slice(0, bound.limit)) node.append(makeButton(app));
        if (bound.apps.length > bound.limit) {
            const more = document.createElement('button'), rest = document.createElement('div');
            more.type = 'button';
            more.className = 'amin-platform-more';
            rest.className = 'amin-platform-overflow';
            function reveal(show) {
                if (show && !rest.childElementCount) {
                    for (const app of bound.apps.slice(bound.limit)) rest.append(makeButton(app));
                }
                rest.hidden = !show;
                more.setAttribute('aria-expanded', String(show));
                more.textContent = show ? '收起' : '更多 · ' + (bound.apps.length - bound.limit);
            }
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
        controls.set(element, { node, index, message, body, swipe, area, readFloor });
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
        const latest = active.latest ? latestIndex(chat) : -1;
        const elements = managed ? owned : document.querySelectorAll('#chat .mes[mesid]');
        for (const [element, info] of controls) {
            if ((active.latest && info.index !== latest) || !element.isConnected || !info.node.isConnected || info.message !== chat[info.index] ||
                info.index !== Number(element.getAttribute('mesid')) || info.body !== info.message.mes ||
                info.swipe !== info.message.swipe_id || info.area !== element.querySelector('.mes_text')) drop(element);
        }
        for (const element of elements) {
            const raw = element.getAttribute('mesid');
            if (!element.isConnected || controls.has(element) || !/^(0|[1-9][0-9]*)$/.test(raw)) continue;
            const index = Number(raw);
            if (chat[index] && (!active.latest || index === latest)) attach(element, index, chat[index]);
        }
    }
    function reset(scope, entries = [], prefs) {
        const layout = floorLayout(entries, prefs);
        const signature = JSON.stringify([layout.apps.map(m => m.id), layout.limit, layout.align, layout.latest]);
        if (active && scope === active.scope && active.signature === signature) return;
        observer?.disconnect();
        for (const element of controls.keys()) drop(element);
        active = layout.apps.length ? { scope, ...layout, signature } : null;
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
