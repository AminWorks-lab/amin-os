"""Check reusable presets and chat-local records in the offline preview only."""
import argparse
import json
import os
from pathlib import Path
import runpy

from playwright.sync_api import expect, sync_playwright

helpers = runpy.run_path(str(Path(__file__).with_name('test-writing-return-browser.py')))
base, expand = helpers['base'], helpers['expand']
STYLES = [('writing', '车站笔调', '用短句描写动作。'), ('content', '车站主题', '重点交代行李去向。')]
TEMPLATE, DICE = '出行收支', '低值检定'


def exercise(page):
    tid = page.locator('#amin-platform').get_by_test_id

    def click(key):
        tid(key).click()

    def narrow():
        page.set_viewport_size({'width': 360, 'height': 780})
        base['fits'](page)

    def room(key):
        page.set_viewport_size({'width': 1280, 'height': 900})
        base['open_room'](page, key)

    def install(name):
        click('nav-market')
        click('install-' + name)
        click('open-' + name)

    def save_amount(value):
        tid('status-value-0-0').fill(value)
        click('progress-save')
        expect(tid('progress-notice')).to_contain_text('已保存到当前进度')
        expect(tid('status-value-0-0')).to_have_value(value)

    def save_draft(text):
        tid('writing-draft').fill(text)
        click('writing-save')
        expect(tid('writing-state')).to_have_text('已保存')

    def styles(create):
        click('writing-tab-style')
        for kind, title, prompt in STYLES:
            prefix = 'writing-' + kind + '-'
            picker = tid(prefix + 'preset')
            label = '共用 · ' + title
            if create:
                expand(tid(prefix + 'library'))
                click(prefix + 'new')
                expect(tid(prefix + 'scope')).to_have_value('shared')
                tid(prefix + 'name').fill(title)
                tid(prefix + 'prompt').fill(prompt)
                base['fits'](page)
                click(prefix + 'save')
            expect(picker).to_contain_text(label)
            if not create:
                expect(picker).to_have_value('')
                picker.select_option(label=label)
                expect(tid(prefix + 'effective')).to_contain_text(prompt)
                expand(tid(prefix + 'library'))
                expect(tid(prefix + 'state')).to_contain_text('所有聊天')
                expect(tid(prefix + 'prompt')).to_have_value(prompt)
            base['fits'](page)

    expect(tid('install-writing')).to_be_visible()
    assert page.evaluate('SillyTavern.getContext().aminPreview')
    install('status')
    click('status-add')
    tid('status-name-0-0').fill('出行余额')
    tid('status-type-0-0').select_option('number')
    save_amount('7321')
    click('status-tab-edit')
    click('status-open-templates')
    expect(tid('status-template-scope')).to_have_value('shared')
    expect(tid('status-template-values')).not_to_be_checked()
    narrow()
    tid('status-template-name').fill(TEMPLATE)
    click('status-template-save')
    expect(tid('consent-preview')).not_to_contain_text('7321')
    click('consent-yes')
    expect(tid('status-template-select')).to_contain_text(TEMPLATE)
    base['fits'](page)

    install('writing')
    styles(True)
    click('writing-tab-compose')
    save_draft('只在车站出现的草稿')
    install('dice')
    tid('dice-formula').fill('2d8kl1')
    click('dice-presets')
    expect(tid('dice-shared-status')).to_contain_text('已载入')
    expect(tid('dice-preset-scope')).to_have_value('shared')
    tid('dice-preset-name').fill(DICE)
    base['fits'](page)
    click('dice-save-preset')
    click('consent-yes')
    picker = tid('dice-preset-picker')
    expect(picker).to_contain_text(DICE)
    click('dice-roll')
    expect(tid('dice-fixed')).to_have_text('已保存')
    roll = tid('dice-history-0').text_content()
    assert roll
    print('PASS SP1 A saves four reusable presets and three private records')

    room('b')
    install('status')
    expect(tid('progress-state')).to_have_text('尚无记录')
    narrow()
    click('status-open-templates')
    select = tid('status-template-select')
    expect(select).to_contain_text(TEMPLATE)
    select.select_option('0')
    expect(tid('status-template-preview')).to_be_visible()
    expect(tid('status-template-preview')).not_to_contain_text('7321')
    base['fits'](page)
    click('status-template-fill')
    expect(tid('consent-preview')).not_to_contain_text('7321')
    click('consent-yes')
    expect(tid('status-name-0-0')).to_have_value('出行余额')
    expect(tid('status-value-0-0')).to_have_value('0')
    save_amount('49')
    print('PASS SP2 B explicitly applies the structure with a neutral value and saves independently')

    install('writing')
    expect(tid('writing-draft')).to_have_value('')
    styles(False)
    click('writing-tab-compose')
    expect(tid('writing-draft')).to_have_value('')
    save_draft('书房的独立草稿')
    print('PASS SP3 B selects both styles directly without inheriting the draft')

    install('dice')
    expect(picker).to_contain_text(DICE)
    expect(tid('dice-latest')).to_have_count(0)
    picker.select_option(label='共用 · ' + DICE)
    expect(tid('dice-formula')).to_have_value('2d8kl1')
    expect(tid('dice-latest')).to_have_count(0)
    click('dice-tab-history')
    expect(tid('dice-history-0')).to_have_count(0)
    base['fits'](page)
    print('PASS SP4 B loads only the dice formula, without rolling or copying history')

    for key, amount, draft in [('a', '7321', '只在车站出现的草稿'), ('b', '49', '书房的独立草稿')]:
        room(key)
        base['app'](page, 'status')
        expect(tid('status-value-0-0')).to_have_value(amount)
        base['app'](page, 'writing')
        expect(tid('writing-draft')).to_have_value(draft)
        base['app'](page, 'dice')
        click('dice-tab-history')
        if key == 'a':
            expect(tid('dice-history-0')).to_have_text(roll)
        else:
            expect(tid('dice-history-0')).to_have_count(0)
    print('PASS SP5 A/B reentry preserves separate balances, drafts and roll history')

    # The account library stays outside a chat backup. A draft keeps just
    # the immutable references, including when restored after another edit.
    click('nav-storage')
    with page.expect_download() as download:
        click('export')
    payload = download.value.path().read_bytes()
    raw = json.loads(payload)
    saved = raw['data']['amin.writing']['value']['settings']
    assert saved['writingId'].startswith('shared-w-') and saved['contentId'].startswith('shared-c-')
    assert set(saved['recentStyles']) == {saved['writingId'], saved['contentId']}
    for _, title, prompt in STYLES:
        assert title not in json.dumps(raw, ensure_ascii=False) and prompt not in json.dumps(raw, ensure_ascii=False)
    base['app'](page, 'writing')
    click('writing-tab-style')
    for kind, _, _ in STYLES:
        tid('writing-' + kind + '-preset').select_option('')
    click('writing-tab-compose')
    save_draft('恢复前临时另一份草稿')
    click('nav-storage')
    tid('chat-file').set_input_files({'name':'room-b.json','mimeType':'application/json','buffer':payload})
    expect(tid('consent-choices')).to_contain_text('共用预设仅保留选择')
    tid('consent-choice-0').check()
    click('consent-yes')
    expect(page.locator('#amin-platform')).to_contain_text('已导入写作')
    base['app'](page, 'writing')
    expect(tid('writing-draft')).to_have_value('书房的独立草稿')
    click('writing-tab-style')
    for kind, _, prompt in STYLES:
        expect(tid('writing-' + kind + '-preset')).to_have_value(saved[kind + 'Id'])
        expect(tid('writing-' + kind + '-effective')).to_contain_text(prompt)
    print('PASS SP6 restore B draft with both shared selections, no prompt content in chat backup')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default=os.getenv('AMIN_BROWSER', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'))
    parser.add_argument('--workspace', action='store_true', help='use a disposable source preview')
    args = parser.parse_args()
    with helpers['preview'](args.workspace) as source, sync_playwright() as p:
        if not source.is_file():
            raise FileNotFoundError(source)
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
            args=['--mute-audio', '--disable-background-networking', '--disable-sync', '--disable-extensions'])
        try:
            ctx = browser.new_context(offline=True, viewport={'width': 1280, 'height': 900})
            ctx.set_default_timeout(5500)
            errors = []
            ctx.route('http**://**/*', lambda route: (errors.append(route.request.url), route.abort()))
            ctx.add_init_script(base['base']['SPEECH'])
            page = ctx.new_page()
            page.on('pageerror', lambda exc: errors.append(str(exc)))
            page.goto(source.as_uri())
            exercise(page)
            assert not errors, errors
        finally:
            browser.close()


if __name__ == '__main__':
    main()
