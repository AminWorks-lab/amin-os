import { mountLinkChoices } from './journal-links.js';

// Requests cannot outlive their source. Use textContent for all prompts, including
// host names and model input, and never close the next request from an old callback.
export function createDialog(root, document) {
    const modal = document.createElement('dialog');
    modal.className = 'decision';
    modal.setAttribute('aria-labelledby', 'amin-decision-title');
    root.append(modal);
    let cancel;
    function confirm({ title, description, preview, detail, choices, single, linkChoices, accept = '确定', alternate, signal, dangerous = false }) {
        if (signal?.aborted || cancel) return Promise.resolve(false);
        const make = (tag, text, kind) => {
            const item = document.createElement(tag);
            item.textContent = text;
            if (kind) item.className = kind;
            return item;
        };
        const heading = make('h2', title);
        heading.id = 'amin-decision-title';
        modal.replaceChildren(heading, make('p', description));
        if (preview != null) {
            const content = make('pre', preview);
            content.dataset.testid = 'consent-preview';
            modal.append(content);
        }
        if (detail) {
            const section = make('details', '');
            section.dataset.testid = 'consent-detail';
            section.append(make('summary', '核对完整内容'));
            section.ontoggle = () => {
                if (section.open && section.childElementCount === 1) section.append(make('pre', detail));
            };
            modal.append(section);
        }
        const cancelButton = make('button', '取消');
        const ok = make('button', accept, dangerous ? 'danger' : 'primary');
        const picked = new Set();
        if (choices && linkChoices && !single) {
            mountLinkChoices({ make, modal, choices, picked, ok, accept });
        } else if (choices) {
            const list = make('div', '', 'reference-list');
            list.dataset.testid = 'consent-choices';
            ok.disabled = true;
            for (const [index, item] of choices.entries()) {
                const label = make('label', '', 'reference-option');
                const input = make('input', '');
                input.type = single ? 'radio' : 'checkbox';
                if (single) input.name = 'amin-restoration';
                input.dataset.testid = 'consent-choice-' + index;
                input.onchange = () => {
                    if (single) picked.clear();
                    if (input.checked) picked.add(index);
                    else picked.delete(index);
                    ok.disabled = !picked.size;
                    ok.textContent = accept + (picked.size && !single ? ' · ' + picked.size + ' 项' : '');
                };
                const copy = make('span', '');
                copy.append(make('strong', item.title), make('span', item.text));
                label.append(input, copy);
                list.append(label);
            }
            modal.append(list);
        }
        cancelButton.type = ok.type = 'button';
        cancelButton.dataset.testid = 'consent-cancel';
        ok.dataset.testid = 'consent-yes';
        const row = make('div', '', 'row end');
        row.append(cancelButton);
        const alt = alternate && !choices && make('button', alternate, 'quiet');
        if (alt) {
            alt.type = 'button';
            alt.dataset.testid = 'consent-alternate';
            row.append(alt);
        }
        row.append(ok);
        modal.append(row);
        return new Promise(resolve => {
            const previous = root.activeElement;
            const close = allowed => {
                if (cancel !== abort) return;
                signal?.removeEventListener('abort', abort);
                cancel = undefined;
                if (modal.open) modal.close ? modal.close() : modal.removeAttribute('open');
                modal.replaceChildren();
                previous?.focus?.({ preventScroll: true });
                resolve(allowed && !signal?.aborted ? (choices ? [...picked].sort((a,b) => a-b) : allowed) : false);
            };
            const abort = () => close(false);
            cancel = abort;
            cancelButton.onclick = abort;
            ok.onclick = () => close(true);
            if (alt) alt.onclick = () => close('alternate');
            modal.oncancel = event => { event.preventDefault(); abort(); };
            signal?.addEventListener('abort', abort, { once: true });
            if (modal.showModal) modal.showModal();
            else modal.setAttribute('open', '');
            cancelButton.focus();
        });
    }
    return { confirm, cancel: () => cancel?.(), get open() { return !!cancel; } };
}
