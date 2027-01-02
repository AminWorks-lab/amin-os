"""Exercise saved status, fixed checks and character shortcuts in an offline preview."""
import argparse
from pathlib import Path
import runpy

from playwright.sync_api import expect, sync_playwright

writing = runpy.run_path(str(Path(__file__).with_name('test-writing-return-browser.py')))
base = writing['base']
expand = writing['expand']


def exercise(page):
    host = page.locator('#amin-platform')
    window = host.locator('.window')
    tid = window.get_by_test_id
    app = tid('content').get_by_test_id

    def click(key):
        tid(key).click()

    def yes():
        host.get_by_test_id('consent-yes').click()

    def save():
        app('progress-save').click()
        expect(app('progress-state')).to_contain_text('已保存')

    base['open_room'](page, 'j')
    click('nav-home')
    click('open-status')
    expect(app('status-editor')).to_be_visible()
    status_pages = app('status-tab-view').count() > 0
    if status_pages:
        expect(app('status-tab-view')).to_have_attribute('aria-selected', 'true')
        click('status-tab-edit')
    balance = app('status-value-0-0')
    expect(balance).to_have_value('2')
    balance.fill('3')
    save()
    balance.fill('51')
    if status_pages:
        click('status-tab-history')
    expand(app('status-floor-records'))
    label = app('status-record-label')
    body = app('status-record-body')
    expect(label).to_contain_text('第 2 楼')
    expect(body).to_contain_text('人数 · 3')
    click('status-record-previous')
    expect(label).to_contain_text('第 1 楼')
    expect(body).to_contain_text('人数 · 2')
    expect(app('status-record-previous')).to_be_disabled()
    if not status_pages:
        expect(balance).to_have_value('51')
    click('status-record-next')
    expect(body).to_contain_text('人数 · 3')
    click('status-record-previous')
    click('status-record-latest')
    expect(body).to_contain_text('人数 · 3')
    app('status-floor-records').locator('summary').first.click()
    if status_pages:
        click('status-tab-edit')
    expect(balance).to_have_value('51')
    click('progress-discard')
    yes()
    if status_pages:
        click('status-tab-edit')
    expect(balance).to_have_value('3')
    print('PASS ST01 older, next and latest floor projections preserve a live status draft and saved head')

    click('nav-market')
    click('install-dice')
    expect(tid('open-dice')).to_be_visible()
    click('nav-home')
    click('open-effects')
    click('effects-library')
    app('effects-skill-search').fill('鸟语')
    click('effects-launch-0')
    app('effects-use-user').fill('渡口守卫')
    command = app('effects-use-command')
    command.fill('核实风向')
    click('effects-new-check')
    app('dice-mode').select_option('dnd')
    click('dice-roll')
    expect(app('dice-fixed')).to_have_text('已保存')
    if app('dice-tab-history').count():
        click('dice-tab-history')
    fixed = app('dice-history-0').inner_text()
    expect(tid('switch-app')).to_contain_text('能力面板')
    click('switch-app')
    expect(command).to_have_value('核实风向')
    expect(app('effects-use-user')).to_have_value('渡口守卫')
    click('effects-checks')
    yes()
    preview = app('effects-fixed-preview')
    expect(preview).to_contain_text('编号')
    block = preview.inner_text().split('\n编号 · ')[0]
    assert block and block in fixed, (block, fixed)
    expect(command).to_have_value('核实风向')
    click('effects-fill')
    expect(command).to_have_value('核实风向\n' + block)
    expect(app('progress-prompt')).to_have_attribute('aria-pressed', 'false')
    before = app('progress-state').inner_text()
    click('effects-activate')
    expect(host.get_by_test_id('consent-preview')).to_contain_text('渡口守卫')
    host.get_by_test_id('consent-cancel').click()
    expect(command).to_have_value('核实风向\n' + block)
    expect(app('progress-state')).to_have_text(before)
    expect(app('progress-prompt')).to_have_attribute('aria-pressed', 'false')
    click('effects-activate')
    yes()
    expect(app('effects-editor')).to_contain_text('渡口守卫')
    expect(app('progress-state')).to_contain_text('已保存')
    expect(app('progress-state')).not_to_have_text(before)
    expect(app('progress-prompt')).to_have_attribute('aria-pressed', 'true')
    click('effects-library')
    click('effects-launch-0')
    click('effects-checks')
    yes()
    expect(app('effects-editor')).to_contain_text('不能重复发动')
    expect(app('effects-fixed')).to_have_count(0)
    print('PASS ST02 dice save and return preserve activation, reuse the exact result once and respect cancellation')

    base['open_room'](page, 'b')
    click('nav-market')
    click('install-characters')
    click('install-dice')
    click('nav-home')
    click('open-characters')
    click('characters-add')
    app('characters-name').fill('小舟')
    if app('characters-tab-traits').count():
        click('characters-tab-traits')
    expand(app('characters-traits'))
    click('characters-add-traits')
    app('characters-traits-0').fill('观察')
    app('characters-kind-0').select_option('number')
    app('characters-value-0').fill('16')
    save()
    expand(app('characters-traits'))
    click('characters-check-dnd-0')
    yes()
    expect(app('dice-check-origin')).to_contain_text('小舟 · 观察 · 原值 16')
    expect(app('dice-mode')).to_have_value('dnd')
    expect(app('dice-latest')).to_have_count(0)
    base['fits'](page)
    print('PASS ST03 saved character attribute reaches D20 without importing another chat roll or rolling automatically')

    base['open_room'](page, 'j')
    click('nav-home')
    click('open-inventory')
    expect(app('inventory-add-item')).to_be_visible()
    if app('inventory-tabs').count():
        page.set_viewport_size({'width': 360, 'height': 740})
        click('inventory-add-item')
        app('inventory-owner').fill('旅客')
        app('inventory-new-name').fill('行李牌')
        click('inventory-tab-accounts')
        click('inventory-account-0-open')
        app('inventory-account-0-amount').fill('12')
        click('inventory-tab-items')
        expect(app('inventory-new-name')).to_have_value('行李牌')
        click('inventory-tab-accounts')
        expect(app('inventory-account-0-amount')).to_have_value('12')
        base['fits'](page)
        click('nav-home')
        click('open-scene')
        expect(app('scene-name')).to_have_value('钟楼')
        click('scene-tab-clock')
        app('scene-amount').fill('9')
        click('scene-tab-plans')
        click('scene-tab-clock')
        expect(app('scene-amount')).to_have_value('9')
        expand(app('scene-calendar-panel'))
        expect(app('scene-calendar')).to_be_visible()
        base['fits'](page)
        print('PASS ST04 narrow inventory and clock tabs retain unsubmitted inputs without applying transactions')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    parser.add_argument('--workspace', action='store_true')
    args = parser.parse_args()
    with writing['preview'](args.workspace) as source, sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
                                    args=['--mute-audio', '--disable-background-networking', '--disable-sync'])
        context = browser.new_context(offline=True, service_workers='block', viewport={'width': 1160, 'height': 920})
        context.set_default_timeout(6000)
        context.add_init_script(base['base']['SPEECH'])
        errors = []
        context.route('http**://**/*', lambda r: (errors.append(r.request.url), r.abort()))
        page = context.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        try:
            page.goto(source.as_uri())
            expect(page.get_by_test_id('install-writing')).to_be_visible()
            exercise(page)
            assert not errors, errors
        except Exception:
            print('Errors', errors)
            print(page.locator('#amin-platform .window').inner_text(timeout=1000)[-850:])
            raise
        finally:
            context.close()
            browser.close()


if __name__ == '__main__':
    main()
