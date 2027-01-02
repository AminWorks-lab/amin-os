"""Status starts with values. Exercise real controls against the offline preview."""
import argparse
import runpy
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

base = runpy.run_path(str(Path(__file__).with_name('test-linkage-browser.py')))


def exercise(page, capture):
    shell = page.locator('#amin-platform')
    tid = shell.get_by_test_id

    def click(key):
        tid(key).click()

    def status(key):
        return tid('status-' + key)

    def tab(key):
        status('tab-' + key).click()
        expect(status('tab-' + key)).to_have_attribute('aria-selected', 'true')
        base['fits'](page)

    def preview():
        click('status-prompt')
        expect(status('prompt-text')).to_be_visible()
        return status('prompt-text').input_value()

    def plain():
        expect(status('home')).to_be_visible()
        expect(status('home').locator('input,textarea,select')).to_have_count(0)
        for key in ['progress-history','progress-source','progress-state','progress-save','progress-prompt',
                    'status-refresh','status-floor-records','status-assistant','status-layout',
                    'status-permissions','status-templates','status-rules','status-organize']:
            expect(tid(key)).to_be_hidden()
        expect(shell.locator('.app-nearby')).to_be_hidden()
        base['fits'](page)

    def shot(label):
        if capture:
            page.mouse.move(2, 2)
            expect(shell.locator('.toast')).to_be_hidden(timeout=9500)
        base['shot'](page, label, capture)

    click('install-status')
    plain()
    page.evaluate("""() => {
        const c=SillyTavern.getContext(), read=c.readPreviewWorld, send=c.generateRaw;
        window.activity = {reads:[], calls:0};
        c.readPreviewWorld = name => { activity.reads.push(name); return read(name); };
        c.generateRaw = args => { activity.calls++; return send(args); };
    }""")
    page.set_viewport_size({'width': 360, 'height': 780})
    expect(status('open-assistant')).to_be_in_viewport()
    expect(status('add')).to_be_in_viewport()
    shot('status-empty')
    click('status-open-assistant')
    expect(status('tab-generate')).to_have_attribute('aria-selected', 'true')
    picks = [status('default-' + part + '-0') for part in ('character','persona','book')]
    for box in picks:
        expect(box).to_be_checked()
        expect(box).to_be_in_viewport()
    expect(status('generate')).to_be_in_viewport()
    base['fits'](page)
    assert page.evaluate('activity') == {'reads':[], 'calls':0}
    shot('status-generate')
    click('status-generate')
    for token in ('刚认识的旅人','随身携带纸笔','列车还没有出发','白色的灯塔'):
        expect(tid('consent-preview')).to_contain_text(token)
    assert page.evaluate('activity') == {'reads':['旅行手册'], 'calls':0}
    click('consent-cancel')
    expect(status('request-notice')).to_have_attribute('role', 'status')
    expect(status('request-notice')).to_contain_text('未发送')
    expect(tid('progress-notice')).not_to_contain_text('已取消')
    for box in picks:
        expect(box).to_be_checked()
    assert page.evaluate('activity.calls') == 0
    print('PASS S01 empty to generation consent in two clicks, zero preload, cancel preserves choices')

    picks[0].uncheck()
    picks[1].uncheck()
    text = preview()
    for token in ('刚认识的旅人','随身携带纸笔','林岚','example.png','旅行手册'):
        assert token not in text, token
    assert '白色的灯塔' in text
    click('status-default-book-0-open')
    status('default-book-0-search').fill('灯塔')
    click('status-default-book-0-none')
    text = preview()
    assert '列车还没有出发' in text and '白色的灯塔' not in text
    click('status-materials-toggle')
    click('status-materials-toggle')
    click('status-default-book-0-open')
    click('status-generate')
    click('consent-yes')
    expect(status('new-preview')).to_contain_text('旅途')
    expect(status('request-notice')).to_have_count(0)
    expect(tid('progress-notice')).not_to_contain_text('已取消')
    expect(tid('progress-save')).to_be_disabled()
    click('status-apply')
    click('consent-yes')
    expect(status('tab-edit')).to_have_attribute('aria-selected', 'true')
    expect(tid('progress-state')).to_contain_text('未保存')
    tab('view')
    plain()
    expect(status('tab-edit')).to_have_attribute('data-draft', '')
    expect(status('home')).to_contain_text('白色的灯塔')
    tab('edit')
    click('progress-save')
    expect(tid('progress-state')).to_contain_text('已保存')
    tab('view')
    plain()
    expect(status('home')).to_contain_text('白色的灯塔')
    shot('status-home')
    assert page.evaluate('activity.calls') == 1
    print('PASS S02 editable source subset, no hidden role or file, consent, apply, save, view')

    page.set_viewport_size({'width':320, 'height':640})
    tab('generate')
    expect(status('mode')).to_have_value('update')
    for i in range(4):
        expect(status('source-' + str(i))).to_be_checked()
    expect(status('include-settings')).not_to_be_checked()
    expect(status('include-latest')).to_be_checked()
    assert '随身携带纸笔' not in preview()
    status('include-settings').check()
    for key in ('character','persona','book'):
        status('default-' + key + '-0').uncheck()
    status('instructions').fill('按我这一条要求更新。')
    tab('history')
    expect(tid('progress-pin')).to_be_visible()
    tid('progress-name').fill('行前')
    click('progress-pin')
    expect(tid('progress-title-0')).to_have_text('行前')
    tab('generate')
    for box in picks:
        expect(box).not_to_be_checked()
    text = preview()
    assert '按我这一条要求更新' in text and '随身携带纸笔' not in text
    tab('history')
    click('progress-versions')
    click('progress-back-editor')
    expect(status('tab-edit')).to_have_attribute('aria-selected', 'true')
    tab('settings')
    status('tab-settings').press('Home')
    plain()
    status('tab-view').press('ArrowRight')
    expect(status('tab-edit')).to_have_attribute('aria-selected','true')
    tab('view')
    print('PASS S03 defaults for existing fields, history preserves opt-outs and instructions, keyboard')

    page.set_viewport_size({'width':1160, 'height':900})
    click('nav-home')
    click('open-status')
    plain()
    shot('status-desktop')
    base['open_room'](page, 'b')
    click('nav-market')
    click('install-status')
    click('open-status')
    plain()
    expect(status('open-assistant')).to_be_visible()
    tab('generate')
    expect(status('instructions')).to_have_value('')
    expect(status('source-0')).to_have_count(0)
    base['open_room'](page,'a')
    click('nav-home')
    click('open-status')
    plain()
    expect(status('home')).to_contain_text('旅途')
    assert page.evaluate('activity.calls') == 1
    print('PASS S04 fresh windows open on status, isolated chat starts empty and first chat restores')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    parser.add_argument('--workspace', action='store_true')
    parser.add_argument('--screenshots', action='store_true')
    args = parser.parse_args()
    with base['local_preview'](args.workspace) as source, sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
                                    args=['--mute-audio','--disable-background-networking','--disable-sync'])
        ctx = browser.new_context(offline=True, viewport={'width':1160,'height':900})
        ctx.set_default_timeout(5500)
        errors = []
        ctx.route('http**://**/*', lambda route:(errors.append(route.request.url),route.abort()))
        ctx.add_init_script(base['base']['SPEECH'])
        page = ctx.new_page()
        page.on('pageerror', lambda exc:errors.append(str(exc)))
        page.on('dialog', lambda dialog:dialog.accept())
        try:
            page.goto(source.as_uri())
            expect(page.get_by_test_id('install-writing')).to_be_visible()
            exercise(page, args.screenshots)
            assert not errors, errors
        except Exception:
            print(errors,page.locator('#amin-platform .window').inner_text(timeout=1000)[:800])
            base['shot'](page,'status-diagnostics',args.screenshots)
            raise
        finally:
            ctx.close()
            browser.close()


if __name__ == '__main__':
    main()
