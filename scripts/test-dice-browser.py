"""Offline regression for the optional dice app. No live Tavern or AI required."""
import argparse
import os
from pathlib import Path
import runpy
import tempfile
from playwright.sync_api import expect, sync_playwright


def exercise(page, source):
    tid = page.get_by_test_id
    click = lambda key: tid(key).click()
    draft = page.locator('#send_textarea')

    def room(key, title):
        page.locator(f'[data-room="{key}"]').click()
        expect(tid('chat-name')).to_contain_text(title)

    def app(name):
        click('nav-home')
        click('open-' + name)
        if name == 'status':
            click('status-tab-edit')
        expect(tid('progress-source')).to_be_visible()

    def install():
        click('nav-market')
        click('install-dice')
        click('open-dice')
        expect(tid('dice-editor')).to_be_visible()

    def fixed():
        expect(tid('dice-fixed')).to_have_text('已保存')
        return tid('dice-history-0').text_content()

    page.goto(source.as_uri())
    install()
    tid('dice-formula').fill('4d6kh3')
    tid('dice-batch').fill('2')
    click('dice-presets')
    expect(tid('dice-preset-scope')).to_have_value('shared')
    tid('dice-preset-scope').select_option('local')
    tid('dice-preset-name').fill('按次取高')
    click('dice-save-preset')
    tid('dice-formula').fill('1d4')
    click('dice-load-0')
    expect(tid('dice-formula')).to_have_value('4d6kh3')
    expect(tid('dice-latest')).to_have_count(0)
    click('dice-roll')
    original = fixed()
    expect(tid('dice-latest')).to_contain_text(' / ')
    print('PASS D01 chat preset and batch')

    swipe = page.locator('.mes[mesid="1"] .choice')
    swipe.click()
    expect(tid('progress-source')).to_contain_text('候选 2/2')
    expect(tid('dice-latest')).to_have_count(0)
    click('dice-presets')
    expect(tid('dice-load-0')).to_have_text('按次取高')
    tid('dice-mode').select_option('coc')
    tid('dice-penalty').select_option('2')
    click('dice-roll')
    assert fixed() != original
    swipe.click()
    expect(tid('progress-source')).to_contain_text('候选 1/2')
    assert fixed() == original
    room('b', '书房')
    install()
    click('dice-presets')
    expect(tid('dice-shared-status')).to_contain_text('已载入')
    expect(tid('dice-shared-load-0')).to_have_count(0)
    expect(tid('dice-load-0')).to_have_count(0)
    expect(tid('dice-latest')).to_have_count(0)
    room('a', '车站')
    app('dice')
    assert fixed() == original
    print('PASS D02 same character, different chats and candidates')

    def fail_second_put():
        page.evaluate("""() => {
            const proto = IDBObjectStore.prototype, put = proto.put;
            let i = 0;
            proto.put = function(...args) {
                if (++i === 2) {
                    proto.put = put;
                    throw new DOMException('quota','QuotaExceededError');
                }
                return put.apply(this, args);
            };
        }""")

    fail_second_put()
    tid('dice-mode').select_option('dnd')
    tid('dice-advantage').select_option('advantage')
    click('dice-roll')
    expect(tid('dice-fixed')).to_have_text('待保存')
    expect(tid('progress-notice')).to_contain_text('空间')
    pending = tid('dice-history-0').text_content()
    expect(tid('dice-append')).to_have_count(0)
    click('progress-save')
    assert fixed() == pending
    page.reload()
    app('dice')
    assert fixed() == pending
    print('PASS D03 quota failure, retry, reload without reroll')

    draft.fill('保留开头')
    click('dice-tab-history')
    tid('dice-select-0').check()
    click('dice-tab-roll')
    expect(tid('dice-select-0')).to_be_hidden()
    click('dice-tab-history')
    expect(tid('dice-select-0')).to_be_checked()
    tid('dice-select-1').check()
    click('dice-append-selected')
    assert draft.input_value() == '保留开头\n' + original + '\n\n' + pending
    click('dice-undo')
    expect(draft).to_have_value('保留开头')
    click('dice-tab-roll')
    click('dice-append')
    draft.fill('手动修改')
    click('dice-undo')
    expect(tid('progress-notice')).to_contain_text('已改动')
    expect(draft).to_have_value('手动修改')
    click('dice-append')
    page.locator('#send').click()
    click('dice-tab-history')
    click('dice-link-0')
    expect(tid('dice-match-0')).to_contain_text('已核对')
    page.evaluate("""() => {
        const ctx = SillyTavern.getContext();
        ctx.chat.at(-1).mes += '\\n补充一句';
        ctx.eventSource.emit('MESSAGE_EDITED', ctx.chat.length - 1);
    }""")
    expect(tid('dice-match-0')).to_contain_text('有变化')
    assert fixed() == pending
    print('PASS D04 chronological append, undo guard, submitted message and later edit')

    page.set_viewport_size({'width':320,'height':820})
    width, total = tid('content').evaluate('el=>[el.clientWidth,el.scrollWidth]')
    assert total <= width + 1, (width, total)
    page.set_viewport_size({'width':1400,'height':900})
    print('PASS D05 narrow viewport')

    room('t', '车票')
    install()
    click('dice-quick-20')
    saved = fixed()
    click('dice-tab-settle')
    click('dice-connect')
    click('consent-yes')
    click('dice-template-travel')
    tid('dice-action-roll').select_option(index=1)
    click('dice-add-change')
    tid('dice-target-0').select_option(value='["amin.status","money"]')
    tid('dice-amount-0').fill('3')
    for decision in ('cancel', 'fail', 'yes'):
        click('dice-settle')
        expect(tid('consent-preview')).to_contain_text('70')
        expect(tid('consent-preview')).to_contain_text('67')
        if decision == 'fail':
            fail_second_put()
            click('consent-yes')
            expect(tid('progress-notice')).to_contain_text('空间')
            expect(tid('dice-receipts')).to_have_count(0)
        else:
            click('consent-' + decision)
    expect(tid('dice-receipts')).to_have_count(1)
    expect(tid('dice-tab-settle')).to_have_attribute('aria-selected', 'true')
    click('dice-receipts')
    expect(tid('dice-receipt-0')).to_contain_text('67')
    click('dice-tab-roll')
    click('dice-append')
    click('dice-tab-settle')
    click('dice-append-action-0')
    expect(tid('progress-notice')).to_contain_text('已有所选记录')
    click('dice-undo')
    click('dice-append-action-0')
    expect(draft).to_have_value(tid('dice-receipt-0').text_content())
    click('dice-undo')
    app('status')
    expect(tid('status-value-0-0')).to_have_value('67')
    click('progress-undo')
    click('consent-yes')
    expect(tid('status-value-0-0')).to_have_value('70')
    app('dice')
    expect(tid('dice-receipts')).to_have_count(0)
    assert fixed() == saved
    print('PASS D06 cancel, quota retry, append receipt once and undo across dice and status')

    tid('dice-mode').select_option('dnd')
    click('dice-tab-settle')
    click('dice-connect')
    click('consent-yes')
    click('dice-bound')
    tid('dice-bound-field').select_option(value='["amin.status","money"]')
    tid('dice-bound-mode').select_option('score')
    click('dice-bound-roll')
    expect(tid('consent-preview')).to_contain_text('总修正 30')
    click('consent-yes')
    expect(tid('dice-history-1')).to_have_text(saved)
    expect(tid('dice-tab-roll')).to_have_attribute('aria-selected', 'true')
    assert fixed() != saved
    expect(tid('dice-modifier')).to_have_value('30')
    app('status')
    expect(tid('status-value-0-0')).to_have_value('70')
    print('PASS D07 explicit attribute conversion, no side effects')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--from-source', '--workspace', action='store_true')
    parser.add_argument('--browser', default=os.getenv('AMIN_BROWSER', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'))
    args = parser.parse_args()
    package = runpy.run_path(str(Path(__file__).with_name('package-platform.py')))
    with tempfile.TemporaryDirectory() as directory, sync_playwright() as playwright:
        dist = package['DIST']
        if args.from_source:
            dist = Path(directory)
            package['preview'].__globals__['DIST'] = dist
            package['preview'](dict(package['files']()))
        source = dist / (package['BASENAME'] + '-preview.html')
        browser = playwright.chromium.launch(headless=True, executable_path=args.browser,
            args=['--mute-audio','--disable-background-networking','--disable-sync','--disable-extensions'])
        try:
            context = browser.new_context(viewport={'width':1400,'height':900}, offline=True)
            context.set_default_timeout(5500)
            errors = []
            for pattern in ('https://**/*','http://**/*'):
                context.route(pattern, lambda route: (errors.append(route.request.url), route.abort()))
            page = context.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            exercise(page, source)
            assert not errors, errors
        finally:
            browser.close()


if __name__ == '__main__':
    main()
