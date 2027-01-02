"""Shared ability definitions and chat-local effects in a disposable offline preview."""
import argparse
import hashlib
from pathlib import Path
import runpy

from playwright.sync_api import expect, sync_playwright

suite = runpy.run_path(str(Path(__file__).with_name('test-linkage-browser.py')))
SHARED = '辨认路标'
ORIGINAL = '沿旧路寻找石碑的完整说明'
RULE = '夜间仍能认出石碑上的字'
LOCAL = '书房暗格'
ALICE, BOB = '甲站守卫', '乙室管理员'


def exercise(page):
    shell = page.locator('#amin-platform')
    tid = shell.get_by_test_id
    click = lambda key: tid(key).click()
    yes = lambda: click('consent-yes')
    editor = tid('effects-editor')
    preview = tid('consent-preview')
    search = tid('effects-skill-search')

    def enter(room, install=False):
        suite['open_room'](page, room)
        if install:
            click('install-effects')
        else:
            suite['app'](page, 'effects')
        expect(tid('effects-library')).to_be_visible()

    def library(scope):
        click('effects-library')
        click('effects-scope-' + scope)
        search.fill('')

    def create(name, original, rule):
        click('effects-new')
        for key, text in [('name', name), ('original', original), ('rule', rule), ('scope', '附近')]:
            tid('effects-' + key).fill(text)
        tid('effects-mode').select_option('direct')
        click('effects-save-skill')
        expect(search).to_be_visible()
        expect(editor).to_contain_text(name)

    def launch(person, notify):
        expect(tid('effects-use-user')).to_have_value('')
        expect(tid('effects-use-mode')).to_have_value('direct')
        expect(tid('effects-use-rule')).to_have_value(RULE)
        expect(tid('effects-use-notify')).not_to_be_checked()
        tid('effects-use-user').fill(person)
        if notify:
            tid('effects-use-notify').check()
        click('effects-activate')
        expect(preview).to_contain_text(SHARED)
        expect(preview).to_contain_text(person)
        yes()
        expect(tid('progress-state')).to_contain_text('未保存')
        click('progress-save')
        expect(tid('progress-notice')).to_contain_text('已保存到当前进度')
        expect(editor).to_contain_text('1 条生效')
        expect(editor).to_contain_text(person)

    def grant_reminder():
        click('effects-preview')
        tid('effects-enabled').check()
        click('effects-save-prefs')
        expect(editor).to_contain_text('面板已开启')
        click('progress-prompt')
        expect(preview).to_contain_text(ALICE)
        expect(preview).to_contain_text(RULE)
        expect(preview).not_to_contain_text(ORIGINAL)
        yes()
        expect(tid('progress-prompt')).to_have_attribute('aria-pressed', 'true')

    expect(tid('install-effects')).to_be_visible()
    click('install-effects')
    click('effects-library')
    expect(tid('effects-scope-shared')).to_be_visible()
    create(SHARED, ORIGINAL, RULE)
    click('effects-scope-local')
    expect(editor).not_to_contain_text(SHARED)
    click('effects-scope-shared')
    expect(editor).to_contain_text(SHARED)
    click('effects-launch-0')
    launch(ALICE, True)
    grant_reminder()
    print('PASS S01 new definition defaults to shared, effect and prompt permission saved in A')

    enter('b', install=True)
    expect(editor).to_contain_text('0 条生效')
    expect(editor).not_to_contain_text(ALICE)
    expect(tid('progress-prompt')).to_have_attribute('aria-pressed', 'false')
    expect(tid('effects-quick-0')).to_contain_text(SHARED)
    click('effects-quick-0')
    launch(BOB, False)
    click('effects-preview')
    expect(tid('effects-enabled')).not_to_be_checked()
    expect(editor).to_contain_text('符合条件 0 条')
    library('local')
    create(LOCAL, '仅在书房保留的定义', '只有书房能看见')
    click('effects-scope-shared')
    expect(editor).not_to_contain_text(LOCAL)
    expect(editor).to_contain_text(SHARED)
    click('effects-records')
    page.locator('#chat .choice').last.click()
    expect(tid('progress-source')).to_contain_text('候选 2/2')
    expect(editor).to_contain_text('0 条生效')
    expect(editor).not_to_contain_text(BOB)
    page.locator('#chat .choice').last.click()
    expect(tid('progress-source')).to_contain_text('候选 1/2')
    expect(editor).to_contain_text(BOB)
    print('PASS S02 B launches directly, separate users, grants, reminders, candidate and local library')

    enter('j')
    expect(editor).to_contain_text('听懂鸟语')
    library('local')
    expect(editor).not_to_contain_text(LOCAL)
    expect(editor).not_to_contain_text(SHARED)
    click('effects-publish-library')
    expect(preview).to_contain_text('听懂鸟语')
    click('consent-cancel')
    click('effects-scope-shared')
    expect(editor).not_to_contain_text('听懂鸟语')
    click('effects-scope-local')
    click('effects-publish-library')
    yes()
    click('effects-scope-shared')
    expect(editor).to_contain_text('听懂鸟语')
    click('effects-scope-local')
    expect(editor).to_contain_text('听懂鸟语')
    print('PASS S03 old harbor library copied only after consent, original retained')

    enter('a')
    expect(editor).to_contain_text(ALICE)
    expect(editor).not_to_contain_text(BOB)
    expect(editor).not_to_contain_text(LOCAL)
    expect(tid('progress-prompt')).to_have_attribute('aria-pressed', 'true')
    library('shared')
    expect(editor).to_contain_text('听懂鸟语')
    click('effects-books')
    tid('effects-book').select_option(value='["file","旅行手册"]')
    tid('effects-select-book-0').check()
    click('effects-book-save')
    expect(search).to_be_visible()
    expect(editor).to_contain_text('末班车')
    expect(editor).not_to_contain_text('码头北侧有一座白色的灯塔')
    click('effects-scope-local')
    expect(editor).not_to_contain_text('末班车')
    page.reload()
    expect(tid('open-effects')).to_be_visible()
    enter('b')
    expect(editor).to_contain_text(BOB)
    expect(editor).not_to_contain_text(ALICE)
    library('local')
    expect(editor).to_contain_text(LOCAL)
    expect(editor).not_to_contain_text('末班车')
    click('effects-scope-shared')
    expect(editor).to_contain_text('末班车')
    expect(editor).to_contain_text('听懂鸟语')
    expect(editor).not_to_contain_text(LOCAL)
    print('PASS S04 selected world entry available after reload in B, local definitions retained')

    click('nav-home')
    tid('desktop-search').fill('末班车')
    click('search-data')
    expect(preview).to_contain_text('末班车')
    yes()
    expect(tid('result-effects')).to_be_visible()
    locate = tid('locate-effects-0')
    locate.locator('xpath=ancestor::details[1]').locator('summary').first.click()
    locate.click()
    expect(tid('effects-focused')).to_be_visible()
    expect(tid('effects-focused').locator('..')).to_contain_text('末班车')
    page.set_viewport_size({'width': 320, 'height': 760})
    click('effects-scope-shared')
    search.fill(SHARED)
    suite['fits'](page)
    click('effects-edit-0')
    expect(tid('effects-original')).to_have_value(ORIGINAL)
    tid('effects-rule').fill('新规则仅用于之后发动')
    suite['fits'](page)
    click('effects-save-skill')
    expect(editor).to_contain_text('新规则仅用于之后发动')
    search.fill(SHARED)
    discard = tid('effects-delete-0')
    discard.locator('xpath=ancestor::details[1]').locator('summary').first.click()
    discard.click()
    expect(preview).to_contain_text(SHARED)
    yes()
    expect(tid('effects-launch-0')).to_have_count(0)
    expect(tid('effects-manager')).to_be_hidden()
    click('effects-filter-tools')
    expect(tid('effects-filter-tools')).to_have_attribute('aria-expanded', 'true')
    tid('effects-view').select_option('deleted')
    expect(editor).to_contain_text(SHARED)
    suite['fits'](page)
    click('effects-purge-0')
    expect(preview).to_contain_text(SHARED)
    click('consent-cancel')
    click('effects-restore-0')
    expect(tid('effects-restore-0')).to_have_count(0)
    tid('effects-view').select_option('visible')
    search.fill(SHARED)
    expect(tid('effects-launch-0')).to_be_visible()
    click('effects-records')
    expect(editor).to_contain_text(BOB)
    expect(editor).to_contain_text(RULE)
    expect(editor).not_to_contain_text('新规则仅用于之后发动')
    print('PASS S05 desktop search locates a shared definition, narrow editing, recycle and restore preserve active effects')

    page.set_viewport_size({'width': 1280, 'height': 900})
    enter('a')
    expect(editor).to_contain_text(ALICE)
    expect(editor).not_to_contain_text(BOB)
    click('effects-preview')
    expect(tid('effects-enabled')).to_be_checked()
    expect(editor).to_contain_text(RULE)
    expect(editor).not_to_contain_text('新规则仅用于之后发动')
    library('shared')
    search.fill(SHARED)
    click('effects-launch-0')
    expect(tid('effects-use-rule')).to_have_value('新规则仅用于之后发动')
    expect(tid('effects-use-user')).to_have_value('')
    print('PASS S06 A sees revised definition on next launch, previous snapshot and reminder unchanged')


def simultaneous(page, other, source):
    """Real IndexedDB and BroadcastChannel. Both chats edit the same saved skill."""
    other.goto(source.as_uri())
    suite['open_room'](other, 'g')
    group = other.locator('#amin-platform').get_by_test_id
    group('install-effects').click()
    expect(group('effects-editor')).to_contain_text('0 条生效')
    expect(group('progress-prompt')).to_have_attribute('aria-pressed', 'false')
    for view in (page, other):
        t = view.locator('#amin-platform').get_by_test_id
        t('effects-library').click()
        t('effects-scope-shared').click()
        t('effects-skill-search').fill(SHARED)
        t('effects-edit-0').click()
        expect(t('effects-rule')).to_have_value('新规则仅用于之后发动')

    first = page.locator('#amin-platform').get_by_test_id
    first('effects-rule').fill('还没保存的车站修改')
    group('effects-rule').fill('海边群聊先确认的修改')
    group('effects-save-skill').click()
    expect(group('effects-editor')).to_contain_text('海边群聊先确认的修改')
    expect(page.locator('#amin-platform')).to_contain_text('共用库已在其他窗口更新')
    expect(first('effects-rule')).to_have_value('还没保存的车站修改')
    first('effects-save-skill').click()
    expect(first('progress-notice')).to_contain_text('未覆盖')
    expect(first('effects-rule')).to_have_value('还没保存的车站修改')
    first('effects-library').click()
    first('consent-yes').click()
    first('effects-shared-reload').click()
    expect(first('effects-editor')).to_contain_text('海边群聊先确认的修改')
    expect(first('effects-editor')).not_to_contain_text('还没保存的车站修改')
    first('effects-records').click()
    expect(first('effects-editor')).to_contain_text(ALICE)
    expect(first('effects-editor')).to_contain_text(RULE)
    expect(first('effects-editor')).not_to_contain_text('海边群聊先确认的修改')
    expect(first('progress-prompt')).to_have_attribute('aria-pressed', 'true')
    print('PASS S07 simultaneous group and individual editors keep input, reject stale save and preserve local progress')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    args = parser.parse_args()
    source = suite['SOURCE']
    print(source.name, hashlib.sha256(source.read_bytes()).hexdigest())
    with sync_playwright() as pw:
        errors = []
        browser = pw.chromium.launch(executable_path=args.browser, headless=True,
            args=['--mute-audio', '--disable-background-networking', '--disable-sync', '--disable-extensions'])
        context = browser.new_context(offline=True, service_workers='block', viewport={'width': 1280, 'height': 900})
        try:
            context.set_default_timeout(5500)
            context.add_init_script(suite['base']['SPEECH'])
            context.route('http**://**/*', lambda route: (errors.append(route.request.url), route.abort()))
            context.route_web_socket('**/*', lambda ws: (errors.append(ws.url), ws.close()))
            page = context.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(source.as_uri())
            exercise(page)
            other = context.new_page()
            other.on('pageerror', lambda error: errors.append(str(error)))
            simultaneous(page, other, source)
            assert not errors, errors
            print('PASS zero external requests and zero uncaught page errors')
        except Exception:
            print(errors, page.locator('#amin-platform .window').inner_text(timeout=1000)[:650])
            raise
        finally:
            context.close()
            browser.close()


if __name__ == '__main__':
    main()
