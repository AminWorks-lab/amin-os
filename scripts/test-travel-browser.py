"""Offline packaged UI regression, disposable browser contexts and synthetic rooms only."""
import argparse
import hashlib
from pathlib import Path
import re
import runpy

from playwright.sync_api import expect, sync_playwright

suite = runpy.run_path(str(Path(__file__).with_name('test-linkage-browser.py')))
VERSION = suite['VERSION']
app, room, fits = suite['app'], suite['open_room'], suite['fits']


def check_version(page):
    state = page.get_by_test_id('progress-state')
    expect(state).to_contain_text('已保存')
    return int(re.search(r'版本\s*(\d+)', state.inner_text()).group(1))


def save(page):
    tid = page.get_by_test_id
    tid('progress-save').click()
    expect(tid('progress-notice')).to_contain_text('已保存到当前进度')
    return check_version(page)


def swipe(page, number):
    page.locator('#chat .choice').last.click()
    expect(page.get_by_test_id('progress-source')).to_contain_text(f'候选 {number}/2')


def ticket(page):
    tid = page.get_by_test_id
    room(page, 't')
    app(page, 'status')
    tid('status-tab-edit').click()
    amount = tid('status-value-0-0')
    expect(amount).to_have_value('70')
    swipe(page, 2)
    tid('status-tab-edit').click()
    expect(amount).to_have_value('100')
    swipe(page, 1)
    tid('status-tab-edit').click()
    expect(amount).to_have_value('70')
    tid('status-tab-history').click()
    expect(tid('progress-load-0')).to_be_visible()
    tid('progress-load-0').click()
    expect(tid('consent-preview')).to_contain_text('初识')
    tid('consent-yes').click()
    tid('status-tab-edit').click()
    expect(amount).to_have_value('100')
    tid('progress-undo').click()
    tid('consent-yes').click()
    expect(amount).to_have_value('70')
    print('PASS T01 车票示例两个候选余额独立，读取出发前与撤销均可回读')


def create_effect(page):
    tid = page.get_by_test_id
    click = lambda k: tid(k).click()
    app(page, 'effects')
    expect(tid('effects-editor')).to_contain_text('听懂鸟语')
    tid('effects-clock').locator('xpath=ancestor::details[1]').locator('summary').first.click()
    click('effects-sample-clock')
    expect(tid('consent-preview')).to_contain_text('场景与时间')
    click('consent-yes')
    expect(tid('effects-clock')).to_have_value('510')
    click('effects-advance')
    click('consent-yes')
    expect(tid('progress-notice')).to_contain_text('已核对剧情时间')
    before = check_version(page)
    click('effects-library')
    click('effects-new')
    for key, val in [('name','海风护符'),('original','不应进入旅行预览的原文'),('scope','码头'),('duration','10'),
                     ('rule','临时规则：潮声能盖住脚步声')]:
        tid('effects-' + key).fill(val)
    tid('effects-mode').select_option('direct')
    click('effects-save-skill')
    click('effects-launch-1')
    tid('effects-use-user').fill('旅人')
    expect(tid('progress-prompt')).to_have_attribute('aria-pressed', 'false')
    click('effects-activate')
    expect(tid('consent-preview')).to_contain_text('海风护符')
    click('consent-yes')
    expect(tid('progress-prompt')).to_have_attribute('aria-pressed', 'true')
    version = check_version(page)
    assert version == before + 1, (before, version)
    click('effects-preview')
    expect(tid('effects-editor')).to_contain_text('正文记录 · 2 条')
    expect(tid('effects-editor')).to_contain_text('临时规则：潮声能盖住脚步声')
    expect(tid('effects-editor')).to_contain_text('听懂鸟语')
    expect(tid('effects-editor')).not_to_contain_text('不应进入旅行预览的原文')
    print('PASS T02 港口核对分钟自动保存，发动限时效果一次确认即保存并授权正文')
    return version


def choose_trip(page, effects):
    tid = page.get_by_test_id
    click = lambda k: tid(k).click()
    app(page,'map')
    expect(tid('map-current')).to_contain_text('钟楼')
    before = check_version(page)
    click('map-tab-travel')
    tid('map-destination').select_option(label='东港')
    expect(tid('map-trip-open')).to_have_count(0)
    click('map-route-0')
    click('map-trip-open')
    expect(tid('consent-preview')).to_contain_text('场景与时间')
    if effects:
        expect(tid('consent-preview')).to_contain_text('能力面板')
    else:
        expect(tid('consent-preview')).not_to_contain_text('能力面板')
    click('consent-yes')
    expect(tid('map-duration')).to_have_value('10')
    if effects:
        expect(tid('map-expiry-list')).to_be_empty()
        click('map-expiry')
        result = tid('map-expiry-list')
        expect(result).to_contain_text('10 分钟后 · 海风护符')
        for excluded in ['临时规则', '听懂鸟语', '不应进入旅行预览的原文','旅人']:
            expect(result).not_to_contain_text(excluded)
        tid('map-duration').fill('9')
        expect(result).to_be_empty()
        click('map-expiry')
        expect(result).to_contain_text('途中没有')
        tid('map-duration').fill('10')
        click('map-expiry')
        expect(result).to_contain_text('海风护符')
    else:
        expect(tid('map-expiry')).to_have_count(0)
    fits(page)
    click('map-trip')
    expect(tid('consent-preview')).to_contain_text('东港')
    expect(tid('consent-preview')).to_contain_text('场景与时间')
    expect(tid('consent-preview')).not_to_contain_text('临时规则')
    click('consent-cancel')
    expect(tid('map-current')).to_contain_text('钟楼')
    assert check_version(page) == before
    click('map-trip')
    click('consent-yes')
    expect(tid('map-current')).to_contain_text('东港')
    after = check_version(page)
    assert after == before + 1, (before, after)
    return after


def scene(page, where, at, version=None):
    tid = page.get_by_test_id
    app(page,'scene')
    expect(tid('scene-summary')).to_contain_text(where)
    expect(tid('scene-summary')).to_contain_text(at)
    if version is not None:
        assert check_version(page) == version
    fits(page)


def harbor(page):
    tid = page.get_by_test_id
    room(page, 'j')
    original = create_effect(page)
    version = choose_trip(page, True)
    assert version == original + 1
    scene(page,'东港','08:40',version)
    swipe(page,2)
    expect(tid('scene-summary')).to_contain_text('钟楼')
    expect(tid('scene-summary')).to_contain_text('08:30')
    app(page,'map')
    expect(tid('map-current')).to_contain_text('钟楼')
    expect(tid('progress-state')).to_contain_text('继承')
    swipe(page,1)
    expect(tid('map-current')).to_contain_text('东港')
    assert check_version(page) == version
    print('PASS T03 只读核对到期、改时长、取消、同版本抵达，另一候选无串写', version)
    page.reload()
    room(page, 'j')
    scene(page,'东港','08:40',version)
    tid('progress-undo').click()
    expect(tid('consent-preview')).to_contain_text('钟楼')
    tid('consent-yes').click()
    expect(tid('scene-summary')).to_contain_text('08:30')
    expect(tid('scene-summary')).to_contain_text('钟楼')
    undone = check_version(page)
    app(page,'map')
    expect(tid('map-current')).to_contain_text('钟楼')
    assert check_version(page) == undone
    print('PASS T04 重载保留旅行，从场景撤销同步恢复地图和时间', undone)
    version = choose_trip(page, True)
    scene(page,'东港','08:40',version)
    app(page,'effects')
    expect(tid('effects-editor')).to_contain_text('海风护符')
    expect(tid('effects-editor')).to_contain_text('【到期】海风护符')
    tid('effects-preview').click()
    expect(tid('effects-story-text')).to_contain_text('已到期 · 仅历史')
    expect(tid('effects-story-text')).to_contain_text('海风护符')
    app(page,'inventory')
    tid('inventory-tab-accounts').click()
    expect(tid('inventory-account-0')).to_contain_text('100.00 元')
    page.locator('.demo > summary').click()
    page.locator('#advance').click()
    text = page.locator('#prompt-result pre')
    expect(text).to_contain_text('听懂鸟语')
    expect(text).to_contain_text('海风护符')
    expect(text).to_contain_text('已到期 · 仅历史')
    expect(text).to_contain_text('临时规则：潮声能盖住脚步声')
    expect(text).not_to_contain_text('不应进入旅行预览的原文')
    assert text.text_content().count('使用者能听懂身边海鸟的叫声。') == 1
    print('PASS T05 抵达后到期能力仅作为历史进入下一楼，保留有效能力，无额外扣款或自动解除')


def fresh(page):
    tid = page.get_by_test_id
    for name in ['scene','map']:
        tid('nav-market').click()
        tid('install-' + name).click()
        app(page,name)
        if name == 'scene':
            tid('scene-add').click()
            tid('scene-name').fill('码头外')
            tid('scene-tab-clock').click()
            tid('scene-date').fill('2027-01-01 09:25')
            tid('scene-set').click()
            tid('consent-yes').click()
            expect(tid('scene-summary')).to_contain_text('09:25')
        else:
            tid('map-sample').click()
            expect(tid('map-current')).to_contain_text('钟楼')
        save(page)
    version = choose_trip(page,False)
    scene(page,'东港','09:35',version)
    app(page,'map')
    tid('progress-undo').click()
    tid('consent-yes').click()
    expect(tid('map-current')).to_contain_text('钟楼')
    scene(page,'码头外','09:25',check_version(page))
    print('PASS T06 空白聊天单装地图与场景，窄屏完成旅行和地图端联合撤销')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser',default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    parser.add_argument('--case',choices=['ticket','harbor','fresh','all'],default='all')
    parser.add_argument('--workspace', action='store_true', help='Build a disposable offline preview')
    args = parser.parse_args()
    with suite['local_preview'](args.workspace) as source, sync_playwright() as p:
        digest = lambda: hashlib.sha256(source.read_bytes()).hexdigest()
        initial = digest()
        print('Preview',VERSION,initial,flush=True)
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
            args=['--mute-audio','--disable-extensions','--disable-background-networking','--disable-sync'])
        try:
            for case, width in [(ticket,1440),(harbor,1440),(fresh,390)]:
                if args.case not in ('all',case.__name__):
                    continue
                faults=[]
                context=browser.new_context(offline=True,service_workers='block',accept_downloads=False,
                    viewport={'width':width,'height':940})
                context.set_default_timeout(5000)
                context.add_init_script(suite['base']['SPEECH'])
                context.route(re.compile(r'^https?://'),lambda route:(faults.append('external request'),route.abort()))
                context.route_web_socket('**/*',lambda ws:(faults.append('external socket'),ws.close()))
                page=context.new_page()
                page.on('pageerror',lambda error:faults.append(str(error)))
                try:
                    page.goto(source.as_uri())
                    expect(page.get_by_test_id('install-writing')).to_be_visible()
                    case(page)
                    assert not faults,faults
                    assert digest()==initial,'Preview changed during execution. Re-run this test.'
                except Exception:
                    print(case.__name__,faults,page.locator('#amin-platform .window').inner_text(timeout=1500)[:1200],flush=True)
                    raise
                finally:
                    context.close()
        finally:
            browser.close()


if __name__=='__main__':
    main()
