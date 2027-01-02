"""Regression for optional effect scope, using only a packaged offline preview."""
import argparse
import hashlib
from pathlib import Path
import re
import runpy

from playwright.sync_api import expect, sync_playwright

suite = runpy.run_path(str(Path(__file__).with_name('test-linkage-browser.py')))
SKILL = '纸灯照路'
ORIGINAL = '纸灯照亮一段小路。'
USER, FIRST, NEXT = '虚构点灯员', '虚构甲旅人', '虚构乙旅人'
PARTS = '北侧石桥\n南侧渡口'


def exercise(page):
    shell = page.locator('#amin-platform')
    tid = shell.get_by_test_id
    preview = tid('consent-preview')
    mode = tid('effects-use-mode')
    scope = tid('effects-use-scope')
    target = tid('effects-use-target')
    user = tid('effects-use-user')
    prompt = tid('progress-prompt')
    state = tid('progress-state')
    editor = tid('effects-editor')
    changed = '桥上雾散后交班'

    def reveal(field):
        expect(field).to_be_attached()
        # Expand the outermost closed details first, without changing form state.
        closed = field.locator('xpath=ancestor::details[not(@open)]')
        for _ in range(closed.count()):
            closed.first.locator(':scope > summary').click()
        expect(field).to_be_visible()
        return field

    def click(key):
        reveal(tid(key)).click()

    def saved(action='consent-yes'):
        previous = state.text_content()
        click(action)
        expect(state).not_to_have_text(previous)
        expect(state).to_have_text(re.compile(r'^已保存.*版本\s*\d+$'))
        assert state.text_content() != previous, 'The save did not advance the current version'
        expect(tid('consent-yes')).to_have_count(0)
        expect(tid('progress-save')).not_to_be_visible()
        expect(prompt).to_have_attribute('aria-pressed', 'true')
        expect(tid('effects-library')).to_be_visible()

    def reopen(enabled=True):
        page.reload()
        click('open-effects')
        expect(tid('effects-library')).to_be_visible()
        expect(prompt).to_have_attribute('aria-pressed', 'true' if enabled else 'false')

    def records(count, *items):
        click('effects-preview')
        expect(editor).to_contain_text(f'正文记录 · {count} 条')
        for item in items:
            expect(editor).to_contain_text(item)

    def targeted():
        click('effects-launch-0')
        reveal(mode).select_option('targeted')
        reveal(target).fill(FIRST)
        reveal(user).fill(USER)
        expect(scope).to_have_value('')

    def check_transfer():
        # The audit history may retain the old name. Only check the live fields.
        card = tid('effects-transfer-0').locator('xpath=ancestor::section[1]')
        expect(card.locator(':scope > strong')).to_contain_text(NEXT)
        body = card.locator(':scope > .sub').first
        expect(body).to_contain_text(USER)
        expect(body).to_contain_text('仅指定目标')
        expect(body).not_to_contain_text(FIRST)
        expect(card.locator(':scope > strong')).not_to_contain_text(FIRST)

    click('install-effects')
    click('effects-library')
    click('effects-scope-local')
    expect(tid('effects-scope-local')).to_have_attribute('aria-pressed', 'true')
    click('effects-new')
    reveal(tid('effects-name')).fill(SKILL)
    reveal(tid('effects-original')).fill(ORIGINAL)
    expect(tid('effects-scope')).to_have_value('')
    click('effects-save-skill')
    targeted()
    suite['fits'](page)
    click('effects-activate')
    for text in (SKILL, USER, FIRST, '仅指定目标', ORIGINAL):
        expect(preview).to_contain_text(text)
    click('consent-cancel')
    expect(prompt).to_have_attribute('aria-pressed', 'false')
    expect(state).to_have_text('尚无记录')
    expect(target).to_have_value(FIRST)
    reopen(False)
    expect(editor).to_contain_text('0 条生效')
    expect(state).to_have_text('尚无记录')
    click('effects-library')
    targeted()
    reveal(tid('effects-activate')).dblclick()
    expect(preview).to_contain_text(ORIGINAL)
    saved()
    reopen()
    expect(editor).to_contain_text('1 条生效 · 共 1 条')
    records(1, ORIGINAL, FIRST)
    click('effects-records')
    print('PASS ES00 canceled first activation writes nothing, double activation commits once with prompt permission')
    click('effects-transfer-0')
    reveal(tid('effects-recipient')).fill(NEXT)
    click('effects-apply')
    expect(preview).to_contain_text(NEXT)
    saved()
    check_transfer()
    click('effects-adjust-0')
    reveal(tid('effects-use-condition')).fill(changed)
    click('effects-apply')
    expect(preview).to_contain_text(changed)
    saved()
    saved('effects-pause-0')
    expect(editor).to_contain_text('0 条生效')
    records(1, ORIGINAL, NEXT, changed, '转让', '调整', '暂停')
    click('effects-records')
    saved('effects-resume-0')
    expect(editor).to_contain_text('1 条生效')
    print('PASS ES01 empty default, transfer, adjustment and pause/resume save automatically')

    click('effects-library')
    targeted()
    # A name entered before changing the mode must not leak into direct use.
    mode.select_option('direct')
    expect(target).to_be_hidden()
    for blank in ('', '   '):
        if blank:
            reveal(scope).fill(blank)
        click('effects-activate')
        expect(preview).to_contain_text('无指定目标')
        expect(preview).to_contain_text('未指定')
        expect(preview).not_to_contain_text('仅指定目标')
        expect(preview).not_to_contain_text(FIRST)
        expect(preview).not_to_contain_text(NEXT)
        expect(preview).not_to_contain_text(changed)
        expect(preview).to_contain_text(ORIGINAL)
        if not blank:
            click('consent-cancel')
        else:
            saved()
    expect(tid('effects-transfer-1')).to_have_count(0)
    expect(tid('effects-editor')).to_contain_text('2 条生效')
    print('PASS ES02 empty and whitespace-only direct scopes, no stale target')

    click('effects-library')
    targeted()
    oversized = '桥' * 4001
    reveal(scope).fill(oversized)
    click('effects-activate')
    notice = tid('progress-notice')
    expect(notice).to_be_visible()
    for pattern in ('范围', r'4,?001', r'4,?000'):
        expect(notice).to_contain_text(re.compile(pattern))
    expect(tid('consent-yes')).to_have_count(0)
    expect(scope).to_have_value(oversized)
    expect(target).to_have_value(FIRST)
    expect(user).to_have_value(USER)
    expect(mode).to_have_value('targeted')
    reveal(scope).fill(PARTS)
    expect(tid('effects-use-rule')).to_have_value('')
    click('effects-activate')
    expect(preview).to_contain_text(FIRST)
    expect(preview).to_contain_text(re.compile(re.escape(ORIGINAL) + '|能力原文'))
    expect(preview).not_to_contain_text('仅指定目标')
    expect(preview).not_to_contain_text('未指定')
    assert PARTS in preview.text_content()
    saved()
    expect(tid('effects-split-2')).to_be_attached()
    print('PASS ES03 4001-character error reports both counts, retains inputs, explicit lines win on retry')
    records(3, ORIGINAL, changed, NEXT, '转让', '恢复')
    print('PASS ES04 blank rule includes original text and preserves the full saved history')

    reopen()
    expect(tid('effects-editor')).to_contain_text('3 条生效')
    check_transfer()
    direct = tid('effects-adjust-1').locator('xpath=ancestor::section[1]')
    expect(direct).to_contain_text('无指定目标')
    expect(direct).to_contain_text('未指定')
    expect(direct).not_to_contain_text(FIRST)
    click('effects-split-2')
    for i, text in enumerate(PARTS.splitlines()):
        expect(tid('effects-part-' + str(i)).locator('..')).to_contain_text(text)
    suite['fits'](page)
    print('PASS ES05 reload preserves transferred target, direct record and both scope choices')

    click('effects-records')
    click('effects-end-0')
    saved()
    expect(editor).to_contain_text('2 条生效 · 共 3 条')
    records(3, ORIGINAL, NEXT, changed, '转让', '调整', '暂停', '恢复', '解除')
    print('PASS ES06 ending stops the effect but leaves its history in the prompt')

    # Exercise the preview host's real GENERATE_AFTER_DATA path with no model.
    page.set_viewport_size({'width': 1280, 'height': 900})
    page.locator('.demo > summary').click()
    rows = page.locator('#chat .mes')
    result = page.locator('#prompt-result pre')

    def generate(enabled, removed=False):
        page.locator('#advance').click()
        expect(rows).to_have_count(3)
        if enabled:
            expect(result).to_contain_text(ORIGINAL)
            if removed:
                expect(result).not_to_contain_text(NEXT)
                expect(result).not_to_contain_text(changed)
            else:
                for text in (NEXT, changed, '转让', '解除'):
                    expect(result).to_contain_text(text)
        else:
            expect(result).to_contain_text('本次没有附加资料')
            expect(result).not_to_contain_text(ORIGINAL)
        page.locator('#rewind').click()
        expect(rows).to_have_count(2)
        expect(tid('progress-source')).to_contain_text('第 2 楼')
        expect(tid('effects-library')).to_be_visible()

    generate(True)
    click('progress-prompt')
    expect(prompt).to_have_attribute('aria-pressed', 'false')
    generate(False)
    click('progress-prompt')
    for text in (NEXT, changed, '解除', '无指定目标', '北侧石桥'):
        expect(preview).to_contain_text(text)
    click('consent-yes')
    expect(prompt).to_have_attribute('aria-pressed', 'true')
    generate(True)
    print('PASS ES07 disabling suppresses the host prompt, enabling reviews and restores all saved records')

    click('effects-records')
    click('effects-remove-0')
    saved()
    reopen()
    expect(editor).to_contain_text('2 条生效 · 共 2 条')
    records(2, ORIGINAL, '北侧石桥', '无指定目标')
    expect(editor).not_to_contain_text(NEXT)
    expect(editor).not_to_contain_text(changed)
    page.locator('.demo > summary').click()
    generate(True, removed=True)
    print('PASS ES08 removal alone clears the ended record from the prompt, leaving both other records intact')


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
        context = browser.new_context(offline=True, service_workers='block', viewport={'width': 360, 'height': 820})
        try:
            context.set_default_timeout(5500)
            context.add_init_script(suite['base']['SPEECH'])
            context.route('http**://**/*', lambda route: (errors.append(route.request.url), route.abort()))
            context.route_web_socket('**/*', lambda ws: (errors.append(ws.url), ws.close()))
            page = context.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(source.as_uri())
            exercise(page)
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
