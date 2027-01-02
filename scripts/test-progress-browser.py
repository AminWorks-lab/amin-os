"""Verify the packaged progress editors and paired IndexedDB transactions offline."""
import argparse
import json
import os
from pathlib import Path
import runpy
from playwright.sync_api import expect, sync_playwright

base = runpy.run_path(str(Path(__file__).with_name('test-platform-browser.py')))
SOURCE, ROOT = base['SOURCE'], base['ROOT']


def exercise(page, capture):
    tid = page.get_by_test_id

    def click(ident):
        tid(ident).click()

    def room(key):
        page.locator('[data-room="' + key + '"]').click()
        expect(tid('chat-name')).to_contain_text({'a': '车站', 'b': '书房', 'g': '海边'}[key])

    def app(name):
        click('nav-home')
        click('open-' + name)
        if name in ['status', 'copies']:
            if name == 'status':
                click('status-tab-edit')
            expect(tid('progress-source')).to_be_visible()
            if name == 'status':
                click('status-tab-view')

    def save():
        click('progress-save')
        expect(tid('progress-state')).to_contain_text('已保存')
        expect(tid('progress-notice')).to_contain_text('已保存到当前进度')

    def records():
        if tid('status-tab-history').count():
            click('status-tab-history')
        panel = tid('progress-history')
        if not panel.evaluate('e=>e.open'):
            panel.locator('summary').first.click()

    def amount(n):
        tid('status-tab-edit').click()
        tid('status-value-0-0').fill(str(n))
        save()

    def text(i):
        card = tid('copies-toggle-' + str(i))
        if not card.evaluate('e=>e.parentElement.open'):
            card.click()
        return tid('copies-text-' + str(i))

    def people(character, world):
        text(0).fill(character)
        text(1).fill(world)
        save()

    def checks(character, world):
        expect(text(0)).to_have_value(character)
        expect(text(1)).to_have_value(world)

    def prompt():
        tid('writing-tab-compose').click()
        click('writing-generate')
        return json.loads(tid('consent-preview').text_content().splitlines()[-1])

    def select_refs(*ids):
        tid('writing-tab-material').click()
        click('writing-pick-material')
        expect(tid('consent-yes')).to_be_disabled()
        for i in ids:
            tid('consent-choice-' + str(i)).check()
        if len(ids) == 3:
            shot('writing-reference')
        click('consent-yes')
        expect(tid('writing-reference-note')).to_contain_text(str(len(ids)) + ' 项')
        data = prompt()
        assert '刚认识的旅人' not in str(data) and '旅行手册' not in str(data)
        return [row['内容'] for row in data['本次参考']]

    def host_data():
        return page.evaluate("""async () => {
            const ctx=SillyTavern.getContext();
            return JSON.stringify([ctx.chat,ctx.characters,await ctx.readPreviewWorld('旅行手册'),ctx.extensionSettings]);
        }""")

    def shot(name):
        if capture:
            page.screenshot(path=str(ROOT / 'dist' / (name + '.png')))

    def export():
        click('nav-storage')
        with page.expect_download() as backup:
            click('export')
        record = json.loads(backup.value.path().read_text(encoding='utf8'))
        if 'progress' in record:
            record['graph'] = json.loads(record['progress']['raw'])
        return record

    page.goto(SOURCE.as_uri())
    click('install-status')
    expect(tid('progress-source')).to_contain_text('第 2 楼')
    expect(tid('progress-state')).to_have_text('尚无记录')
    click('status-add')
    tid('status-name-0-0').fill('余额')
    tid('status-type-0-0').select_option('number')
    amount(100)
    click('nav-market')
    for name in ['copies', 'writing', 'reading']:
        click('install-' + name)
        expect(tid('open-' + name)).to_be_visible()
    click('open-writing')
    tid('writing-draft').fill('独立写作草稿')
    click('writing-save')
    expect(tid('writing-state')).to_have_text('已保存')
    click('writing-auto')
    click('consent-yes')
    expect(tid('writing-auto')).to_have_attribute('aria-pressed', 'true')
    app('copies')
    original = host_data()
    for kind, expected in [('character', '刚认识'), ('world', '没有出发')]:
        click('copies-tab-import')
        click('copies-import-' + kind)
        click('copies-source-0')
        expect(tid('consent-preview')).to_contain_text(expected)
        click('consent-yes')
    people('初识', '未发车')
    records()
    tid('progress-name').fill('出发前')
    click('progress-pin')
    expect(tid('progress-title-0')).to_have_text('出发前')
    assert host_data() == original
    print('PASS P01 custom balance, copy actual sample sources, pin parent version without touching originals')

    page.locator('.demo summary').click()
    page.locator('#advance').click()
    expect(tid('progress-source')).to_contain_text('第 3 楼')
    expect(tid('progress-state')).to_contain_text('继承')
    checks('初识', '未发车')
    people('同行', '已发车')
    app('status')
    amount(70)
    click('status-tab-view')
    expect(tid('status-value-0-0')).to_have_text('70')
    shot('desktop-progress')
    swipe = page.locator('.mes[mesid="2"] .choice')
    swipe.click()
    expect(tid('progress-source')).to_contain_text('候选 2/2')
    expect(tid('status-value-0-0')).to_have_text('100')
    app('copies')
    checks('初识', '未发车')
    people('道别', '停运')
    app('status')
    for i in range(100):
        swipe.evaluate('e=>e.click()')
        expect(tid('progress-source')).to_contain_text('候选 ' + ('1' if i % 2 == 0 else '2') + '/2')
        expect(tid('status-value-0-0')).to_have_text('70' if i % 2 == 0 else '100')
    swipe.click()
    expect(tid('status-value-0-0')).to_have_text('70')
    app('copies')
    checks('同行', '已发车')
    print('PASS P02 two branches from one parent, repeated 100 times in the actual UI')

    original = host_data()
    records()
    click('progress-load-0')
    for item in ['余额', '70', '100', '同行', '初识', '已发车', '未发车']:
        expect(tid('consent-preview')).to_contain_text(item)
    shot('progress-restore')
    expect(tid('consent-preview')).to_contain_text('70 → 100')
    tid('consent-detail').locator('summary').click()
    expect(tid('consent-detail')).to_contain_text('恢复后')
    expect(tid('consent-detail')).to_contain_text('余额（数字）')
    click('consent-cancel')
    checks('同行', '已发车')
    click('progress-load-0')
    click('consent-yes')
    expect(tid('progress-notice')).to_contain_text('已按存档恢复')
    checks('初识', '未发车')
    app('status')
    expect(tid('status-value-0-0')).to_have_text('100')
    assert host_data() == original
    app('writing')
    expect(tid('writing-draft')).to_have_value('独立写作草稿')
    expect(tid('writing-auto')).to_have_attribute('aria-pressed', 'true')
    assert page.evaluate('speechSynthesis.spoken') == []
    assert '本次参考' not in prompt()
    click('consent-cancel')
    tid('writing-tab-material').click()
    click('writing-pick-material')
    tid('consent-choice-1').check()
    click('consent-cancel')
    expect(tid('writing-clear-reference')).not_to_be_visible()
    assert select_refs(0,1,2) == ['100', '初识', '未发车']
    click('consent-yes')
    expect(tid('writing-choose-0')).to_be_visible()
    assert '本次参考' not in prompt()
    click('consent-cancel')
    app('status')
    tid('status-tab-edit').click()
    click('progress-undo')
    click('consent-yes')
    expect(tid('progress-notice')).to_contain_text('已撤销')
    tid('status-tab-view').click()
    expect(tid('status-value-0-0')).to_have_text('70')
    app('writing')
    assert select_refs(0,2) == ['70', '已发车']
    click('consent-cancel')
    assert '本次参考' not in prompt()
    click('consent-cancel')
    click('nav-home')
    click('minimize')
    old_row = page.locator('.mes[mesid="1"]')
    old_row.locator('[data-amin-app="amin.writing"]').click()
    writing = old_row.locator('.amin-floor-stack > [data-floor-window="amin.writing"]')
    expect(writing.get_by_test_id('writing-floor')).to_contain_text('第 2 楼')
    expect(tid('launcher')).to_have_attribute('aria-expanded', 'false')
    assert select_refs(0,1) == ['100', '初识']
    click('consent-cancel')
    writing.get_by_test_id('inline-close').click()
    expect(writing).to_have_count(0)
    click('launcher')
    print('PASS P11 opt-in writing reads restored, undone and older versions, only selected rows once')
    app('copies')
    checks('同行', '已发车')
    swipe.click()
    expect(tid('progress-source')).to_contain_text('候选 2/2')
    checks('道别', '停运')
    print('PASS P03 preview/cancel/load/undo restore three sections, no change to sibling, chat, writing or grants')

    page.locator('#regenerate').click()
    expect(tid('progress-source')).to_contain_text('候选 3/3')
    checks('初识', '未发车')
    app('status')
    expect(tid('status-value-0-0')).to_have_text('100')
    tid('status-tab-edit').click()
    tid('status-value-0-0').fill('42')
    swipe.click()
    expect(tid('status-value-0-0')).to_have_text('70')
    swipe.click()
    expect(tid('status-value-0-0')).to_have_text('100')
    swipe.click()
    tid('status-tab-edit').click()
    expect(tid('status-value-0-0')).to_have_value('42')
    expect(tid('progress-state')).to_have_text('未保存')
    click('progress-discard')
    click('consent-yes')
    tid('status-tab-view').click()
    expect(tid('status-value-0-0')).to_have_text('100')
    click('nav-home')
    click('minimize')
    old_row.locator('[data-amin-app="amin.status"]').click()
    history = old_row.locator('.amin-floor-stack > [data-floor-window="amin.status"]')
    expect(history.get_by_test_id('progress-state')).to_contain_text('只读')
    expect(history.get_by_test_id('status-value-0-0')).to_have_text('100')
    expect(history.get_by_test_id('progress-save')).not_to_be_visible()
    expect(tid('launcher')).to_have_attribute('aria-expanded', 'false')
    history.get_by_test_id('inline-close').click()
    click('launcher')
    app('status')
    page.locator('#rewind').click()
    expect(tid('progress-source')).to_contain_text('第 2 楼')
    expect(tid('status-value-0-0')).to_have_text('100')
    print('PASS P04 regeneration, per-candidate scratch state, read-only older floor and delete back to parent')

    room('b')
    click('install-copies')
    click('copies-add-world')
    tid('copies-title-0').fill('书房记录')
    tid('copies-text-0').fill('只在乙')
    save()
    room('g')
    expect(tid('install-copies')).to_be_visible()
    room('a')
    app('status')
    expect(tid('status-value-0-0')).to_have_text('100')
    for width in [320, 390, 768, 1280]:
        page.set_viewport_size({'width': width, 'height': 820})
        for name in ['copies', 'status']:
            app(name)
            if name == 'status':
                click('status-tab-edit')
            expect(tid('progress-source')).to_be_visible()
            if width == 390 and name == 'status':
                shot('mobile-progress')
            records()
            dims = tid('content').evaluate('el=>[el.clientWidth,el.scrollWidth]')
            assert dims[0] + 1 >= dims[1], (name, dims)
    page.reload()
    room('b')
    app('copies')
    expect(text(0)).to_have_value('只在乙')
    room('a')
    app('status')
    expect(tid('status-value-0-0')).to_have_text('100')
    print('PASS P05 other chats, standalone copies, reload and responsive layout')

    # Some hosts reorder rows silently and finish an interrupted swipe late.
    page.evaluate("SillyTavern.getContext().chat.reverse(); void 0")
    expect(tid('progress-state')).to_have_text('尚无记录')
    expect(tid('status-value-0-0')).to_have_count(0)
    page.evaluate("SillyTavern.getContext().chat.reverse(); void 0")
    expect(tid('status-value-0-0')).to_have_text('100')
    page.evaluate("""() => {
        const ctx=SillyTavern.getContext();
        ctx.eventSource.emit('GENERATION_STARTED','swipe');
        ctx.chat.at(-1).swipe_id=2;
    }""")
    expect(tid('progress-blocked')).to_contain_text('正在生成')
    page.evaluate("SillyTavern.getContext().eventSource.emit('GENERATION_ENDED')")
    expect(tid('progress-blocked')).to_contain_text('切换回复')
    page.evaluate("SillyTavern.getContext().chat.at(-1).swipe_id=0")
    expect(tid('status-value-0-0')).to_have_text('100')
    print('PASS P10 silent reorder and restoration after an aborted swipe, without reopening the app')

    # The first put in a joint commit has succeeded. Reject the second.
    page.evaluate("""() => {
        const proto=IDBObjectStore.prototype, original=proto.put;
        let n=0;
        proto.put=function(...args) {
            if (++n===2) {
                proto.put=original;
                throw new DOMException('quota','QuotaExceededError');
            }
            return original.apply(this,args);
        };
    }""")
    tid('status-tab-edit').click()
    tid('status-value-0-0').fill('1')
    click('progress-save')
    expect(tid('progress-notice')).to_contain_text('空间不足')
    expect(tid('progress-state')).to_have_text('未保存')
    expect(tid('status-value-0-0')).to_have_value('1')
    page.reload()
    app('status')
    expect(tid('status-value-0-0')).to_have_text('100')
    backup = export()
    file_bytes = json.dumps({k: v for k,v in backup.items() if k != 'graph'}, ensure_ascii=False).encode('utf-8')
    assert len(backup['graph']['changes']) == 7 and len(backup['graph']['pins']) == 1
    assert backup['data']['amin.writing']['value']['text'] == '独立写作草稿'
    print('PASS P06 failed second put aborts both records, verified by reload and export')

    app('status')
    page.locator('.demo summary').click()
    page.locator('#advance').click()
    expect(tid('status-value-0-0')).to_have_text('70')
    page.locator('#regenerate').click()
    expect(tid('progress-source')).to_contain_text('候选 3/3')
    page.locator('#twin').click()
    expect(tid('progress-blocked')).to_contain_text('相同')
    click('progress-remedy')
    click('consent-cancel')
    expect(tid('progress-blocked')).to_be_visible()
    assert 'aminCandidateV1' not in host_data()
    click('progress-remedy')
    click('consent-yes')
    expect(tid('progress-source')).to_contain_text('候选 4/4')
    amount(24)
    for i in range(3):
        swipe.click()
        expect(tid('progress-source')).to_contain_text('候选 ' + str(i+1) + '/4')
    expect(tid('status-value-0-0')).to_have_text('100')
    amount(23)
    swipe.click()
    tid('status-tab-view').click()
    expect(tid('status-value-0-0')).to_have_text('24')
    print('PASS P07 same text and timestamps: refusal blocks, explicit verified markers separate 23 and 24')

    # Inactive and uninstalled participants retain data; explicit erase redacts every snapshot.
    app('copies')
    people('同行者', '结束')
    click('nav-market')
    click('uninstall-copies')
    click('consent-yes')
    expect(tid('install-copies')).to_be_visible()
    app('writing')
    tid('writing-tab-material').click()
    click('writing-pick-material')
    expect(tid('consent-choices')).not_to_contain_text('同行者')
    expect(tid('consent-choices').get_by_role('checkbox')).to_have_count(1)
    click('consent-cancel')
    app('status')
    records()
    click('progress-load-0')
    expect(tid('consent-preview')).to_contain_text('同行者')
    click('consent-yes')
    expect(tid('progress-notice')).to_contain_text('已按存档恢复')
    click('status-tab-view')
    expect(tid('status-value-0-0')).to_have_text('100')
    click('nav-market')
    click('install-copies')
    click('open-copies')
    checks('初识', '未发车')
    click('nav-market')
    click('uninstall-copies')
    click('consent-yes')
    expect(tid('install-copies')).to_be_visible()
    click('nav-storage')
    click('storage-tab-usage')
    click('clear-copies')
    click('consent-yes')
    expect(tid('clear-copies')).to_have_count(0)
    clean = export()
    assert '同行者' not in clean['progress']['raw'] and '未发车' not in clean['progress']['raw']
    assert set(clean['graph']['owners']) == {'amin.status'}
    app('status')
    expect(tid('status-value-0-0')).to_have_text('100')
    room('b')
    app('copies')
    expect(text(0)).to_have_value('只在乙')
    print('PASS P08 archival restore with uninstalled participant, explicit clear redacts its history only')

    # Corrupt only the progress payload. An independent app must still work.
    page.evaluate("""() => new Promise((resolve, reject) => {
        const open=indexedDB.open('amin-os-platform-preview-v1');
        open.onsuccess=()=>{
            const db=open.result, t=db.transaction('chats','readwrite'), store=t.objectStore('chats');
            const r=store.getAllKeys();
            r.onsuccess=()=>{
                const key=r.result.find(k=>Array.isArray(k) && k[1].includes('sample-a'));
                if(!key) {reject(Error('missing progress'));return;}
                store.put('{"format":1,"key":"other"}',key);
            };
            t.oncomplete=()=>{db.close();resolve();};
            t.onabort=()=>reject(t.error);
        };
    })""")
    room('a')
    click('open-status')
    expect(tid('progress-blocked')).to_contain_text('不完整')
    app('writing')
    click('writing-auto')
    expect(tid('writing-auto')).to_have_attribute('aria-pressed', 'false')
    tid('writing-draft').fill('存档损坏不影响普通功能')
    click('writing-save')
    expect(tid('writing-state')).to_have_text('已保存')
    page.reload()
    app('writing')
    expect(tid('writing-draft')).to_have_value('存档损坏不影响普通功能')
    click('nav-home')
    click('open-status')
    expect(tid('progress-blocked')).to_contain_text('不完整')
    click('nav-storage')
    click('export')
    expect(page.locator('.decision')).to_contain_text('无法核实聊天归属')
    click('consent-cancel')
    click('export')
    with page.expect_download() as partial:
        click('consent-yes')
    info = json.loads(partial.value.path().read_text(encoding='utf8'))
    assert 'progress' not in info and info['omitted'] and info['data']['amin.writing']['value']['text'] == '存档损坏不影响普通功能'
    print('PASS P09 damaged progress isolated from working chat apps and refuses silent reinitialization')
    return file_bytes


def recovery(page, saved, capture):
    """A second browser profile receives only the user-facing JSON file."""
    tid = page.get_by_test_id
    toast = page.locator('.toast')

    def click(ident):
        tid(ident).click()

    def upload():
        click('nav-storage')
        tid('progress-file').set_input_files({'name': 'AminOS.json', 'mimeType': 'application/json', 'buffer': saved})

    def app(key):
        click('nav-home')
        click('open-' + key)

    def save():
        click('progress-save')
        expect(tid('progress-notice')).to_contain_text('已保存到')

    def copy():
        card = tid('copies-toggle-0')
        if not card.evaluate('e=>e.parentElement.open'):
            card.click()
        return tid('copies-text-0')

    page.goto(SOURCE.as_uri())
    page.locator('[data-room="b"]').click()
    expect(tid('chat-name')).to_contain_text('书房')
    upload()
    expect(toast).to_contain_text('归属不符')
    expect(tid('export')).to_have_count(0)
    page.locator('[data-room="a"]').click()
    expect(tid('chat-name')).to_contain_text('车站')
    upload()
    expect(tid('consent-preview')).to_contain_text('出发前')
    click('consent-cancel')
    expect(tid('export')).to_have_count(0)
    upload()
    click('consent-yes')
    expect(toast).to_contain_text('恢复并核对本聊天')
    page.reload()
    expect(tid('install-status')).to_be_visible()
    expect(tid('open-writing')).to_have_count(0)
    click('install-status')
    expect(tid('status-value-0-0')).to_have_text('100')
    tid('status-tab-history').click()
    expect(tid('progress-pin')).to_be_visible()
    click('progress-load-0')
    expect(tid('progress-notice')).to_contain_text('一致')
    expect(tid('consent-yes')).to_have_count(0)
    page.locator('.demo summary').click()
    page.locator('#advance').click()
    expect(tid('status-value-0-0')).to_have_text('70')
    page.locator('#rewind').click()
    expect(tid('status-value-0-0')).to_have_text('100')
    click('nav-market')
    for name in ['copies', 'writing', 'reading']:
        click('install-' + name)
        expect(tid('open-' + name)).to_be_visible()
    click('open-writing')
    expect(tid('writing-draft')).to_have_value('')
    expect(tid('writing-auto')).to_have_attribute('aria-pressed','false')
    app('copies')
    expect(copy()).to_have_value('初识')
    copy().fill('重逢')
    save()
    app('status')
    tid('status-tab-edit').click()
    tid('status-value-0-0').fill('42')
    save()
    for decide in ['cancel','yes']:
        upload()
        expect(tid('consent-choice-0')).to_have_attribute('type','radio')
        tid('consent-choice-0').check()
        click('consent-yes')
        for value in ['42','100','重逢','初识']:
            expect(tid('consent-preview')).to_contain_text(value)
        if capture and decide == 'yes':
            page.screenshot(path=str(ROOT / 'dist' / 'file-recovery.png'))
        click('consent-' + decide)
        if decide == 'yes':
            expect(toast).to_contain_text('已恢复并核对当前候选')
        app('status')
        expect(tid('status-value-0-0')).to_have_text('100' if decide == 'yes' else '42')
    app('copies')
    expect(copy()).to_have_value('初识')
    click('progress-undo')
    click('consent-yes')
    expect(tid('progress-notice')).to_contain_text('撤销')
    expect(copy()).to_have_value('重逢')
    app('status')
    expect(tid('status-value-0-0')).to_have_text('42')
    print('PASS P12 chat-bound export to clean profile, new history, existing data restoration and atomic undo')

    # Simulate another tab directly changing a durable grant without a
    # BroadcastChannel notification. Every use of an old answer must stop.
    def grant(enabled):
        page.evaluate("""enabled => new Promise((resolve,reject) => {
            const r=indexedDB.open('amin-os-platform-preview-v1');
            r.onsuccess=()=> {
                const db=r.result, tx=db.transaction('chats','readwrite'), store=tx.objectStore('chats');
                const get=store.getAll();
                get.onsuccess=()=>{
                    const record=get.result.find(item=>item?.apps?.['amin.status']);
                    if (!record) return reject(Error('missing'));
                    record.apps['amin.status'].enabled=enabled;
                    store.put(record,record.key);
                };
                tx.oncomplete=()=>{db.close();resolve();};
                tx.onabort=()=>reject(tx.error);
            };
        })""", enabled)

    app('writing')
    for action in ['choose', 'fill', 'speak']:
        tid('writing-tab-material').click()
        click('writing-pick-material')
        tid('consent-choice-0').check()
        click('consent-yes')
        tid('writing-tab-compose').click()
        click('writing-generate')
        click('consent-yes')
        expect(tid('writing-' + action + '-0')).to_be_visible()
        grant(False)
        click('writing-' + action + '-0')
        expect(tid('writing-notice')).to_contain_text('其他窗口')
        expect(tid('writing-choose-0')).to_have_count(0)
        expect(tid('writing-draft')).to_have_value('')
        expect(page.locator('#send_textarea')).to_have_value('')
        expect(tid('consent-yes')).to_have_count(0)
        assert page.evaluate('speechSynthesis.spoken') == []
        grant(True)
    print('PASS P13 recheck durable access at choose, fill and speak even without cross-tab notifications')

    app('status')
    page.locator('#twin').click()
    expect(tid('progress-blocked')).to_contain_text('相同')
    click('progress-remedy')
    click('consent-cancel')
    page.evaluate("""() => {
        const ctx=SillyTavern.getContext(), msg=ctx.chat.at(-1);
        msg.swipes.shift();
        msg.swipe_info.shift();
        msg.swipe_id--;
        ctx.eventSource.emit('MESSAGE_SWIPE_DELETED', {messageId:1,swipeId:0,newSwipeId:1});
    }""")
    expect(tid('progress-blocked')).to_contain_text('删除后')
    page.reload()
    click('open-status')
    expect(tid('progress-blocked')).to_contain_text('删除后')
    click('progress-remedy')
    click('consent-yes')
    expect(tid('progress-state')).to_contain_text('尚无记录')
    tid('status-tab-history').click()
    expect(tid('progress-pin')).to_be_visible()
    click('progress-load-0')
    click('consent-yes')
    tid('status-tab-view').click()
    expect(tid('status-value-0-0')).to_have_text('100')
    print('PASS P14 refused twins stay isolated after deletion and reload, explicit recovery still works')


def example(page, capture):
    tid = page.get_by_test_id
    page.goto(SOURCE.as_uri())
    expect(tid('install-status')).to_be_visible()
    sample = page.locator('[data-room="t"]')
    sample.click()
    expect(tid('chat-name')).to_contain_text('车票')
    tid('open-status').click()
    expect(tid('status-value-0-0')).to_have_text('70')
    if capture:
        page.screenshot(path=str(ROOT / 'dist' / 'ticket-example.png'))
    page.locator('.choice').click()
    expect(tid('status-value-0-0')).to_have_text('100')
    page.locator('.choice').click()
    expect(tid('status-value-0-0')).to_have_text('70')
    tid('status-tab-history').click()
    expect(tid('progress-pin')).to_be_visible()
    tid('progress-load-0').click()
    for value in ['70 → 100', '同行 → 初识', '已发车 → 未发车']:
        expect(tid('consent-preview')).to_contain_text(value)
    tid('consent-cancel').click()
    tid('nav-home').click()
    tid('open-writing').click()
    expect(tid('writing-auto')).to_have_attribute('aria-pressed','false')
    tid('writing-tab-material').click()
    tid('writing-pick-material').click()
    tid('consent-choice-0').check()
    tid('consent-yes').click()
    tid('writing-tab-compose').click()
    tid('writing-generate').click()
    tid('consent-yes').click()
    expect(tid('writing-candidates')).to_contain_text('剩下的70元')
    tid('nav-home').click()
    tid('open-status').click()
    tid('status-tab-edit').click()
    tid('status-value-0-0').fill('42')
    tid('progress-save').click()
    expect(tid('progress-notice')).to_contain_text('已保存到')
    page.reload()
    expect(tid('install-status')).to_be_visible()
    expect(tid('open-writing')).to_have_count(0)
    sample.click()
    tid('open-status').click()
    expect(tid('status-value-0-0')).to_have_text('42')
    assert page.evaluate('speechSynthesis.spoken') == []
    print('PASS P15 separate opt-in ticket demo with both branches, references, no auto grant and no reseeding')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default=os.environ.get('AMIN_BROWSER'))
    parser.add_argument('--screenshots', action='store_true')
    args = parser.parse_args()
    edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    errors, network = [], []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path=args.browser or (str(edge) if edge.exists() else None),
                                    args=['--mute-audio','--disable-background-networking','--disable-sync','--disable-extensions'])
        try:
            def fresh():
                context = browser.new_context(offline=True, service_workers='block', viewport={'width': 1400, 'height': 900})
                context.route_web_socket('**/*', lambda ws: (network.append(ws.url), ws.close()))
                context.set_default_timeout(5500)
                context.add_init_script(base['SPEECH'])
                for pattern in ['https://**/*', 'http://**/*']:
                    context.route(pattern, lambda route: (network.append(route.request.url), route.abort()))
                surface = context.new_page()
                surface.on('pageerror', lambda error: errors.append(str(error)))
                return surface
            page = fresh()
            try:
                saved = exercise(page, args.screenshots)
                page.context.close()
                page = fresh()
                recovery(page, saved, args.screenshots)
                page.context.close()
                page = fresh()
                example(page, args.screenshots)
            except Exception:
                if args.screenshots:
                    page.screenshot(path=str(ROOT / 'dist' / 'progress-failure.png'))
                print('visible', page.get_by_test_id('content').inner_text()[:400], 'errors', errors)
                raise
            assert not network and not errors, (network, errors)
            print('PASS zero external requests and zero uncaught page errors')
        finally:
            browser.close()


if __name__ == '__main__':
    main()
