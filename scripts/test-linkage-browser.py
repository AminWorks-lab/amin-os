"""Run the shipped file offline in disposable Edge contexts. No live API or user profile."""
import argparse
from contextlib import contextmanager
from tempfile import TemporaryDirectory
import json
from pathlib import Path
import runpy
import sys

from playwright.sync_api import expect, sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
base = runpy.run_path(str(Path(__file__).with_name('test-platform-browser.py')))
ROOT, SOURCE, VERSION = base['ROOT'], base['SOURCE'], base['VERSION']


@contextmanager
def local_preview(workspace):
    if not workspace:
        yield SOURCE
        return
    build = runpy.run_path(str(Path(__file__).with_name('package-platform.py')))
    with TemporaryDirectory(prefix='amin-linkage-test-') as folder:
        build['preview'].__globals__['DIST'] = Path(folder)
        build['preview'](dict(build['files']()))
        yield Path(folder) / (build['BASENAME'] + '-preview.html')


def open_room(page, room='j'):
    page.locator('[data-room="' + room + '"]').click()
    expect(page.get_by_test_id('chat-name')).to_contain_text(
        {'j': '港口', 't': '车票', 'a': '车站', 'b': '书房', 'g': '海边'}[room])


def app(page, name):
    page.get_by_test_id('nav-home').click()
    page.get_by_test_id('open-' + name).click()
    if name == 'status':
        expect(page.get_by_test_id('status-tab-view')).to_have_attribute('aria-selected', 'true')
        fits(page)
        page.get_by_test_id('status-tab-edit').click()


def shot(page, label, capture):
    if capture:
        page.screenshot(path=str(ROOT / 'dist' / ('AminOS-platform-' + VERSION + '-' + label + '.png')))


def fits(page):
    window = page.locator('#amin-platform .window')
    size = window.evaluate("""el=>{
        const r=el.getBoundingClientRect(), c=el.querySelector('.content');
        return [r.left,r.top,innerWidth-r.right,innerHeight-r.bottom,c.clientWidth-c.scrollWidth]
    }""")
    assert min(size) >= -1, size


def harbor(page, capture):
    tid = page.get_by_test_id
    click = lambda name: tid(name).click()
    yes = lambda: click('consent-yes')

    def wallet(value):
        app(page, 'inventory')
        click('inventory-tab-accounts')
        expect(tid('inventory-account-0')).to_contain_text(value + '.00 元')

    def begin():
        app(page, 'linkage')
        click('link-start')
        expect(tid('consent-preview')).to_contain_text('背包与账本')
        yes()
        click('link-all')
        click('link-analyze')
        expect(tid('consent-preview')).to_contain_text('AminOS 剧情核对')
        expect(tid('consent-preview')).not_to_contain_text('我带了 100 元')
        yes()

    def swipe():
        page.locator('#chat .choice').last.click()

    open_room(page)
    wallet('100')
    begin()
    expect(tid('link-review')).to_contain_text('取得 船票 × 1')
    expect(tid('link-totals')).to_contain_text('70.00')
    tid('link-event-0').uncheck()
    expect(tid('link-save')).to_be_disabled()
    tid('link-event-0').check()
    fits(page)
    shot(page, 'purchase', capture)
    click('link-save')
    expect(tid('consent-preview')).to_contain_text('背包与账本')
    click('consent-cancel')
    expect(tid('link-event-0')).to_be_checked()
    click('link-save')
    yes()
    expect(tid('link-notice')).to_contain_text('一起保存')
    wallet('70')
    click('inventory-tab-items')
    expect(tid('inventory-item-0')).to_contain_text('船票 × 1')
    print('PASS L01 交易逐笔勾选，取消后原单可提交，合并付款与入库')
    begin()
    expect(tid('link-notice')).to_contain_text('已经处理过')
    wallet('70')
    swipe()
    expect(tid('progress-source')).to_contain_text('2/2')
    wallet('100')
    begin()
    expect(tid('link-review')).to_contain_text('没有可确认的变化')
    swipe()
    wallet('70')
    click('progress-undo')
    yes()
    expect(tid('inventory-account-0')).to_contain_text('100.00 元')
    click('inventory-tab-items')
    expect(tid('inventory-item-0')).to_have_count(0)
    print('PASS L02 防重放，另一候选不扣款，撤销同时退回款项并去掉物品')

    # Check that no copied records or shortcuts appear in a different chat.
    open_room(page, 'b')
    click('nav-home')
    expect(tid('install-writing')).to_be_visible()
    expect(tid('open-inventory')).to_have_count(0)
    open_room(page)
    app(page, 'scene')
    click('progress-prompt')
    expect(tid('consent-preview')).to_contain_text('钟楼')
    yes()
    expect(tid('progress-prompt')).to_contain_text('已开')
    app(page, 'linkage')
    click('linkage-tab-automatic')
    click('link-start')
    yes()
    tid('link-delivery').select_option('separate')
    tid('link-field-0').select_option('auto')
    click('link-authorize')
    expect(tid('consent-preview')).to_contain_text('行程 · 人数')
    yes()
    expect(tid('link-off')).to_be_visible()
    page.locator('.demo > summary').click()
    page.locator('#advance').click()
    expect(page.locator('#prompt-result pre')).to_contain_text('钟楼')
    expect(tid('link-notice')).to_contain_text('已按授权更新')
    app(page, 'status')
    expect(tid('status-value-0-0')).to_have_value('3')
    swipe()
    expect(tid('status-tab-view')).to_have_attribute('aria-selected', 'true')
    click('status-tab-edit')
    expect(tid('status-value-0-0')).to_have_value('2')
    swipe()
    expect(tid('status-tab-view')).to_have_attribute('aria-selected', 'true')
    click('status-tab-edit')
    expect(tid('status-value-0-0')).to_have_value('3')
    app(page, 'linkage')
    click('linkage-tab-automatic')
    click('link-off')
    expect(tid('link-off')).to_have_count(0)
    app(page, 'scene')
    click('progress-prompt')
    expect(tid('progress-prompt')).to_contain_text('开启')
    page.locator('#rewind').click()
    expect(page.locator('#chat .mes')).to_have_count(2)
    page.locator('#advance').click()
    expect(page.locator('#prompt-result pre')).to_contain_text('本次没有附加资料')
    print('PASS L03 跨聊无安装，正式提示与自动分析分别授权、按候选保存和撤销权限')

    # Reload retains app data but must not silently seed a fresh harbor.
    page.reload()
    expect(tid('install-writing')).to_be_visible()
    open_room(page)
    wallet('100')
    app(page, 'map')
    expect(tid('progress-source')).to_be_visible()
    page.locator('#amin-platform canvas').first.evaluate("el=>el.scrollIntoView({block:'center'})")
    page.evaluate("()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))")
    fits(page)
    shot(page, 'map', capture)
    app(page, 'effects')
    expect(page.locator('#amin-platform .content')).to_contain_text('听懂鸟语')
    app(page, 'copies')
    expect(page.locator('#amin-platform .content')).to_contain_text('东港')
    print('PASS L04 页面重开保留账户、地图、能力和两类资料副本')

    # A stale model request or approval sheet cannot hop to another chat.
    app(page, 'linkage')
    click('link-start')
    yes()
    click('link-all')
    click('link-analyze')
    expect(tid('consent-yes')).to_be_visible()
    page.locator('[data-room="b"]').evaluate('el=>el.click()')
    expect(tid('chat-name')).to_contain_text('书房')
    expect(tid('consent-yes')).to_have_count(0)
    open_room(page)
    wallet('100')
    print('PASS L05 确认期间换聊天再返回不跨会话执行')


def smoke(page, capture):
    tid = page.get_by_test_id
    names = ['writing', 'reading', 'status', 'copies', 'map', 'effects', 'characters', 'relationships',
             'inventory', 'scene', 'journal', 'information', 'organizations', 'worldbooks', 'ai', 'linkage',
             'dice', 'extensions']
    for name in names:
        tid('nav-market').click()
        tid('install-' + name).click()
        # Enter through the home to cover both market install behaviors.
        app(page, name)
        expect(page.locator('#amin-platform .content')).not_to_contain_text('无法打开')
        expect(page.locator('#amin-platform .content')).not_to_contain_text('进度暂不可编辑')
        if name not in ('writing', 'reading', 'worldbooks', 'ai', 'linkage', 'extensions'):
            expect(tid('progress-source')).to_be_visible()
            expect(tid('progress-save')).to_be_disabled()
            expect(tid('progress-save')).to_be_hidden()
        fits(page)
    tid('nav-home').click()
    fits(page)
    shot(page, 'home', capture)
    print('PASS L06 18 个应用独立安装与打开，窄屏无整体横向溢出')


def initialize(page):
    tid = page.get_by_test_id
    click = lambda name: tid(name).click()
    yes = lambda: click('consent-yes')
    open_room(page)
    app(page, 'linkage')
    click('linkage-tab-initial')
    click('init-open')
    yes()
    tid('init-amin.scene').check()
    tid('init-amin.inventory').check()
    tid('init-instruction').fill('请整理北站与笔记。')
    click('linkage-tab-view')
    expect(tid('link-excerpt')).to_contain_text('船票')
    click('linkage-tab-initial')
    expect(tid('init-instruction')).to_have_value('请整理北站与笔记。')
    expect(tid('init-amin.scene')).to_be_checked()
    click('init-persona')
    click('init-preview')
    expect(tid('init-status')).to_contain_text('未调用模型')
    assert '来自南岸的旅人' not in tid('init-prompt').input_value()
    tid('init-persona-0').check()
    expect(tid('init-prompt')).to_be_hidden()
    click('init-preview')
    expect(tid('init-prompt')).to_be_visible()
    expect(tid('init-budget')).to_contain_text('字符')
    assert '来自南岸的旅人' in tid('init-prompt').input_value()
    assert '我带了 100 元' not in tid('init-prompt').input_value()
    click('init-generate')
    expect(tid('consent-preview')).to_contain_text('来自南岸的旅人')
    yes()
    expect(tid('init-keep-1')).to_be_checked()
    click('init-back')
    # Preserve order and edit a deliberately invalid second draft before committing.
    tid('init-json').fill(json.dumps({'items': [
        {'owner': 'amin.scene', 'data': {'name': '北站'}},
        {'owner': 'amin.inventory', 'data': {'owner': '我', 'quantity': '0', 'name': '纸笔'}}]}, ensure_ascii=False))
    click('init-import')
    click('init-commit')
    expect(tid('init-status')).to_contain_text('数量')
    expect(tid('consent-yes')).to_have_count(0)
    tid('init-edit-1-quantity').fill('2')
    click('init-commit')
    expect(tid('consent-preview')).to_contain_text('场景与时间')
    expect(tid('consent-preview')).to_contain_text('背包与账本')
    click('consent-cancel')
    expect(tid('init-status')).to_contain_text('未提交')
    click('init-commit')
    yes()
    expect(tid('init-status')).to_contain_text('已新增 2 条')
    app(page, 'inventory')
    click('inventory-tab-items')
    expect(tid('inventory-item-0')).to_contain_text('纸笔 × 2')
    app(page, 'scene')
    expect(tid('content')).to_contain_text('北站')
    click('progress-undo')
    yes()
    expect(tid('content')).not_to_contain_text('北站')
    app(page, 'inventory')
    click('inventory-tab-items')
    expect(tid('inventory-item-0')).to_have_count(0)
    print('PASS L08 联合建档选材、人设按次选择、预览、模拟生成、粘贴纠错、取消重试与整批撤销')


def verify_permissions(page):
    tid = page.get_by_test_id
    click = lambda name: tid(name).click()
    yes = lambda: click('consent-yes')
    open_room(page)
    app(page, 'scene')
    click('progress-prompt')
    yes()
    app(page, 'linkage')
    click('link-start')
    yes()
    tid('link-filter').fill('行程')
    click('link-all')
    expect(tid('link-budget')).to_contain_text('选中 1/120')
    tid('link-filter').fill('钱包')
    expect(tid('link-budget')).to_contain_text('被筛选隐藏')
    click('link-template')
    expect(tid('link-notice')).to_contain_text('已记住')
    click('link-start')
    yes()
    expect(tid('link-budget')).to_contain_text('选中 1/120')
    click('linkage-tab-automatic')
    click('link-start')
    yes()
    expect(tid('link-budget')).to_contain_text('选中 0/120')
    tid('link-delivery').select_option('separate')
    tid('link-field-0').select_option('review')
    click('link-authorize')
    yes()
    expect(tid('link-off')).to_be_visible()
    page.locator('.demo > summary').click()
    page.locator('#advance').click()
    expect(tid('link-review')).to_contain_text('行程 · 人数')
    app(page, 'status')
    expect(tid('status-value-0-0')).to_have_value('2')
    click('nav-link')
    click('link-tab-analysis')
    click('revoke-analysis')
    expect(tid('revoke-analysis')).to_have_count(0)
    click('link-tab-prompts')
    click('revoke-prompt-scene')
    expect(tid('revoke-prompt-scene')).to_have_count(0)
    app(page, 'linkage')
    expect(tid('link-review')).to_have_count(0)
    page.locator('#rewind').click()
    expect(page.locator('#chat .mes')).to_have_count(2)
    page.locator('#advance').click()
    expect(page.locator('#prompt-result pre')).to_contain_text('本次没有附加资料')
    app(page, 'status')
    expect(tid('status-value-0-0')).to_have_value('2')
    print('PASS L09 字段筛选与手动选项不授权后台，审核不自动写，系统联动页撤权使旧建议失效')


def panels(page):
    tid = page.get_by_test_id
    click = lambda name: tid(name).click()
    yes = lambda: click('consent-yes')

    def visible(i):
        node = tid('copies-toggle-' + str(i))
        if not node.evaluate('el=>el.parentElement.open'):
            node.click()

    open_room(page)
    app(page, 'copies')
    for i in ['0', '1']:
        click('copies-tab-manage')
        manage = tid('copies-manage-' + i)
        if not manage.evaluate('el=>el.open'):
            manage.locator('summary').first.click()
        tid('copies-rules-' + i).locator('summary').first.click()
        tid('copies-propose-' + i).check()
        if i == '0':
            click('copies-add-actor-0')
            tid('copies-actor-0-0').fill('林岚')
            tid('copies-scope-0-0-0').check()
        else:
            tid('copies-natural-1').check()
        click('copies-save-rules-' + i)
        yes()
        expect(tid('progress-notice')).to_contain_text('已保存本聊天设置')
    app(page, 'linkage')
    click('link-start')
    yes()
    tid('link-filter').fill('喜好')
    click('link-all')
    tid('link-filter').fill('航线')
    click('link-all')
    expect(tid('link-budget')).to_contain_text('选中 2/120')
    page.get_by_text('本次补充说明或粘贴分析结果', exact=True).click()
    click('link-preview')
    preview = tid('link-prompt').inner_text()
    fields = json.loads(preview.splitlines()[-1])['fields']
    assert all('衣服' not in f['title'] for f in fields)
    person = next(f['field'] for f in fields if '喜好' in f['title'])
    world = next(f['field'] for f in fields if '航线' in f['title'])
    # Only the supplied text and scope are mechanically verifiable. This is a
    # synthetic review to exercise rejection, never a claim of semantic truth.
    changes = [{'field': person, 'after': '钟楼'}, {'field': world, 'after': '等待'}]
    payload = {'events': [{'quote': '林岚在钟楼旁等我。', 'reason': '模拟分区改写', 'changes': changes}]}
    tid('link-json').fill(json.dumps(payload, ensure_ascii=False))
    click('link-paste')
    expect(tid('link-notice')).to_contain_text('授权')
    changes[0]['by'] = '林岚'
    tid('link-json').fill(json.dumps(payload, ensure_ascii=False))
    click('link-paste')
    expect(tid('link-review')).to_contain_text('改写者 林岚')
    expect(tid('link-review')).to_contain_text('普通变化')
    click('link-save')
    yes()
    expect(tid('link-notice')).to_contain_text('一起保存')
    app(page, 'copies')
    visible(0)
    visible(1)
    assert '喜好：钟楼' in tid('copies-text-0').input_value()
    assert '状态：等待' in tid('copies-text-1').input_value()
    page.locator('#chat .choice').last.click()
    expect(tid('progress-source')).to_contain_text('2/2')
    visible(0)
    visible(1)
    assert '喜好：海风' in tid('copies-text-0').input_value()
    assert '状态：通航' in tid('copies-text-1').input_value()
    click('copies-tab-import')
    click('copies-import-world')
    tid('copies-as-person-0').check()
    click('copies-source-0')
    yes()
    expect(tid('copies-toggle-2')).to_contain_text('人物面板（世界书）')
    click('progress-save')
    expect(tid('progress-notice')).to_contain_text('已保存到当前进度')
    print('PASS L10 署名与普通变化一起审核，未授权拒绝、候选隔离、从世界书摘录人物')


def onboarding(page):
    tid = page.get_by_test_id
    click = lambda name: tid(name).click()
    click('install-selected')
    expect(tid('consent-yes')).to_be_disabled()
    expect(tid('consent-choices').locator('input:checked')).to_have_count(0)
    click('consent-choice-0')
    click('consent-choice-1')
    click('consent-cancel')
    expect(tid('install-writing')).to_be_visible()
    click('install-selected')
    click('consent-choice-0')
    click('consent-choice-1')
    click('consent-yes')
    expect(tid('open-writing')).to_be_visible()
    expect(tid('open-reading')).to_be_visible()
    expect(tid('open-status')).to_have_count(0)
    click('nav-link')
    expect(tid('revoke-writing')).to_have_count(0)
    click('nav-market')
    click('install-selected')
    expect(tid('consent-choices').locator('input')).to_have_count(16)
    click('consent-choice-0')
    page.locator('[data-room="b"]').evaluate('el=>el.click()')
    expect(tid('chat-name')).to_contain_text('书房')
    expect(tid('consent-yes')).to_have_count(0)
    click('nav-home')
    expect(tid('install-writing')).to_be_visible()
    click('minimize')
    open_room(page, 'a')
    click('launcher')
    click('nav-home')
    expect(tid('open-writing')).to_be_visible()
    expect(tid('open-status')).to_have_count(0)
    fits(page)
    print('PASS L11 新聊天批量选装无默认授权，取消以及批量确认期间切换聊天不补装')


def repair(page):
    tid = page.get_by_test_id
    click = lambda name: tid(name).click()
    open_room(page)
    # Inject a malformed response through the isolated mock host only. The
    # installed application and approval flow are left intact.
    page.evaluate("""() => {
        const ctx = window.SillyTavern.getContext();
        if (!ctx.aminPreview) throw Error('Preview required');
        window.failedCalls = 0;
        ctx.generateRaw = async () => { window.failedCalls++; return '{"events":[{"quote":"我花了30元买了一张船票。","reason":"测试","changes":[{"field":"F99","after":"3"}]}]}'; };
    }""")
    app(page, 'linkage')
    click('link-start')
    click('consent-yes')
    tid('link-filter').fill('钱包')
    click('link-all')
    click('link-analyze')
    click('consent-yes')
    expect(tid('link-notice')).to_contain_text('第 1 个事件 · 第 1 项变化')
    expect(tid('link-raw')).to_be_visible()
    assert 'F99' in tid('link-json').input_value()
    tid('link-filter').fill('人数')
    click('link-all')
    click('link-paste')
    expect(tid('link-notice')).to_contain_text('原编号')
    click('link-none')
    tid('link-filter').fill('钱包')
    click('link-all')
    tid('link-json').fill('{"events": [}')
    click('link-paste')
    expect(tid('link-notice')).to_contain_text('第 1 行')
    payload = {'events': [{'quote': '我花了30元买了一张船票。', 'reason': '核实船票', 'changes': [
        {'field': 'F1', 'purchase': {'amount': '30.00', 'quantity': 1, 'item': '船票'}}]}]}
    tid('link-json').fill(json.dumps(payload, ensure_ascii=False))
    tid('link-raw').locator('summary').click()
    expect(tid('link-raw')).to_contain_text('F99')
    click('link-paste')
    expect(tid('link-totals')).to_contain_text('70.00')
    click('link-ignore')
    app(page, 'inventory')
    click('inventory-tab-accounts')
    expect(tid('inventory-account-0')).to_contain_text('100.00 元')
    assert page.evaluate('window.failedCalls') == 1
    open_room(page, 'b')
    expect(tid('content')).not_to_contain_text('F99')
    print('PASS L12 模拟模型坏结果定位、原文与手改分开、换字段阻止重定向、修正后仅预览不记账')


def recover(page):
    tid = page.get_by_test_id
    click = lambda name: tid(name).click()
    open_room(page)
    app(page, 'linkage')
    click('link-start')
    click('consent-yes')
    tid('link-filter').fill('钱包')
    click('link-all')
    page.get_by_text('本次补充说明或粘贴分析结果', exact=True).click()
    valid = {'quote': '我花了30元买了一张船票。', 'reason': '旅费', 'changes': [
        {'field': 'F1', 'purchase': {'amount': '30.00', 'quantity': 1, 'item': '船票'}}]}
    bad = {'quote': '林岚在钟楼旁等我。', 'reason': '另一件事', 'changes': [{'field': 'F99', 'after': '5'}]}
    raw = json.dumps({'events': [bad, valid]}, ensure_ascii=False)[:-2] + ',{"quote":"还没写完'
    tid('link-json').fill(raw)
    click('link-paste')
    expect(tid('link-notice')).to_contain_text('不是完整的 JSON')
    click('link-recover')
    expect(tid('link-recovery')).to_contain_text('取回 1 个完整事件')
    expect(tid('link-recovery')).to_contain_text('第 1 个事件整项跳过')
    expect(tid('link-recovery')).to_contain_text('末尾不完整')
    expect(tid('link-event-0')).not_to_be_checked()
    expect(tid('link-save')).to_be_disabled()
    click('link-recovery-back')
    expect(tid('link-json')).to_have_value(raw)
    click('link-recover')
    tid('link-event-0').check()
    expect(tid('link-totals')).to_contain_text('70.00')
    click('link-save')
    click('consent-cancel')
    expect(tid('link-event-0')).to_be_checked()
    click('link-save')
    click('consent-yes')
    expect(tid('link-notice')).to_contain_text('一起保存')
    app(page, 'inventory')
    click('inventory-tab-accounts')
    expect(tid('inventory-account-0')).to_contain_text('70.00 元')
    print('PASS L16 截断和坏事件只取完整部分，返回修正、默认不选、取消后确认，付款一次')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--workspace', action='store_true')
    parser.add_argument('--screenshots', action='store_true')
    desktop_checks = {'desktop': ('desktop', 'L07'), 'appearance': ('desktop-appearance', 'L13'),
                      'compact': ('desktop-appearance', 'L14'), 'empty': ('desktop-onboarding', 'L15'),
                      'tiles': ('desktop-tiles', 'L17'), 'phone': ('desktop-tiles', 'L18'),
                      'large': ('desktop-tiles', 'L19')}
    parser.add_argument('--case', default='all', choices=['all', 'harbor', 'smoke', *desktop_checks, 'init',
                                                         'permissions', 'panels', 'onboarding', 'repair', 'recover'])
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    args = parser.parse_args()
    errors = []
    with local_preview(args.workspace) as source, sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
            args=['--mute-audio', '--disable-extensions', '--disable-background-networking', '--disable-sync'])
        try:
            for case, width in [('harbor', 1440), ('smoke', 360), ('desktop', 1366),
                                ('init', 1366), ('permissions', 1000), ('panels', 1440), ('onboarding', 360), ('repair', 1440),
                                ('appearance', 1366), ('compact', 320), ('empty', 360), ('recover', 1440),
                                ('tiles', 1366), ('phone', 320), ('large', 3840)]:
                if args.case not in ('all', case):
                    continue
                height = {'phone': 620, 'large': 2160}.get(case, 920)
                context = browser.new_context(offline=True, viewport={'width': width, 'height': height})
                context.add_init_script(base['SPEECH'])
                context.set_default_timeout(5000)
                for pattern in ['https://**/*', 'http://**/*']:
                    context.route(pattern, lambda route: (errors.append(route.request.url), route.abort()))
                page = context.new_page()
                page.on('pageerror', lambda error: errors.append(str(error)))
                try:
                    page.goto(source.as_uri())
                    expect(page.get_by_test_id('install-writing')).to_be_visible()
                    if case == 'harbor':
                        harbor(page, args.screenshots)
                    elif case == 'smoke':
                        smoke(page, args.screenshots)
                    elif case in ('init', 'permissions', 'panels'):
                        {'init': initialize, 'permissions': verify_permissions, 'panels': panels}[case](page)
                    elif case in ('onboarding', 'repair', 'recover'):
                        {'onboarding': onboarding, 'repair': repair, 'recover': recover}[case](page)
                    else:
                        module, label = desktop_checks[case]
                        result = page.evaluate((ROOT / ('tests/' + module + '-browser.mjs')).read_text(encoding='utf8'))
                        print('PASS', label, result)
                    assert not errors, errors
                except Exception:
                    print(case, page.locator('#example-error').text_content(), errors)
                    print(page.locator('#amin-platform .window').inner_text(timeout=1000)[:1200])
                    raise
                finally:
                    context.close()
        finally:
            browser.close()


if __name__ == '__main__':
    main()
