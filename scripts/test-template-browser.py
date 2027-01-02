"""Offline Edge checks for hand-picked templates. Uses only synthetic preview rooms."""
import argparse
from pathlib import Path
import runpy
import sys
import tempfile

from playwright.sync_api import expect, sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
scripts = Path(__file__).parent
base = runpy.run_path(str(scripts / 'test-linkage-browser.py'))


def exercise(page):
    tid = page.get_by_test_id
    click = lambda key: tid(key).click()

    def room(key):
        base['open_room'](page, key)

    def open_app(app, install=False):
        if install:
            click('nav-market')
            click('install-' + app)
            click('open-' + app)
        else:
            base['app'](page, app)

    def expand(name):
        if not tid(name).evaluate('el=>el.open'):
            tid(name).locator(':scope > summary').click()

    def start(install=False):
        open_app('linkage', install)
        click('link-start')
        click('consent-yes')
        expect(tid('link-field-0')).to_be_visible()

    room('j')
    start()
    click('link-all')
    expand('link-options')
    tid('link-position').select_option('after')
    click('link-limit-enabled')
    tid('link-limit').fill('3200')
    expand('link-ranges')
    tid('link-range-name').fill('手动模板甲')
    click('link-range-include')
    tid('link-range-extra').fill('请逐项核对原文依据。')
    click('link-range-save')
    expect(tid('consent-preview')).to_contain_text('请逐项核对原文依据')
    expect(tid('consent-preview')).not_to_contain_text('港口')
    click('consent-cancel')
    expect(tid('link-range-select')).to_have_count(0)
    click('link-range-save')
    click('consent-yes')
    expect(tid('link-range-select')).to_contain_text('手动模板甲')
    print('PASS M01 手动规则全文确认，取消不写入，同账号保存成功')
    room('t')
    start(install=True)
    expand('link-ranges')
    expect(tid('link-range-preview')).to_contain_text('3200')
    expect(tid('link-field-0')).to_have_value('skip')
    click('link-range-apply')
    click('consent-cancel')
    expect(tid('link-field-0')).to_have_value('skip')
    click('link-range-apply')
    click('consent-yes')
    expect(tid('link-field-0')).to_have_value('review')
    expect(tid('link-extra')).to_have_value('请逐项核对原文依据。')
    expect(tid('link-position')).to_have_value('after')
    expect(tid('link-limit')).to_have_value('3200')
    base['fits'](page)
    click('linkage-tab-automatic')
    expect(tid('link-off')).to_have_count(0)
    click('linkage-tab-view')
    expect(tid('link-field-0')).to_have_value('review')
    expect(tid('link-extra')).to_have_value('请逐项核对原文依据。')
    click('link-reset')
    click('link-start')
    click('consent-yes')
    expect(tid('link-field-0')).to_have_value('skip')
    print('PASS M02 跨聊天复制，仅本次草案，不授权自动分析或保存当前选择')

    room('j')
    open_app('ai', install=True)
    click('ai-tab-routes')
    tid('ai-route-amin.writing').select_option(index=1)
    click('ai-tab-presets')
    tid('ai-preset-name').fill('预设甲')
    click('ai-save')
    expect(tid('ai-save')).to_be_disabled()
    click('ai-tab-library')
    tid('ai-library-source').select_option(index=0)
    tid('ai-library-name').fill('共享连接甲')
    click('ai-library-save-preset')
    click('ai-library-save-apps')
    click('ai-library-new')
    expect(tid('consent-preview')).to_contain_text('预设甲')
    click('consent-cancel')
    expect(tid('ai-library-select')).to_have_count(0)
    click('ai-library-new')
    click('consent-yes')
    expect(tid('ai-library-select')).to_contain_text('共享连接甲')
    print('PASS M03 AI 连接配置库明确选择预设和分配，取消与确认')
    room('t')
    open_app('ai', install=True)
    click('ai-tab-library')
    expect(tid('ai-library-select')).to_contain_text('共享连接甲')
    expect(tid('ai-library-use-preset')).not_to_be_checked()
    expect(tid('ai-library-use-apps')).not_to_be_checked()
    click('ai-library-use-preset')
    click('ai-library-use-apps')
    click('ai-library-default')
    click('ai-library-apply')
    click('consent-cancel')
    expect(tid('ai-save')).to_be_disabled()
    click('ai-library-apply')
    click('consent-yes')
    expect(tid('ai-save')).to_be_enabled()
    click('ai-save')
    expect(tid('ai-save')).to_be_disabled()
    open_app('ai')
    expect(tid('ai-name')).to_have_value('共享连接甲')
    profile = tid('ai-profile').input_value()
    click('ai-tab-routes')
    expect(tid('ai-route-amin.writing')).to_have_value(profile)
    click('ai-tab-presets')
    expect(tid('ai-preset-name')).to_have_value('预设甲')
    print('PASS M04 复制连接取消不修改，确认后仍需保存，重开核对默认连接、分配和预设')

    def voice():
        open_app('reading')
        click('reading-tab-service')
        expect(tid('reading-provider')).to_be_visible()

    room('j')
    voice()
    tid('reading-provider').select_option('mimo-direct')
    tid('reading-voice-prompt').fill('干净明快的叙述')
    tid('reading-dialogue-emotion').select_option('温柔')
    tid('reading-mimo-key').fill('dummy-input-only')
    tid('reading-preset-name').fill('本聊讲述')
    click('reading-preset-save')
    expect(tid('reading-preset-list')).to_contain_text('本聊讲述')
    room('t')
    voice()
    expect(tid('reading-preset-list').locator('option')).to_have_count(0)
    room('j')
    voice()
    expect(tid('reading-preset-list')).to_contain_text('本聊讲述')
    tid('reading-provider').select_option('mimo-direct')
    tid('reading-mimo-key').fill('second-dummy')
    click('reading-preset-load')
    expect(tid('reading-mimo-key')).to_have_value('')
    expect(tid('reading-voice-prompt')).to_have_value('干净明快的叙述')
    expect(tid('reading-dialogue-emotion')).to_have_value('温柔')
    print('PASS M05 语音方案按聊天隔离，重开回填声线、情绪并清空凭据')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--workspace', action='store_true', help='Build only a disposable preview')
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='amin-template-') as temp, sync_playwright() as p:
        source = base['SOURCE']
        if args.workspace:
            package = runpy.run_path(str(scripts / 'package-platform.py'))
            package['preview'].__globals__['DIST'] = Path(temp)
            package['preview'](dict(package['files']()))
            source = Path(temp) / (package['BASENAME'] + '-preview.html')
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
            args=['--mute-audio', '--disable-extensions', '--disable-background-networking', '--disable-sync'])
        try:
            context = browser.new_context(offline=True, viewport={'width': 1100, 'height': 840})
            context.add_init_script(base['base']['SPEECH'])
            context.set_default_timeout(5000)
            issues = []
            for pattern in ['https://**/*', 'http://**/*']:
                context.route(pattern, lambda route: (issues.append('unexpected network request'), route.abort()))
            page = context.new_page()
            page.on('pageerror', lambda error: issues.append(str(error)))
            page.goto(source.as_uri())
            expect(page.get_by_test_id('install-writing')).to_be_visible()
            try:
                exercise(page)
                assert not issues, issues
            except Exception:
                print('Errors', issues)
                print(page.locator('#amin-platform .window').inner_text(timeout=1000)[-1500:])
                raise
            finally:
                context.close()
        finally:
            browser.close()


if __name__ == '__main__':
    main()
