import test from 'node:test';
import assert from 'node:assert/strict';
import { pages } from '../ui/pages.js';

const dom = await import('jsdom').catch(error => { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; });
const check = (name, fn) => test(name, { skip: !dom }, fn);

function fixture(t, memory) {
    const { window } = new dom.JSDOM('<main><div></div><div></div><aside hidden></aside><input></main>');
    t.after(() => window.close());
    const parent = window.document.querySelector('main');
    const [home, editor, shared, settings] = parent.children;
    const changes = [];
    const options = {
        prefix: 'sample', label: '测试', initial: 'home',
        tabs: [
            { key:'home', label:'查看', panel:home },
            { key:'edit', label:'编辑', panel:[editor, shared] },
            { key:'settings', label:'设置', panel:[settings, shared] },
        ],
        onChange: (...change) => changes.push(change),
    };
    return { window, parent, home, editor, shared, settings, options, changes, nav:pages(parent, options, memory) };
}

check('window tabs keep shared controls on their own pages and respect native hidden state', t => {
    const { parent, home, editor, shared, settings, changes, nav } = fixture(t);
    const [view, edit, configure] = nav.bar.children;
    assert.equal(parent.firstElementChild, nav.bar);
    assert.equal(home.getAttribute('aria-labelledby'), view.id);
    assert.equal(view.getAttribute('aria-controls'), home.id);
    assert.equal(edit.getAttribute('aria-controls'), editor.id + ' ' + shared.id);
    assert.equal(shared.dataset.aminOffpage, 'sample-tab-edit');
    assert.equal(nav.select('missing'), false);
    assert.equal(nav.select('home'), false);
    assert.deepEqual(changes, []);
    nav.select('edit');
    assert.equal(home.dataset.aminOffpage, 'sample-tab-home');
    assert.equal(shared.dataset.aminOffpage, undefined);
    assert.equal(settings.dataset.aminOffpage, 'sample-tab-settings');
    settings.value = '保留输入';
    configure.click();
    assert.equal(shared.dataset.aminOffpage, undefined);
    assert.equal(shared.hidden, true);
    assert.equal(settings.value, '保留输入');
    assert.equal(settings.dataset.aminOffpage, undefined);
    assert.deepEqual(changes, [['edit','home'], ['settings','edit']]);
    nav.dispose();
    assert.equal(nav.select('home'), false);
    assert.equal(home.hasAttribute('aria-labelledby'), false);
    assert.equal(parent.querySelectorAll('[data-amin-offpage]').length, 0);
    assert.equal(shared.hidden, true);
});

check('arrow keys wrap and update focus, Home and End work, modified shortcuts stay with the host', t => {
    const { window, nav } = fixture(t);
    const [home, edit, settings] = nav.bar.children;
    function press(key, target, next, modifiers = {}) {
        const event = new window.KeyboardEvent('keydown', { key, cancelable:true, ...modifiers });
        target.dispatchEvent(event);
        assert.equal(window.document.activeElement, next);
        for (const item of nav.bar.children) {
            assert.equal(item.tabIndex, item === next ? 0 : -1);
            assert.equal(item.getAttribute('aria-selected'), String(item === next));
        }
        return event.defaultPrevented;
    }
    home.focus();
    assert.equal(press('ArrowLeft', home, settings), true);
    assert.equal(press('ArrowRight', settings, home), true);
    assert.equal(press('ArrowRight', home, edit), true);
    assert.equal(press('ArrowLeft', edit, edit, {altKey:true}), false);
    assert.equal(press('End', edit, settings), true);
    assert.equal(press('Home', settings, home), true);
    assert.equal(press('Tab', home, home), false);
});

check('same-window refresh retains only an available tab and a new window starts independently', t => {
    const memory = new Map();
    const first = fixture(t, memory);
    first.nav.select('edit');
    const replacement = pages(first.parent, first.options);
    assert.equal(first.parent.querySelectorAll('[role=tablist]').length, 1);
    assert.equal(first.nav.select('settings'), false);
    assert.equal(replacement.current, 'edit');
    assert.equal(fixture(t).nav.current, 'home');
    const next = fixture(t, memory);
    assert.equal(next.nav.current, 'edit');
    const readOnly = pages(next.parent, { ...next.options, tabs:next.options.tabs.slice(0, 1) });
    assert.equal(readOnly.current, 'home');
    assert.equal(next.home.dataset.aminOffpage, undefined);
    assert.equal(memory.get('sample'), 'home');
});
