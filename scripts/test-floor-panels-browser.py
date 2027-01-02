"""Exercise chat-scoped floor panels with the synthetic offline preview only."""
import argparse
from pathlib import Path
import runpy

from playwright.sync_api import expect, sync_playwright

base = runpy.run_path(str(Path(__file__).with_name('test-linkage-browser.py')))


def exercise(page):
    desktop = page.locator('#amin-platform').get_by_test_id
    rows = page.locator('#chat .mes')
    first, last = rows.first, rows.last
    visible = page.locator('#chat .amin-floor-stack > [data-floor-window]:visible')
    write, read, status = 'amin.writing', 'amin.reading', 'amin.status'

    def key(row, app):
        if app in ('summary', 'history'):
            return row.get_by_test_id('floor-' + app)
        return row.locator(f'[data-amin-app="{app}"]')

    def panel(row, app):
        return row.locator(f'.amin-floor-stack > [data-floor-window="{app}"]')

    def show(row, app):
        button = key(row, app)
        expect(button).to_have_attribute('aria-expanded', 'false')
        button.click()
        expect(button).to_have_attribute('aria-expanded', 'true')
        expect(panel(row, app)).to_be_visible()
        return panel(row, app).get_by_test_id

    def hidden(row, app):
        expect(panel(row, app)).to_have_attribute('hidden', '')
        expect(panel(row, app)).to_be_hidden()
        expect(key(row, app)).to_have_attribute('aria-expanded', 'false')

    def order(*expected):
        # Compare both DOM order and actual positions, including across rows.
        expect(visible).to_have_count(len(expected))
        positions = visible.evaluate_all("""nodes => nodes.map(node =>
            [node.dataset.floorWindow, node.getBoundingClientRect().top])""")
        assert [name for name, _ in positions] == list(expected), positions
        assert all(a[1] < b[1] for a, b in zip(positions, positions[1:])), positions

    def settings(current, new=None, cancel=False):
        if desktop('launcher').get_attribute('aria-expanded') == 'false':
            desktop('launcher').click()
        desktop('nav-home').click()
        desktop('desktop-edit').click()
        expect(desktop('desktop-inline')).to_be_checked()
        mode = desktop('desktop-floor-panels')
        expect(mode).to_have_value(current)
        if new:
            mode.select_option(new)
        desktop('desktop-save' if new and not cancel else 'desktop-cancel').click()
        expect(desktop('desktop-edit')).to_be_visible()
        desktop('minimize').click()
        expect(desktop('launcher')).to_have_attribute('aria-expanded', 'false')

    expect(desktop('install-writing')).to_be_visible()
    base['open_room'](page, 't')
    expect(desktop('open-writing')).to_be_visible()
    desktop('minimize').click()
    draft = show(first, write)('writing-draft')
    draft.fill('第一楼未保存的草稿')
    expect(show(last, read)('reading-text')).to_have_value('林岚和我一起上了车。我花了三十元买票，她把靠窗的位置让给了我。')
    hidden(first, write)
    order(read)
    expect(show(first, write)('writing-draft')).to_have_value('第一楼未保存的草稿')
    hidden(last, read)
    order(write)
    expect(show(last, 'summary')('turn-view')).to_contain_text('第 2 楼')
    hidden(first, write)
    order('summary')
    expect(show(last, 'history')('progress-title-0')).to_contain_text('出发前')
    hidden(last, 'summary')
    order('history')
    expect(last.get_by_test_id('floor-panels')).not_to_be_visible()
    expect(show(first, write)('writing-draft')).to_have_value('第一楼未保存的草稿')
    hidden(last, 'history')
    order(write)
    print('PASS FP01 default single across floors, history and changes, retained local draft')

    settings('single', 'multiple', cancel=True)
    settings('single', 'multiple')
    order(write)
    expect(draft).to_have_value('第一楼未保存的草稿')
    expect(show(last, status)('status-value-0-0')).to_have_text('70')
    expect(show(last, read)('reading-text')).to_have_value('林岚和我一起上了车。我花了三十元买票，她把靠窗的位置让给了我。')
    second = show(last, write)('writing-draft')
    expect(second).to_have_value('')
    second.fill('第二楼的草稿')
    order(write, status, read, write)
    fold = panel(last, status).get_by_test_id('inline-fold')
    fold.click()
    expect(fold).to_have_attribute('aria-expanded', 'false')
    fold.click()
    expect(fold).to_have_attribute('aria-expanded', 'true')
    order(write, status, read, write)
    key(last, status).click()
    hidden(last, status)
    order(write, read, write)
    expect(show(last, status)('status-value-0-0')).to_have_text('70')
    order(write, read, write, status)
    panel(last, read).get_by_test_id('inline-close').click()
    expect(panel(last, read)).to_have_count(0)
    expect(show(last, read)('reading-text')).to_be_visible()
    order(write, write, status, read)
    expect(show(last, 'summary')('turn-view')).to_contain_text('第 2 楼')
    expect(show(last, 'history')('progress-title-0')).to_contain_text('出发前')
    order(write, write, status, read, 'summary', 'history')
    print('PASS FP02 canceled settings, opening order, fold in place, toggle and close reopen last')

    batch = last.get_by_test_id('floor-panels')
    batch.click()
    expect(batch).to_have_attribute('aria-expanded', 'false')
    expect(last.locator('.amin-floor-stack')).to_be_hidden()
    order(write)
    expect(draft).to_have_value('第一楼未保存的草稿')
    batch.click()
    expect(batch).to_have_attribute('aria-expanded', 'true')
    order(write, write, status, read, 'summary', 'history')
    expect(second).to_have_value('第二楼的草稿')
    key(last, write).click()
    hidden(last, write)
    expect(show(last, write)('writing-draft')).to_have_value('第二楼的草稿')
    settings('multiple', 'single')
    expect(batch).not_to_be_visible()
    order(write)
    hidden(first, write)
    expect(second).to_be_visible()
    expect(second).to_have_value('第二楼的草稿')
    settings('single', 'multiple')
    order(write)
    expect(show(first, write)('writing-draft')).to_have_value('第一楼未保存的草稿')
    order(write, write)
    print('PASS FP03 batch affects one row only, single keeps most recent, multiple does not resurrect hidden panels')

    desktop('launcher').click()
    base['open_room'](page, 'a')
    expect(page.locator('#chat [data-floor-window]')).to_have_count(0)
    desktop('install-writing').click()
    expect(desktop('writing-draft')).to_have_value('')
    desktop('nav-market').click()
    desktop('install-reading').click()
    expect(desktop('open-reading')).to_be_visible()
    settings('single')
    expect(show(first, write)('writing-draft')).to_have_value('')
    expect(show(last, read)('reading-text')).to_have_value('林岚收起车票。“还有十分钟，去三号站台吧。”')
    hidden(first, write)
    order(read)
    page.reload()
    expect(desktop('open-writing')).to_be_visible()
    base['open_room'](page, 't')
    settings('multiple')
    expect(show(first, write)('writing-draft')).to_be_visible()
    expect(show(last, read)('reading-text')).to_be_visible()
    order(write, read)
    assert page.evaluate('speechSynthesis.spoken') == []
    print('PASS FP04 separate chat preferences and drafts, multiple persists after reload, no unsolicited speech')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    parser.add_argument('--workspace', action='store_true', help='use a disposable offline preview')
    args = parser.parse_args()
    with base['local_preview'](args.workspace) as source, sync_playwright() as p:
        if not source.is_file():
            raise FileNotFoundError(source)
        print(source.name)
        errors = []
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
                                    args=['--mute-audio', '--disable-background-networking',
                                          '--disable-sync', '--disable-extensions'])
        context = browser.new_context(offline=True, service_workers='block', viewport={'width': 1280, 'height': 920})
        try:
            context.set_default_timeout(5500)
            context.add_init_script(base['base']['SPEECH'])
            context.route('http**://**/*', lambda route: (errors.append(route.request.url), route.abort()))
            context.route_web_socket('**/*', lambda ws: (errors.append(ws.url), ws.close()))
            page = context.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(source.as_uri())
            exercise(page)
            assert not errors, errors
            print('PASS zero external requests and zero uncaught page errors')
        finally:
            context.close()
            browser.close()


if __name__ == '__main__':
    main()
