"""Turn history, automatic review and candidate rollback in disposable offline profiles."""
from pathlib import Path
import runpy
import argparse

from playwright.sync_api import expect, sync_playwright

base = runpy.run_path(str(Path(__file__).with_name('test-linkage-browser.py')))
room = base['open_room']


def app(page, name):
    if page.get_by_test_id('launcher').get_attribute('aria-expanded') == 'false':
        page.get_by_test_id('launcher').click()
    base['app'](page, name)


def last(page):
    return page.locator('#chat .mes').last.get_by_test_id('floor-summary')


def show_turn(page, index=-1):
    launcher = page.get_by_test_id('launcher')
    if launcher.get_attribute('aria-expanded') == 'true':
        page.get_by_test_id('nav-home').click()
        page.get_by_test_id('minimize').click()
    row = page.locator('#chat .mes').nth(index)
    key = row.get_by_test_id('floor-summary')
    pane = row.locator('.amin-floor-stack > [data-floor-window="summary"]')
    if key.get_attribute('aria-expanded') == 'true':
        key.click()
        expect(pane).to_be_hidden()
    key.click()
    expect(pane.get_by_test_id('turn-view')).to_be_visible()
    expect(key).to_have_attribute('aria-expanded', 'true')
    expect(launcher).to_have_attribute('aria-expanded', 'false')


def exercise(page):
    tid = page.get_by_test_id
    click = lambda key: tid(key).click()
    yes = lambda: click('consent-yes')
    value = tid('status-value-0-0')

    def change(n):
        value.fill(str(n))
        click('progress-save')
        expect(tid('progress-notice')).to_contain_text('已保存到当前进度')

    room(page)
    original = page.locator('#chat .mes_text').all_text_contents()
    app(page, 'linkage')
    click('link-start')
    yes()
    click('link-all')
    click('link-analyze')
    yes()
    click('link-save')
    yes()
    expect(last(page)).to_contain_text('重生成沿用楼前')
    show_turn(page)
    expect(tid('turn-view')).to_contain_text('我花了30元买了一张船票')
    tid('turn-view').locator('summary').first.click()
    expect(tid('turn-view')).to_contain_text('船票')
    click('turn-undo')
    expect(tid('consent-preview')).to_contain_text('背包与账本')
    click('consent-cancel')
    expect(tid('turn-undo')).to_be_visible()
    print('PASS F01 支付和取票有原文依据，预览取消不撤销')

    app(page, 'status')
    change(7)
    click('status-tab-history')
    click('status-refresh')
    expect(tid('progress-notice')).to_contain_text('核验')
    show_turn(page)
    expect(tid('turn-owners')).to_contain_text('状态面板')
    expect(tid('turn-owners')).to_contain_text('背包与账本')
    click('turn-rewind')
    expect(tid('consent-preview')).to_contain_text('背包与账本')
    expect(tid('consent-preview')).to_contain_text('7')
    yes()
    expect(tid('turn-rewind')).to_have_count(0)
    expect(last(page)).not_to_contain_text('重生成')
    app(page, 'status')
    expect(value).to_have_value('2')
    app(page, 'inventory')
    click('inventory-tab-accounts')
    expect(tid('inventory-account-0')).to_contain_text('100.00 元')
    click('inventory-tab-items')
    expect(tid('inventory-item-0')).to_have_count(0)
    show_turn(page)
    click('turn-undo')
    yes()
    expect(last(page)).to_contain_text('重生成')
    expect(tid('turn-owners')).to_contain_text('背包与账本')
    app(page, 'status')
    expect(value).to_have_value('7')
    app(page, 'inventory')
    click('inventory-tab-accounts')
    expect(tid('inventory-account-0')).to_contain_text('70.00 元')
    assert original == page.locator('#chat .mes_text').all_text_contents()
    print('PASS F02 整楼回到修改前再撤销，余额、票据和状态一起恢复，聊天不动')

    page.locator('.demo > summary').click()
    page.locator('#regenerate').click()
    expect(tid('regenerate-reminder')).to_be_visible()
    expect(tid('regenerate-reminder')).to_contain_text('背包与账本')
    expect(last(page)).to_have_count(0)
    app(page, 'status')
    expect(value).to_have_value('2')
    page.locator('#chat .choice').last.click()
    expect(tid('status-tab-view')).to_have_attribute('aria-selected', 'true')
    click('status-tab-edit')
    expect(value).to_have_value('7')
    show_turn(page)
    records = tid('turn-view').locator('[data-testid^="turn-record-"]')
    expect(records).to_have_count(4)
    records.last.locator('[data-testid^="turn-history-"]').click()
    expect(tid('progress-results')).to_contain_text('符合条件的记录 · 1 ·')
    page.locator('#advance').click()
    expect(page.locator('#chat .mes')).to_have_count(3)
    show_turn(page, 1)
    expect(tid('turn-view')).to_contain_text('历史楼层只供核对')
    expect(tid('turn-undo')).to_have_count(0)
    expect(tid('turn-rewind')).to_have_count(0)
    room(page, 'b')
    expect(tid('regenerate-reminder')).to_be_hidden()
    expect(tid('floor-summary')).to_have_count(0)
    expect(tid('turn-view')).to_have_count(0)
    print('PASS F03 重生成提示、切回原候选、定位恢复点、历史只读和切聊清理')


def proposals(page):
    room(page)
    tid = page.get_by_test_id
    click = lambda key: tid(key).click()
    app(page, 'linkage')
    click('linkage-tab-automatic')
    click('link-start')
    click('consent-yes')
    tid('link-delivery').select_option('separate')
    tid('link-field-0').select_option('review')
    click('link-authorize')
    click('consent-yes')
    expect(tid('link-off')).to_be_visible()
    page.locator('.demo > summary').click()
    page.locator('#advance').click()
    expect(last(page)).to_contain_text('待核对')
    show_turn(page)
    expect(tid('turn-pending')).to_contain_text('核对新人数')
    click('turn-review')
    expect(tid('link-review')).to_be_visible()
    click('link-ignore')
    expect(last(page)).to_have_count(0)
    app(page, 'status')
    expect(tid('status-value-0-0')).to_have_value('2')
    page.locator('#advance').click()
    expect(last(page)).to_contain_text('待核对')
    show_turn(page)
    click('turn-review')
    click('link-save')
    click('consent-yes')
    expect(last(page)).to_contain_text('本楼变更')
    expect(last(page)).not_to_contain_text('待核对')
    app(page, 'status')
    expect(tid('status-value-0-0')).to_have_value('3')
    show_turn(page)
    click('turn-undo')
    click('consent-yes')
    app(page, 'status')
    expect(tid('status-value-0-0')).to_have_value('2')
    print('PASS F04 自动建议需确认，忽略无写入，采纳后可撤销')


def first_edit(page):
    tid = page.get_by_test_id
    click = lambda key: tid(key).click()
    click('install-status')
    click('status-tab-edit')
    click('status-add')
    tid('status-name-0-0').fill('余额')
    for amount in ['100', '70']:
        tid('status-value-0-0').fill(amount)
        click('progress-save')
        expect(tid('progress-state')).to_contain_text('已保存')
    show_turn(page)
    click('turn-rewind')
    expect(page.locator('.decision')).to_contain_text('初始空白')
    click('consent-yes')
    expect(last(page)).not_to_contain_text('重生成')
    app(page, 'status')
    expect(tid('status-value-0-0')).to_have_count(0)
    click('progress-undo')
    click('consent-yes')
    expect(tid('status-value-0-0')).to_have_value('70')
    print('PASS F05 第一条进度可以回到空白，反向恢复仍得 70')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--workspace', action='store_true')
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    args = parser.parse_args()
    with base['local_preview'](args.workspace) as preview, sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
                                    args=['--mute-audio', '--disable-background-networking', '--disable-sync'])
        try:
            for case in (exercise, proposals, first_edit):
                context = browser.new_context(offline=True, viewport={'width': 1440, 'height': 920})
                context.set_default_timeout(5500)
                errors = []
                for pattern in ['https://**/*', 'http://**/*']:
                    context.route(pattern, lambda route: (errors.append(route.request.url), route.abort()))
                page = context.new_page()
                page.on('pageerror', lambda exc: errors.append(str(exc)))
                try:
                    page.goto(preview.as_uri())
                    expect(page.get_by_test_id('install-writing')).to_be_visible()
                    case(page)
                    assert not errors, errors
                except Exception:
                    print(case.__name__, errors, page.locator('#amin-platform .window').inner_text(timeout=1000)[:640])
                    raise
                finally:
                    context.close()
        finally:
            browser.close()


if __name__ == '__main__':
    main()
