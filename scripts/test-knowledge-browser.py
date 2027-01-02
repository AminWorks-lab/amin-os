"""Offline Edge checks for information, organizations and relationships. Uses only synthetic preview rooms."""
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

    def click(key):
        tid(key).click()

    def install(app):
        click('nav-market')
        click('install-' + app)
        click('open-' + app)
        expect(tid('progress-state')).to_be_visible()

    def show(key):
        # Expand each parent using its own summary, outermost first.
        expect(tid(key)).to_be_attached()
        parents = tid(key).locator('xpath=ancestor::details')
        for i in range(parents.count()):
            details = parents.nth(i)
            if not details.evaluate('node => node.open'):
                details.locator(':scope > summary').click()
        expect(tid(key)).to_be_visible()

    def save():
        click('progress-save')
        expect(tid('progress-state')).to_contain_text('已保存')
        expect(tid('progress-save')).to_be_disabled()

    base['open_room'](page, 'j')
    install('information')
    click('information-new')
    tid('information-kind').select_option('thing')
    expect(tid('information-tab-view')).to_have_attribute('aria-selected', 'true')
    expect(tid('information-excerpt')).to_be_hidden()
    click('information-tab-source')
    show('information-load-world')
    click('information-load-world')
    tid('information-book-pick-1').check()
    click('information-generate-fields')
    preview = tid('consent-preview')
    expect(preview).to_contain_text('码头北侧有一座白色的灯塔')
    expect(preview).not_to_contain_text('列车还没有出发')
    click('consent-cancel')
    expect(tid('information-field-pick-0')).to_have_count(0)
    click('information-generate-fields')
    click('consent-yes')
    expect(tid('information-field-pick-1')).to_be_visible()
    expect(tid('information-name')).to_have_value('')
    tid('information-field-pick-0').check()
    click('information-tab-view')
    expect(tid('information-field-pick-0')).to_be_hidden()
    click('information-tab-source')
    expect(tid('information-field-pick-0')).to_be_checked()
    click('information-take-fields')
    expect(preview).to_contain_text('旅行手册')
    expect(preview).not_to_contain_text('外观')
    click('consent-cancel')
    expect(tid('information-name')).to_have_value('')
    click('information-take-fields')
    click('consent-yes')
    expect(tid('information-name')).to_have_value('灯塔')
    expect(tid('information-tab-view')).to_have_attribute('aria-selected', 'true')
    state = page.locator('[data-testid^="information-state-"]')
    expect(state).to_have_count(1)
    expect(state).to_have_value('guess')
    expect(page.locator('[data-testid^="information-value-"]')).to_have_value('码头北侧')
    save()
    expect(tid('information-publish')).to_be_visible()
    click('information-publish')
    click('consent-yes')
    save()
    expect(tid('information-edit')).to_be_visible()
    base['fits'](page)
    print('PASS K01 信息选书、取消请求、按出处勾选、保存草稿和单独生效')

    install('organizations')
    click('organizations-tab-bulk')
    show('organizations-scope')
    tid('organizations-scope').fill('港口附近')
    tid('organizations-rule-create').fill('仅整理本地对象')
    click('organizations-save-rules')
    expect(tid('progress-notice')).to_contain_text('已保存本聊天的生成设置')
    tid('organizations-bulk-memo').fill('白帆船行准备出航。南岸潮水上涨。')
    click('organizations-bulk-generate')
    expect(preview).to_contain_text('港口附近')
    expect(preview).to_contain_text('仅整理本地对象')
    click('consent-yes')
    tid('organizations-bulk-pick-0').check()
    click('organizations-bulk-take')
    expect(preview).to_contain_text('白帆船行')
    expect(preview).not_to_contain_text('南岸')
    click('consent-yes')
    expect(tid('organizations-name')).to_have_value('白帆船行')
    save()
    click('organizations-tab-bulk')
    show('organizations-bulk-memo')
    click('organizations-bulk-load-character')
    tid('organizations-bulk-character-0').check()
    click('organizations-bulk-load-recent')
    tid('organizations-bulk-recent-0').check()
    click('organizations-tab-advice')
    click('organizations-single-load-character')
    expect(tid('organizations-single-character-0')).not_to_be_checked()
    click('organizations-single-load-recent')
    expect(tid('organizations-single-recent-0')).not_to_be_checked()
    click('organizations-tab-bulk')
    expect(tid('organizations-bulk-recent-0')).to_be_checked()
    tid('organizations-bulk-memo').fill('白帆船行准备出航。南岸潮水上涨。')
    click('organizations-bulk-generate')
    expect(preview).to_contain_text('一位刚认识的旅人')
    expect(preview).to_contain_text('我们从钟楼出发')
    expect(preview).not_to_contain_text('林岚在钟楼旁等我')
    click('consent-yes')
    expect(tid('organizations-editor')).to_contain_text('已跳过 1 项同名资料')
    click('organizations-bulk-all')
    click('organizations-bulk-take')
    click('consent-yes')
    expect(tid('organizations-name')).to_have_value('南岸')
    show('organizations-filter-name')
    tid('organizations-filter-name').fill('白帆')
    click('organizations-found-0')
    save()
    expect(tid('organizations-name')).to_have_value('白帆船行')
    expect(tid('organizations-filter-name')).to_have_value('白帆')
    base['fits'](page)
    print('PASS K02 势力本聊范围和规则、只加选中项、再次补齐与保存后保留筛选')

    install('relationships')
    tid('relationships-from').fill('林岚')
    tid('relationships-to').fill('阿澈')
    tid('relationships-type').fill('合作')
    click('relationships-add')
    click('relationships-reverse')
    tid('relationships-edit-attitude').fill('愿意同行')
    click('relationships-tab-rules')
    save()
    expect(tid('relationships-tab-rules')).to_have_attribute('aria-selected', 'true')
    click('relationships-tab-view')
    tid('relationships-focus').select_option(index=1)
    tid('relationships-filter-direction').select_option('in')
    tid('relationships-search').fill('同行')
    expect(tid('relationships-graph').locator('polygon')).to_have_count(1)
    tid('relationships-matches').select_option(index=1)
    expect(tid('relationships-edit-attitude')).to_have_value('愿意同行')
    click('relationships-new-from')
    expect(tid('relationships-tab-new')).to_have_attribute('aria-selected', 'true')
    expect(tid('relationships-from-id').locator('option:checked')).to_contain_text('林岚')
    tid('relationships-to').fill('阿澈')
    click('relationships-reuse-to-1')
    expect(tid('relationships-to-id').locator('option:checked')).to_contain_text('阿澈')
    expect(tid('progress-save')).to_be_disabled()
    base['fits'](page)
    print('PASS K03 关系图方向和关键词匹配，快速录入和同名复用不改进度')

    base['open_room'](page, 't')
    install('organizations')
    click('organizations-tab-bulk')
    show('organizations-scope')
    expect(tid('organizations-scope')).to_have_value('')
    expect(tid('organizations-rule-create')).to_have_value('')
    expect(tid('organizations-select')).to_have_count(0)
    base['open_room'](page, 'j')
    base['app'](page, 'organizations')
    click('organizations-tab-bulk')
    show('organizations-scope')
    expect(tid('organizations-scope')).to_have_value('港口附近')
    expect(tid('organizations-rule-create')).to_have_value('仅整理本地对象')
    expect(tid('organizations-select').locator('option')).to_have_count(2)
    print('PASS K04 切换聊天隔离设置和进度，切回恢复两份对象和原规则')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--workspace', action='store_true', help='Build only a disposable preview')
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='amin-knowledge-') as temp, sync_playwright() as p:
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
