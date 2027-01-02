"""Exercise the packaged offline preview in a fresh Chromium profile with synthetic speech."""
import argparse
import json
import os
import runpy
import tempfile
import time
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'manifest.json').read_text(encoding='utf8'))['version']
SOURCE = ROOT / 'dist' / f'AminOS-platform-{VERSION}-preview.html'

SPEECH = """
const speech = Object.assign(new EventTarget(), {
    spoken: [], cancelled: 0, pending: false, speaking: false, paused: false, local: true,
    getVoices() {
        const remote = { name: '禁止联网', lang:'zh-CN', voiceURI:'net', localService:false };
        return this.local ? [remote,{name:'离线样本',lang:'zh-CN',voiceURI:'local',localService:true}] : [remote];
    },
    speak(item) {
        if (!item.voice?.localService) throw Error('remote voice attempted');
        this.spoken.push(item.text);
        this.speaking = true; this.item = item;
    },
    cancel(){ this.cancelled++; this.speaking = this.paused = false; },
    resume(){ this.paused = false; }, pause(){ this.paused = true; },
    finish(){ this.speaking = false; this.item?.onend?.(); }
});
Object.defineProperty(globalThis,'speechSynthesis',{value:speech});
Object.defineProperty(globalThis,'SpeechSynthesisUtterance',{value:class { constructor(text){this.text=text;} }});
"""


def exercise(page, url, capture):
    def tid(name):
        return page.get_by_test_id(name)

    def click(name):
        tid(name).click()

    def room(key):
        page.locator(f'[data-room="{key}"]').click()
        expect(tid('chat-name')).to_contain_text({'a': '车站', 'b': '书房', 'g': '海边'}[key])

    def spoken():
        return page.evaluate('speechSynthesis.spoken')

    def save(text):
        tid('writing-draft').fill(text)
        click('writing-save')
        expect(tid('writing-state')).to_have_text('已保存')

    def link(on):
        click('nav-link')
        if tid('link-tab-apps').count():
            click('link-tab-apps')
        if on:
            click('allow-writing')
            click('consent-yes')
            expect(tid('revoke-writing')).to_be_visible()
        else:
            click('revoke-writing')
            expect(tid('allow-writing')).to_be_visible()

    def fits():
        layout = page.locator('#amin-platform .window').evaluate("""el=>{
            const r=el.getBoundingClientRect(), c=el.querySelector('.content');
            return {left:r.left,top:r.top,right:r.right-innerWidth,bottom:r.bottom-innerHeight,
                overflow:c.scrollWidth-c.clientWidth, width:innerWidth};
        }""")
        assert min(layout['left'],layout['top']) >= -1 and max(layout['right'],layout['bottom'],layout['overflow'])<=1, layout

    def screenshot(name):
        if capture:
            page.screenshot(path=str(ROOT / 'dist' / (name + '.png')))

    page.goto(url)
    assert page.evaluate('Array.isArray(speechSynthesis.spoken)')
    expect(tid('install-writing')).to_be_visible()
    expect(page.locator('.amin-platform-actions')).to_have_count(0)
    click('install-writing')
    draft = tid('writing-draft')
    expect(draft).to_have_value('')
    expect(tid('writing-speak')).to_be_disabled()
    expect(page.locator('[data-amin-app="amin.writing"]')).to_have_count(2)
    save('甲的草稿')
    click('writing-generate')
    expect(tid('consent-preview')).to_contain_text('三号站台')
    expect(tid('consent-preview')).not_to_contain_text('甲的草稿')
    click('consent-yes')
    click('writing-fill-0')
    host = page.locator('#send_textarea')
    expect(host).to_have_value('我先确认一下车次，免得跑错站台。')
    click('writing-fill-1')
    expect(host).to_have_value('“一起走吧。”我接过她手里的行李。')
    click('writing-undo')
    expect(host).to_have_value('')
    click('writing-fill')
    host.fill('我手动改过了')
    click('writing-undo')
    expect(host).to_have_value('我手动改过了')
    expect(page.locator('#chat .mes')).to_have_count(2)
    page.locator('#send').click()
    expect(tid('writing-draft')).to_have_value('甲的草稿')
    expect(tid('writing-fill-0')).to_have_count(0)
    assert not spoken()
    print('PASS 01 empty platform, install writing only, three suggestions, switch, undo, edit protection, send')

    click('nav-market')
    click('install-reading')
    click('open-reading')
    tid('reading-text').fill('朗读应用自己的内容')
    click('reading-save')
    expect(tid('reading-receipt')).to_contain_text('已保存')
    click('reading-play')
    assert spoken() == ['朗读应用自己的内容'], spoken()
    click('reading-pause')
    expect(tid('reading-pause')).to_have_text('继续')
    click('reading-stop')
    click('nav-home')
    click('open-writing')
    draft.evaluate('(el)=>{el.focus();el.setSelectionRange(2,4)}')
    click('writing-speak')
    expect(tid('consent-preview')).to_have_text('草稿')
    click('consent-cancel')
    assert len(spoken()) == 1
    click('writing-speak')
    click('consent-yes')
    expect(tid('stop-calls')).to_be_visible()
    assert spoken()[-1] == '草稿', spoken()
    click('stop-calls')
    click('nav-home')
    click('open-reading')
    expect(tid('reading-text')).to_have_value('朗读应用自己的内容')
    print('PASS 02 standalone playback, pause, stop, cancel share, selection only, no overwrite')

    link(True)
    click('nav-home')
    click('open-writing')
    save('车站的票')
    expect(tid('stop-calls')).to_be_visible()
    assert spoken()[-1] == '车站的票', spoken()
    before = len(spoken())
    draft.fill('甲临时文字')
    room('b')
    expect(tid('install-writing')).to_be_visible()
    assert not page.evaluate('speechSynthesis.speaking')
    expect(page.locator('.amin-platform-actions')).to_have_count(0)
    click('install-writing')
    expect(draft).to_have_value('')
    save('书房的信')
    click('nav-market')
    click('install-reading')
    click('open-reading')
    expect(tid('reading-text')).to_have_value('')
    click('nav-link')
    if tid('link-tab-apps').count():
        click('link-tab-apps')
    expect(tid('allow-writing')).to_be_visible()
    room('g')
    expect(tid('install-reading')).to_be_visible()
    click('install-reading')
    expect(tid('reading-text')).to_have_value('')
    expect(page.locator('[data-amin-app="amin.writing"]')).to_have_count(0)
    room('a')
    click('open-writing')
    expect(draft).to_have_value('甲临时文字')
    assert len(spoken()) == before
    page.reload()
    click('open-writing')
    expect(draft).to_have_value('车站的票')
    link(False)
    click('nav-home')
    click('open-writing')
    save('车站 · 重开后')
    assert not spoken()
    print('PASS 03 A/B/group homes, separate drafts, settings and grants, reload, auto playback, stop on leave')

    click('nav-home')
    # This case intentionally keeps the first floor open while reading the second.
    click('desktop-edit')
    tid('desktop-floor-panels').select_option('multiple')
    click('desktop-save')
    expect(tid('desktop-edit')).to_be_visible()
    click('minimize')
    first = page.locator('.mes[mesid="0"]')
    write_key = first.locator('[data-amin-app="amin.writing"]')
    write_pane = first.locator('.amin-floor-stack > [data-floor-window="amin.writing"]')
    write_key.click()
    expect(write_pane.get_by_test_id('writing-floor')).to_contain_text('第 1 楼')
    expect(tid('launcher')).to_have_attribute('aria-expanded', 'false')
    expect(first.locator('.mes_text .amin-floor-stack')).to_have_count(0)
    write_key.click()
    expect(write_pane).to_be_hidden()
    expect(write_key).to_have_attribute('aria-expanded', 'false')
    write_key.click()
    write_pane.get_by_test_id('writing-generate').click()
    expect(tid('consent-preview')).to_contain_text('多久出发')
    expect(tid('consent-preview')).not_to_contain_text('三号站台')
    click('consent-cancel')
    page.locator('.mes[mesid="1"] .mes_text').evaluate("""el=>{
        const hidden=document.createElement('span'); hidden.hidden=true; hidden.textContent='HIDDEN'; el.append(hidden);
    }""")
    second = page.locator('.mes[mesid="1"]')
    second.locator('[data-amin-app="amin.reading"]').click()
    read_pane = second.locator('.amin-floor-stack > [data-floor-window="amin.reading"]')
    expect(read_pane.get_by_test_id('reading-text')).to_have_value('林岚收起车票。“还有十分钟，去三号站台吧。”')
    expect(write_pane).to_be_visible()
    expect(tid('launcher')).to_have_attribute('aria-expanded', 'false')
    assert not spoken()
    read_pane.get_by_test_id('reading-play').click()
    assert spoken() and all('HIDDEN' not in s and '多久出发' not in s for s in spoken()), spoken()
    page.locator('.choice').click()
    expect(tid('reading-text')).to_have_count(0)
    assert not page.evaluate('speechSynthesis.speaking')
    click('launcher')
    click('open-reading')
    expect(tid('reading-text')).to_have_value('朗读应用自己的内容')
    print('PASS 04 floor context ceiling, only visible local text, switch swipe stops playback')

    page.evaluate("""() => {
        const ctx=SillyTavern.getContext(); window.originalGenerate = ctx.generateRaw;
        ctx.generateRaw=()=>new Promise(resolve=>{
            window.resolveGeneration=resolve;
            document.documentElement.setAttribute('data-generation-started','yes');
        });
    }""")
    click('nav-home')
    click('open-writing')
    click('writing-generate')
    click('consent-yes')
    # Playwright's wait_for_function evaluates a string, which the offline preview blocks.
    expect(page.locator('html')).to_have_attribute('data-generation-started', 'yes')
    room('b')
    click('open-writing')
    expect(draft).to_have_value('书房的信')
    room('a')
    click('open-writing')
    page.evaluate("""() => {
        resolveGeneration('["过期答案1","过期答案2"]'); SillyTavern.getContext().generateRaw=originalGenerate;
    }""")
    expect(tid('writing-fill-0')).to_have_count(0)
    expect(draft).to_have_value('车站 · 重开后')
    click('writing-speak')
    before = len(spoken())
    page.evaluate("""document.querySelector('[data-room="b"]').click()""")
    expect(tid('consent-yes')).to_have_count(0)
    click('open-writing')
    assert len(spoken()) == before
    expect(draft).to_have_value('书房的信')
    print('PASS 05 A to B to A during generation and switch during consent')

    room('a')
    click('open-writing')
    link(True)
    click('nav-market')
    click('disable-reading')
    click('consent-yes')
    click('enable-reading')
    click('open-reading')
    click('nav-link')
    if tid('link-tab-apps').count():
        click('link-tab-apps')
    expect(tid('allow-writing')).to_be_visible()
    link(True)
    click('nav-market')
    click('uninstall-writing')
    click('consent-yes')
    click('install-writing')
    click('open-writing')
    expect(draft).to_have_value('车站 · 重开后')
    click('nav-link')
    if tid('link-tab-apps').count():
        click('link-tab-apps')
    expect(tid('allow-writing')).to_be_visible()
    click('nav-market')
    click('uninstall-writing')
    click('consent-yes')
    expect(tid('install-writing')).to_be_visible()
    click('nav-storage')
    click('storage-tab-usage')
    click('clear-writing')
    click('consent-yes')
    expect(tid('clear-writing')).to_have_count(0)
    click('nav-market')
    click('install-writing')
    click('open-writing')
    expect(draft).to_have_value('')
    room('b')
    click('open-writing')
    expect(draft).to_have_value('书房的信')
    print('PASS 06 disable, remove, reinstall, no automatic grant restoration, clear only A')

    page.evaluate('speechSynthesis.local = false')
    link(True)
    click('nav-home')
    click('open-writing')
    save('即使没有本机声音也要保存')
    expect(page.locator('.toast')).to_contain_text('自动联动未完成')
    page.reload()
    room('b')
    click('open-writing')
    expect(draft).to_have_value('即使没有本机声音也要保存')
    link(False)
    print('PASS 07 unavailable local voices never fall back to remote; writing remains saved')

    room('a')
    click('open-writing')
    save('第一窗口')
    tab2 = page.context.new_page()
    tab2.goto(url)
    tab2.get_by_test_id('open-writing').click()
    tab2.get_by_test_id('writing-draft').fill('第二窗口')
    tab2.get_by_test_id('writing-save').click()
    expect(tab2.get_by_test_id('writing-state')).to_have_text('已保存')
    expect(tid('open-writing')).to_be_visible()
    click('open-writing')
    expect(draft).to_have_value('第二窗口')
    draft.fill('第一窗口有未保存修改')
    tab2.get_by_test_id('writing-draft').fill('另一窗口新版本')
    tab2.get_by_test_id('writing-save').click()
    expect(tab2.get_by_test_id('writing-state')).to_have_text('已保存')
    click('open-writing')
    expect(draft).to_have_value('第一窗口有未保存修改')
    expect(tid('writing-state')).to_contain_text('已保存版本有变化')
    messages = []

    def choose(dialog):
        messages.append(dialog.message)
        dialog.dismiss() if len(messages) == 1 else dialog.accept()

    page.once('dialog', choose)
    click('writing-save')
    assert len(messages) == 1 and '覆盖' in messages[0]
    expect(draft).to_have_value('第一窗口有未保存修改')
    page.once('dialog', choose)
    click('writing-tab-drafts')
    click('writing-restore')
    assert len(messages) == 2 and '放弃' in messages[1]
    click('writing-tab-compose')
    expect(draft).to_have_value('另一窗口新版本')
    draft.fill('不应复活')
    room('b')
    for item in ['nav-market','uninstall-writing','consent-yes','install-writing','open-writing']:
        tab2.get_by_test_id(item).click()
    room('a')
    click('open-writing')
    expect(draft).to_have_value('另一窗口新版本')
    tab2.close()
    print('PASS 08 unsaved concurrent edit, decline overwrite, reload, reinstall in a different tab')

    page.reload()
    click('open-writing')
    save('车票放进了外套口袋。')
    screenshot('desktop-writing')
    for w in [320, 390, 768, 1280]:
        page.set_viewport_size({'width': w, 'height': 780})
        for app in ['writing', 'reading']:
            click('nav-home')
            fits()
            click('open-' + app)
            expect(tid(app + ('-draft' if app == 'writing' else '-text'))).to_be_visible()
            fits()
            if w == 390 and app == 'writing':
                screenshot('mobile-writing')
                click('writing-speak')
                expect(tid('consent-preview')).to_be_visible()
                click('consent-cancel')
        for name in ['market', 'storage', 'link']:
            click('nav-' + name)
            fits()
    print('PASS 09 desktop and mobile layout, 320 / 390 / 768 / 1280')

    click('nav-market')
    click('floor-reading')
    expect(page.locator('[data-amin-app="amin.reading"]')).to_have_count(0)
    expect(page.locator('[data-amin-app="amin.writing"]')).to_have_count(2)
    click('open-reading')
    expect(tid('reading-text')).to_have_value('朗读应用自己的内容')
    room('b')
    expect(page.locator('[data-amin-app="amin.reading"]')).to_have_count(2)
    page.reload()
    expect(page.locator('[data-amin-app="amin.writing"]')).to_have_count(2)
    expect(page.locator('[data-amin-app="amin.reading"]')).to_have_count(0)
    click('open-writing')
    page.evaluate("""() => {
        const ctx = SillyTavern.getContext();
        ctx.chatMetadata = {...ctx.chatMetadata, unrelated: true};
        ctx.eventSource.emit('CHAT_CHANGED', 'old event');
    }""")
    expect(draft).to_have_value('车票放进了外套口袋。')
    auto = tid('writing-auto')
    expect(auto).to_have_attribute('aria-pressed', 'false')
    draft.fill('保存失败时这句不能丢')
    click('writing-auto')
    click('consent-cancel')
    expect(auto).to_have_attribute('aria-pressed', 'false')
    click('writing-auto')
    click('consent-yes')
    expect(auto).to_have_attribute('aria-pressed', 'true')
    expect(draft).to_have_value('保存失败时这句不能丢')
    page.evaluate("""() => {
        const proto = IDBObjectStore.prototype, put = proto.put;
        proto.put = function(...args) {
            proto.put = put;
            throw new DOMException('test quota', 'QuotaExceededError');
        };
    }""")
    click('writing-save')
    expect(tid('writing-notice')).to_contain_text('空间不足')
    expect(tid('writing-state')).to_contain_text('未保存')
    assert not spoken()
    room('b')
    room('a')
    click('open-writing')
    expect(draft).to_have_value('保存失败时这句不能丢')
    click('writing-save')
    expect(tid('writing-state')).to_have_text('已保存')
    expect(tid('stop-calls')).to_be_visible()
    assert spoken() == ['保存失败时这句不能丢']
    click('writing-auto')
    expect(auto).to_have_attribute('aria-pressed', 'false')
    assert not page.evaluate('speechSynthesis.speaking')
    click('nav-link')
    if tid('link-tab-apps').count():
        click('link-tab-apps')
    expect(tid('allow-writing')).to_be_visible()
    print('PASS 10 floor preferences, unrelated metadata, in-place grants, failed put, retry speaks once')

    click('nav-home')
    click('open-writing')
    page.evaluate("""() => {
        const proto = IDBObjectStore.prototype, put = proto.put;
        proto.put = function(...args) {
            proto.put = put;
            const request = put.apply(this, args);
            request.onsuccess = () => this.transaction.abort();
            return request;
        };
    }""")
    draft.fill('put 成功但事务中止')
    click('writing-save')
    expect(tid('writing-notice')).to_contain_text('本机存储未确认写入')
    expect(tid('writing-state')).to_contain_text('未保存')
    page.reload()
    click('open-writing')
    expect(draft).to_have_value('保存失败时这句不能丢')
    print('PASS 11 successful IDB request with aborted transaction never acknowledged or persisted')

    page.evaluate("""() => new Promise((resolve, reject) => {
        const open = indexedDB.open('amin-os-platform-preview-v1');
        open.onsuccess = () => {
            const db = open.result, t = db.transaction('chats','readwrite'), store = t.objectStore('chats');
            const query = store.getAll();
            query.onsuccess = () => {
                const a = query.result.find(x=>x.key.includes('sample-a'));
                if (!a) { reject(Error('missing record')); return; }
                a.format = 99;
                store.put(a,a.key);
            };
            t.oncomplete = () => { db.close(); resolve(); };
            t.onabort = () => reject(t.error);
        };
    })""")
    page.reload()
    expect(tid('content')).to_contain_text('已停止写入')
    expect(tid('install-writing')).to_have_count(0)
    expect(page.locator('.amin-platform-actions')).to_have_count(0)
    click('retry')
    expect(tid('export-original')).to_be_visible()
    with page.expect_download() as backup:
        click('export-original')
    raw = json.loads(backup.value.path().read_text(encoding='utf-8'))
    assert raw['format'] == 99 and 'sample-a' in raw['key']
    assert raw['data']['amin.writing']['value']['text'] == '保存失败时这句不能丢'
    room('b')
    click('open-writing')
    expect(draft).to_have_value('即使没有本机声音也要保存')
    save('正常聊天仍可保存')
    room('a')
    expect(tid('content')).to_contain_text('已停止写入')
    print('PASS 12 corrupt record stays untouched and exportable, other room still writable')

    room('b')
    expect(tid('open-writing')).to_be_visible()
    # Check the opt-in desktop flow, including its direct playback shortcut.
    click('desktop-edit')
    expect(tid('desktop-inline')).to_be_checked()
    tid('desktop-inline').uncheck()
    click('desktop-save')
    expect(tid('open-writing')).to_be_visible()
    page.evaluate("""() => {
        const ctx = SillyTavern.getContext(), chat = document.querySelector('#chat');
        for (let i = ctx.chat.length; i < 258; i++) {
            const mes = '合成消息 ' + i;
            ctx.chat.push({name:'合成',mes});
            const row = document.createElement('article');
            row.className = 'mes';
            row.setAttribute('mesid', i);
            const text = document.createElement('div');
            text.className = 'mes_text';
            text.textContent = mes;
            row.append(text);
            chat.append(row);
        }
        ctx.eventSource.emit('MESSAGE_RECEIVED', ctx.chat.length - 1);
    }""")
    expect(page.locator('#chat .amin-platform-actions')).to_have_count(258)
    expect(page.locator('#chat [data-amin-app]')).to_have_count(516)
    page.locator('.mes[mesid="256"] [data-amin-app="amin.writing"]').click()
    expect(page.locator('#amin-platform').get_by_test_id('writing-floor')).to_contain_text('第 257 楼')
    expect(page.locator('#chat .amin-floor-stack')).to_have_count(0)
    expect(draft).to_have_value('正常聊天仍可保存')
    draft.fill('长聊天中的临时草稿')
    click('writing-generate')
    expect(tid('consent-preview')).to_contain_text('合成消息 256')
    expect(tid('consent-preview')).not_to_contain_text('合成消息 257')
    page.evaluate("""() => {
        const ctx = SillyTavern.getContext();
        ctx.chat[256].mes = '编辑后的内容';
        document.querySelector('.mes[mesid="256"] .mes_text').textContent = ctx.chat[256].mes;
        ctx.eventSource.emit('MESSAGE_EDITED', 256);
    }""")
    expect(tid('consent-yes')).to_have_count(0)
    expect(tid('open-writing')).to_be_visible()
    # The edited row has the same index, but it no longer owns the old floor draft.
    page.locator('.mes[mesid="256"] [data-amin-app="amin.writing"]').click()
    expect(tid('writing-floor')).to_contain_text('编辑后的内容')
    expect(draft).to_have_value('正常聊天仍可保存')
    expect(tid('writing-state')).to_have_text('已保存')
    click('nav-home')
    page.locator('.mes[mesid="257"] [data-amin-app="amin.reading"]').click()
    expect(tid('reading-text')).to_have_value('合成消息 257')
    assert page.evaluate('speechSynthesis.speaking')
    page.evaluate("""() => {
        const ctx = SillyTavern.getContext();
        ctx.chat.pop();
        document.querySelector('.mes[mesid="257"]').remove();
        ctx.eventSource.emit('MESSAGE_DELETED', 257);
    }""")
    expect(page.locator('#chat .amin-platform-actions')).to_have_count(257)
    expect(tid('reading-text')).to_have_count(0)
    assert not page.evaluate('speechSynthesis.speaking')
    click('open-writing')
    expect(tid('writing-floor')).to_have_count(0)
    expect(draft).to_have_value('正常聊天仍可保存')
    expect(tid('writing-state')).to_have_text('已保存')
    recovery = tid('writing-floor-recovery')
    click('writing-tab-drafts')
    recovery.locator('summary').click()
    old_floor = recovery.locator('.panel').filter(has_text='第 257 楼')
    expect(old_floor).to_have_count(1)
    expect(old_floor).not_to_contain_text('长聊天中的临时草稿')
    old_floor.get_by_role('button', name='查看正文').click()
    expect(old_floor).to_contain_text('长聊天中的临时草稿')
    expect(draft).to_have_value('正常聊天仍可保存')
    load = old_floor.get_by_role('button', name='载入正文')
    page.once('dialog', lambda dialog: dialog.dismiss())
    load.click()
    expect(draft).to_have_value('正常聊天仍可保存')
    page.once('dialog', lambda dialog: dialog.accept())
    load.click()
    click('writing-tab-compose')
    expect(draft).to_have_value('长聊天中的临时草稿')
    expect(tid('writing-state')).to_contain_text('未保存')
    page.reload()
    room('b')
    click('open-writing')
    expect(draft).to_have_value('正常聊天仍可保存')
    expect(tid('writing-state')).to_have_text('已保存')
    click('writing-tab-drafts')
    recovery.locator('summary').click()
    expect(recovery).to_contain_text('当前没有其他暂存')
    print('PASS 13 258 floors, edit cancels consent and isolates drafts, delete stops speech, explicit recovery is session-only')


def local_speech(browser, url):
    """Optional real Web Speech smoke test. No simulated voices and no audible output."""
    context = browser.new_context()
    errors, network = [], []
    try:
        context.set_default_timeout(6000)
        for pattern in ['https://**/*', 'http://**/*']:
            context.route(pattern, lambda route: (network.append(route.request.url), route.abort()))
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(url)
        tid = page.get_by_test_id
        tid('install-reading').click()
        expect(tid('reading-availability')).to_contain_text('下次使用', timeout=10000)
        tid('reading-tab-sound').click()
        for key in ['volume', 'dialogueVolume']:
            tid('reading-' + key).evaluate("""el => {
                el.value=0;
                el.dispatchEvent(new Event('input', {bubbles:true}));
            }""")
        tid('reading-tab-play').click()
        tid('reading-text').fill('车站。“书房。”')
        tid('reading-save').click()
        expect(tid('reading-receipt')).to_contain_text('已保存')
        page.evaluate("""() => {
            window.events = [];
            const player=speechSynthesis, speak=player.speak;
            player.speak = function(item) {
                if (item.voice?.localService !== true || item.volume!==0) throw Error('only local muted speech allowed');
                for (const type of ['start','end','error'])
                    item.addEventListener(type, e => events.push([type,item.text,e.error||'']));
                speak.call(player, item);
            };
        }""")
        tid('reading-play').click()
        expect(tid('reading-status')).to_have_text('朗读完成', timeout=20000)
        for key in ['nav-market','install-writing','open-writing']:
            tid(key).click()
        tid('writing-draft').fill('一段朗读。')
        tid('writing-auto').click()
        tid('consent-yes').click()
        expect(tid('writing-auto')).to_have_attribute('aria-pressed', 'true')
        tid('writing-save').click()
        expect(tid('writing-state')).to_have_text('已保存')
        limit = time.monotonic() + 16
        while time.monotonic() < limit and page.evaluate('events.length') < 6:
            page.wait_for_timeout(60)
        observed = page.evaluate('events')
        assert observed == [[stage, text, ''] for text in ['车站。','“书房。”','一段朗读。']
                            for stage in ['start','end']], observed
        expect(tid('stop-calls')).to_have_count(0)
        assert not errors and not network, (errors, network)
        print('PASS 14 native muted local Web Speech started and finished both parts and the automatic readback')
    finally:
        context.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default=os.environ.get('AMIN_BROWSER'))
    parser.add_argument('--screenshots', action='store_true')
    parser.add_argument('--workspace', action='store_true', help='Build a disposable offline preview')
    parser.add_argument('--local-speech', action='store_true', help='Also verify real muted local voices when installed')
    args = parser.parse_args()
    edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    errors, network = [], []
    with tempfile.TemporaryDirectory(prefix='amin-platform-test-') as temp, sync_playwright() as p:
        source = SOURCE
        if args.workspace:
            build = runpy.run_path(str(Path(__file__).with_name('package-platform.py')))
            build['preview'].__globals__['DIST'] = Path(temp)
            build['preview'](dict(build['files']()))
            source = Path(temp) / (build['BASENAME'] + '-preview.html')
        browser = p.chromium.launch(headless=True, executable_path=args.browser or (str(edge) if edge.exists() else None),
                                    args=['--mute-audio','--disable-background-networking','--disable-sync','--disable-extensions'])
        try:
            context = browser.new_context(offline=True, viewport={'width':1366,'height':900})
            context.set_default_timeout(5500)
            context.add_init_script(SPEECH)
            context.on('page', lambda page: page.on('pageerror', lambda err: errors.append(str(err))))
            for pattern in ['https://**/*','http://**/*']:
                context.route(pattern, lambda route: (network.append(route.request.url), route.abort()))
            page = context.new_page()
            exercise(page, source.as_uri(), args.screenshots)
            assert not network and not errors, (network, errors)
            print('PASS zero external requests and zero uncaught page errors')
            context.close()
            if args.local_speech:
                local_speech(browser, source.as_uri())
        finally:
            browser.close()


if __name__ == '__main__':
    main()
