"""Exercise status generation in a temporary, offline browser using only synthetic material."""
import argparse
import json
import re
import runpy
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

base = runpy.run_path(str(Path(__file__).with_name('test-linkage-browser.py')))


def exercise(page, capture):
    shell = page.locator('#amin-platform')
    tid = shell.get_by_test_id
    consent = tid('consent-preview')

    def status(key):
        return tid('status-' + key)

    def tab(key):
        status('tab-' + key).click()
        expect(status('tab-' + key)).to_have_attribute('aria-selected', 'true')
        base['fits'](page)

    def shot(label):
        base['fits'](page)
        if capture:
            page.mouse.move(2, 2)
            expect(shell.locator('.toast')).to_be_hidden(timeout=9500)
            base['shot'](page, 'status-presets-' + label, True)

    def groups():
        expect(status('new-preview')).to_be_visible()
        return re.findall('【([^】]+)】', status('new-preview').inner_text())

    def request(token):
        status('generate').click()
        expect(consent).to_contain_text(token)
        tid('consent-yes').click()

    def accept_and_save():
        status('apply').click()
        tid('consent-yes').click()
        expect(status('tab-edit')).to_have_attribute('aria-selected', 'true')
        expect(tid('progress-state')).to_contain_text('未保存')
        tid('progress-save').click()
        expect(tid('progress-state')).to_contain_text('已保存')
        tab('view')

    # Keep the preview's ordinary cast extraction. For the two edge cases
    # reverse the named reply and provide one synthetic update instead of [].
    page.evaluate(r"""() => {
        const c = SillyTavern.getContext(), send = c.generateRaw.bind(c);
        if (!c.aminPreview) throw Error('Offline preview only');
        c.characters[0].name = '夜班候车室';
        c.characters[0].data.description = '林岚负责检票，阿澈在候车室等车。';
        c.name1 = '季秋';
        window.requests = [];
        c.generateRaw = async args => {
            const data = JSON.parse(args.prompt.split('\n').at(-1));
            requests.push(data);
            const raw = await send(args);
            if (data.跟踪对象 === '指定人物')
                return JSON.stringify({groups:JSON.parse(raw).groups.reverse()});
            if (data.跟踪对象 === '已选字段')
                return JSON.stringify({edits:[{index:1,type:'text',value:'找到车票',reason:'季秋在口袋找到车票。'}]});
            return raw;
        };
    }""")
    tid('install-status').click()
    page.set_viewport_size({'width': 360, 'height': 780})
    status('open-assistant').click()
    expect(status('audience')).to_have_value('main')
    expect(status('theme')).to_have_value('adaptive')
    expect(status('user')).to_have_value('季秋')
    expect(status('role')).to_have_value('夜班候车室')
    status('theme').select_option('mystery')
    expect(status('preset-hint')).to_contain_text('线索')
    expect(status('generate')).to_be_in_viewport()
    shot('mobile')
    assert page.evaluate('requests.length') == 0
    request('悬疑调查')
    assert groups() == ['林岚', '阿澈', '季秋', '旅途']
    expect(status('new-preview')).to_contain_text('已知线索')
    expect(status('new-preview')).not_to_contain_text('夜班候车室')
    first = page.evaluate('requests[0]')
    assert first['跟踪对象'] == '主要人物' and first['用户'] == '季秋' and not first['名单']
    print('PASS SP01 single ensemble card, user at peer level, mobile presets and consent')

    page.set_viewport_size({'width': 320, 'height': 680})
    status('pick-group-1').uncheck()
    assert groups() == ['林岚', '季秋', '旅途']
    shot('subset')
    status('apply').click()
    expect(consent).not_to_contain_text('阿澈')
    tid('consent-cancel').click()
    expect(status('pick-group-1')).not_to_be_checked()
    expect(tid('progress-save')).to_be_disabled()
    accept_and_save()
    for title in ['林岚', '季秋', '旅途']:
        expect(status('home')).to_contain_text(title)
    expect(status('home')).not_to_contain_text('阿澈')
    shot('home')
    print('PASS SP02 deselect a group, cancel review, confirm only remaining groups and save')

    page.set_viewport_size({'width': 1160, 'height': 900})
    tab('generate')
    expect(status('theme')).to_have_value('mystery')
    expect(status('mode')).to_have_value('update')
    status('audience').select_option('named')
    status('generate').click()
    expect(status('request-notice')).to_contain_text('选择要更新的分组')
    assert page.evaluate('requests.length') == 1
    status('target-1').check()
    status('instructions').fill('季秋在口袋找到车票。')
    status('prompt').click()
    expect(status('prompt-text')).to_be_visible()
    preview = json.loads(status('prompt-text').input_value().splitlines()[-1])
    assert preview['名单'] == ['季秋']
    assert [(x['group'], x['name']) for x in preview['已选字段']] == [('季秋', '已知线索')]
    shot('update')
    request('季秋在口袋找到车票')
    expect(status('suggestion-preview-0')).to_contain_text('找到车票')
    assert page.evaluate('requests[1]') == preview
    status('suggestion-0').check()
    accept_and_save()
    expect(status('home')).to_contain_text('找到车票')
    expect(status('home')).to_contain_text('待确认')
    expect(status('home')).to_contain_text('灯塔')
    print('PASS SP03 empty target blocked, exact group-only request and reviewed update')

    base['open_room'](page, 'b')
    tid('nav-market').click()
    tid('install-status').click()
    tid('open-status').click()
    expect(status('open-assistant')).to_be_visible()
    tab('generate')
    expect(status('theme')).to_have_value('adaptive')
    expect(status('instructions')).to_have_value('')
    status('audience').select_option('named')
    expect(status('roster')).to_have_value('')
    status('roster').fill('阿澈、阿澈')
    status('generate').click()
    expect(status('request-notice')).to_contain_text('重名')
    assert page.evaluate('requests.length') == 2
    status('roster').fill('阿澈')
    status('include-user').click()
    status('include-user').click()
    expect(status('roster')).to_have_value('阿澈、季秋')
    status('theme').select_option('relations')
    request('人际关系')
    assert groups() == ['阿澈', '季秋']
    assert page.evaluate('requests[2].名单') == ['阿澈', '季秋']
    expect(status('new-preview')).to_contain_text('近期互动')
    shot('named')
    accept_and_save()
    expect(status('home')).not_to_contain_text('林岚')
    expect(status('home')).not_to_contain_text('找到车票')
    print('PASS SP04 reject duplicate names, add user once, reorder reversed response to roster')

    for room, theme, present, missing in [('a', 'mystery', '找到车票', '阿澈'), ('b', 'relations', '阿澈', '找到车票')]:
        base['open_room'](page, room)
        tid('nav-home').click()
        tid('open-status').click()
        expect(status('home')).to_contain_text(present)
        expect(status('home')).not_to_contain_text(missing)
        tab('generate')
        expect(status('theme')).to_have_value(theme)
        expect(status('audience')).to_have_value('selected')
        expect(status('roster')).to_have_value('')
        expect(status('target-1')).not_to_be_checked()
        expect(status('instructions')).to_have_value('')
    assert page.evaluate('requests.length') == 3
    print('PASS SP05 per-chat theme and values persist while roster, targets and instructions reset')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    parser.add_argument('--workspace', action='store_true')
    parser.add_argument('--screenshots', action='store_true')
    args = parser.parse_args()
    with base['local_preview'](args.workspace) as source, sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
                                    args=['--mute-audio', '--disable-background-networking', '--disable-sync'])
        ctx = browser.new_context(offline=True, viewport={'width': 1160, 'height': 900})
        ctx.set_default_timeout(5500)
        errors = []
        ctx.route('http**://**/*', lambda route: (errors.append(route.request.url), route.abort()))
        ctx.add_init_script(base['base']['SPEECH'])
        page = ctx.new_page()
        page.on('pageerror', lambda exc: errors.append(str(exc)))
        page.on('dialog', lambda dialog: dialog.accept())
        try:
            page.goto(source.as_uri())
            expect(page.get_by_test_id('install-writing')).to_be_visible()
            exercise(page, args.screenshots)
            assert not errors, errors
        except Exception:
            print(errors, page.locator('#amin-platform .window').inner_text(timeout=1000)[:1000])
            base['shot'](page, 'status-presets-diagnostics', args.screenshots)
            raise
        finally:
            ctx.close()
            browser.close()


if __name__ == '__main__':
    main()
