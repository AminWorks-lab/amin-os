"""Offline desktop, inline and related-app round trips with real UI events."""
import argparse
from pathlib import Path
import runpy

from playwright.sync_api import expect, sync_playwright

writing = runpy.run_path(str(Path(__file__).with_name('test-writing-return-browser.py')))
base = writing['base']


def check(page, capture):
    host = page.locator('#amin-platform')
    window = host.locator('.window')
    tid = window.get_by_test_id
    app = window.get_by_test_id('content').get_by_test_id

    def click(key):
        tid(key).click()

    def answer(yes=True):
        host.get_by_test_id('consent-' + ('yes' if yes else 'cancel')).click()

    def shot(name):
        base['fits'](page)
        if capture:
            page.mouse.move(4, 4)
            window.screenshot(path=base['ROOT'] / 'dist' / ('AminOS-platform-' + base['VERSION'] + '-' + name + '.png'))

    def home():
        click('nav-home')
        expect(tid('open-characters')).to_be_visible()

    def close_others():
        while tid('close-parked').count():
            click('close-parked')
            answer()

    click('app-presets')
    click('preset-all')
    tid('preset-name').fill('全应用验证')
    click('preset-save')
    click('preset-use-0')
    expect(tid('open-writing')).to_be_visible()
    click('home-panel-character')
    expect(tid('copies-view-character')).to_have_attribute('aria-pressed', 'true')
    click('copies-new-panel-character')
    app('copies-title-0').fill('渡口守卫')
    click('progress-save')
    expect(app('progress-state')).to_contain_text('已保存')
    expect(app('copies-view-character')).to_have_attribute('aria-pressed', 'true')
    click('copies-view-world')
    click('copies-new-panel-world')
    app('copies-title-1').fill('港口约定')
    click('progress-save')
    expect(app('progress-state')).to_contain_text('已保存')
    expect(app('copies-view-world')).to_have_attribute('aria-pressed', 'true')
    expect(app('copies-card-0')).to_be_hidden()
    home()
    click('home-panel-world')
    expect(app('copies-title-1')).to_have_value('港口约定')
    expect(app('copies-card-0')).to_be_hidden()
    shot('world-panel')
    print('PASS N01 direct character and world views, correct category after save and reopen')

    app('copies-title-1').fill('未保存的约定')
    click('park-app')
    click('home-panel-character')
    expect(app('copies-view-character')).to_have_attribute('aria-pressed', 'true')
    expect(app('copies-card-1')).to_be_hidden()
    click('park-app')
    click('home-panel-world')
    expect(app('copies-title-1')).to_have_value('未保存的约定')
    click('related-characters')
    click('characters-add')
    app('characters-name').fill('程梨')
    click('related-relationships')
    expect(tid('switch-app')).to_contain_text('人物卡')
    expect(tid('switch-app-copies')).to_contain_text('资料副本')
    page.set_viewport_size({'width': 350, 'height': 740})
    shot('related-narrow')
    click('park-app')
    expect(tid('switch-app-characters')).to_be_visible()
    expect(tid('switch-app-copies')).to_be_visible()
    click('open-relationships')
    click('switch-app')
    expect(app('characters-name')).to_have_value('程梨')
    click('progress-save')
    expect(app('progress-state')).to_contain_text('已保存')
    click('switch-app-copies')
    expect(app('progress-newer')).to_be_visible()
    expect(app('copies-title-1')).to_have_value('未保存的约定')
    click('progress-reopen')
    expect(app('progress-newer')).to_be_hidden()
    expect(app('progress-state')).to_contain_text('未保存')
    click('copies-view-world')
    expect(app('copies-title-1')).to_have_value('未保存的约定')
    click('progress-save')
    expect(app('progress-state')).to_contain_text('已保存')
    close_others()
    print('PASS N02 three-window return, fresh progress notice and explicit reload preserve draft')

    page.set_viewport_size({'width': 1160, 'height': 920})
    home()
    click('open-writing')
    app('writing-draft').fill('桌面正文')
    click('related-reading')
    app('reading-text').fill('独立朗读内容')
    click('related-writing')
    expect(app('writing-draft')).to_have_value('桌面正文')
    click('switch-app')
    expect(app('reading-text')).to_have_value('独立朗读内容')
    click('switch-app')
    close_others()
    click('open-latest-floor')
    latest = page.locator('#chat .mes').last
    inline = latest.locator('[data-floor-window="amin.writing"]')
    expect(inline).to_be_visible()
    assert inline.evaluate("el=>el.closest('.mes') && !el.closest('.mes_text')")
    expect(window).to_be_hidden()
    inside = inline.get_by_test_id
    inside('writing-draft').fill('只在楼内')
    inside('inline-desktop').click()
    expect(window).to_be_visible()
    expect(app('writing-draft')).to_have_value('桌面正文')
    click('open-latest-floor')
    expect(inside('writing-draft')).to_have_value('只在楼内')
    expect(inline).to_have_count(1)
    inside('inline-close').click()
    host.get_by_test_id('launcher').click()
    expect(app('writing-draft')).to_have_value('桌面正文')
    print('PASS N03 desktop to latest and back, no repeated panel, independent drafts')

    home()
    click('open-ai')
    app('ai-name').fill('新连接别名')
    click('park-app')
    click('nav-market')
    click('disable-writing')
    answer()
    expect(tid('enable-writing')).to_be_visible()
    click('switch-app')
    expect(app('ai-name')).to_have_value('新连接别名')
    expect(app('related-writing')).to_have_count(0)
    expect(tid('switch-app')).to_have_count(0)
    print('PASS N04 a disabled neighbor is removed on resume without discarding connection edits')

    click('nav-link')
    tid('prompt-library').locator('summary').click()
    for key in ('characters', 'scene', 'journal'):
        tid('prompt-library-app-amin.' + key).check()
    tid('prompt-library-name').fill('故事背景')
    click('prompt-library-save')
    answer()
    expect(tid('prompt-library-select')).to_be_visible()
    expect(tid('review-prompts')).to_have_count(0)
    base['open_room'](page, 'j')
    click('nav-link')
    tid('prompt-library').locator('summary').click()
    click('prompt-library-load')
    expect(tid('prompt-library-app-amin.scene')).to_be_checked()
    expect(tid('review-prompts')).to_have_count(0)
    click('prompt-library-apply')
    expect(host.get_by_test_id('consent-preview')).to_contain_text('钟楼')
    expect(host.get_by_test_id('consent-preview')).not_to_contain_text('程梨')
    answer(False)
    expect(tid('review-prompts')).to_have_count(0)
    click('prompt-library-apply')
    answer()
    expect(tid('review-prompts')).to_be_visible()
    expect(tid('revoke-prompt-scene')).to_be_visible()
    base['open_room'](page, 'a')
    click('nav-link')
    expect(tid('review-prompts')).to_have_count(0)
    print('PASS N05 prompt library reuses app choices, preview and consent restricted to destination chat')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    parser.add_argument('--workspace', action='store_true')
    parser.add_argument('--screenshots', action='store_true')
    args = parser.parse_args()
    with writing['preview'](args.workspace) as source, sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
                                    args=['--mute-audio', '--disable-background-networking', '--disable-sync'])
        context = browser.new_context(offline=True, viewport={'width': 1160, 'height': 920})
        context.set_default_timeout(6000)
        context.add_init_script(base['base']['SPEECH'])
        errors = []
        context.route('http**://**/*', lambda r: (errors.append(r.request.url), r.abort()))
        page = context.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        try:
            page.goto(source.as_uri())
            expect(page.get_by_test_id('install-writing')).to_be_visible()
            check(page, args.screenshots)
            assert not errors, errors
        except Exception:
            print('Errors', errors)
            print(page.locator('#amin-platform .window').inner_text(timeout=1000)[-780:])
            raise
        finally:
            context.close()
            browser.close()


if __name__ == '__main__':
    main()
