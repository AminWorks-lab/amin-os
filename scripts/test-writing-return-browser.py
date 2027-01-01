"""Offline writing round trips against the release preview or an isolated workspace build."""
import argparse
from contextlib import contextmanager
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

base = runpy.run_path(str(Path(__file__).with_name('test-linkage-browser.py')))


@contextmanager
def preview(workspace):
    if not workspace:
        yield base['SOURCE']
        return
    build = runpy.run_path(str(Path(__file__).with_name('package-platform.py')))
    with TemporaryDirectory(prefix='amin-writing-test-') as folder:
        build['preview'].__globals__['DIST'] = Path(folder)
        build['preview'](dict(build['files']()))
        yield Path(folder) / (build['BASENAME'] + '-preview.html')


def expand(element):
    if not element.evaluate('node => node.open'):
        element.locator('summary').first.click()


def writing(page):
    shell = page.locator('#amin-platform')
    tid = shell.get_by_test_id
    click = lambda key: tid(key).click()
    yes = lambda: click('consent-yes')
    preview_text = tid('consent-preview')
    host = page.locator('#send_textarea')
    draft = tid('writing-draft')
    latest = page.locator('#chat .mes[mesid="1"]')
    floor_button = latest.locator('[data-amin-app="amin.writing"]')
    panel = latest.locator('[data-floor-window="amin.writing"]')
    inside = panel.get_by_test_id
    base['open_room'](page, 't')
    click('open-writing')
    draft.fill('独立主稿')
    click('nav-home')
    click('desktop-edit')
    tid('latest-writing').evaluate('el=>el.closest("details").open=true')
    tid('latest-writing').check()
    click('desktop-save')
    click('latest-open-writing')
    expect(tid('writing-floor')).to_contain_text('第 2 楼')
    expect(draft).to_have_value('')
    draft.fill('甲候选楼层稿')
    click('nav-home')
    click('minimize')
    floor_button.click()
    expect(inside('writing-draft')).to_have_value('甲候选楼层稿')
    expand(inside('writing-floor-recovery'))
    inside('writing-recover-load-1').click()
    expect(inside('writing-draft')).to_have_value('独立主稿')
    inside('writing-revert').click()
    expect(inside('writing-draft')).to_have_value('甲候选楼层稿')
    print('PASS WR1 desktop latest and inline share one candidate draft, explicit main copy is reversible')

    latest.locator('.choice').click()
    expect(panel).to_have_count(0)
    floor_button.click()
    expect(inside('writing-draft')).to_have_value('')
    inside('writing-draft').fill('乙候选楼层稿')
    latest.locator('.choice').click()
    expect(panel).to_have_count(0)
    floor_button.click()
    expect(inside('writing-draft')).to_have_value('甲候选楼层稿')
    inside('inline-close').click()
    click('launcher')
    click('open-writing')
    expect(draft).to_have_value('独立主稿')
    print('PASS WR2 A/B/A keeps draft text separate and closes the old candidate window')

    click('writing-reference')
    for i in range(3):
        tid('consent-choice-' + str(i)).check()
    yes()
    expand(tid('writing-reference-preview'))
    click('writing-reference-remove-1')
    expect(tid('writing-reference-note')).to_contain_text('2 项')

    def material():
        expect(preview_text).to_contain_text('JSON')
        return json.loads(preview_text.inner_text().splitlines()[-1])

    def selected():
        return [item['内容'] for item in material()['本次参考']]

    click('writing-generate')
    assert selected() == ['70', '已发车']
    yes()
    expect(tid('writing-fill-0')).to_contain_text('70元')
    click('writing-repeat-reference')
    expect(preview_text).to_contain_text('已发车')
    expect(preview_text).not_to_contain_text('同行')
    yes()
    assert selected() == ['70', '已发车']
    yes()
    expect(tid('writing-repeat-reference')).to_be_visible()
    click('writing-retry-reference')
    expect(preview_text).to_contain_text('已发车')
    yes()
    click('writing-reference-remove-0')
    click('writing-generate')
    assert selected() == ['已发车']
    click('consent-cancel')
    click('writing-retry-reference')
    yes()
    click('writing-generate')
    assert selected() == ['已发车']
    yes()
    expect(tid('writing-fill-0')).to_be_visible()
    click('writing-generate')
    assert '本次参考' not in material()
    click('consent-cancel')
    print('PASS WR3 per-item removal, confirmed reuse, cancellation and no silent carry-over')

    host.fill('只转这句话')
    click('writing-restyle')
    assert material() == {'原文': '只转这句话'}
    yes()
    expand(tid('writing-restyle-original'))
    expect(tid('writing-restyle-original')).to_contain_text('只转这句话')
    click('writing-edit-0')
    tid('writing-edit-result-0').fill('微调后的句子')
    click('writing-speak-0')
    expect(preview_text).to_have_text('微调后的句子')
    click('consent-cancel')
    assert page.evaluate('speechSynthesis.spoken') == []
    click('writing-choose-0')
    expect(draft).to_have_value('微调后的句子')
    click('writing-fill-0')
    expect(host).to_have_value('微调后的句子')
    click('writing-fill-1')
    expect(host).not_to_have_value('微调后的句子')
    click('writing-undo')
    expect(host).to_have_value('只转这句话')
    click('writing-reset-result-0')
    expect(tid('writing-edit-result-0')).not_to_have_value('微调后的句子')
    expect(draft).to_have_value('微调后的句子')
    expect(page.locator('#chat .mes')).to_have_count(2)
    print('PASS WR4 edit, preview speech, keep a draft, change choice, undo without sending')

    click('writing-reference')
    tid('consent-choice-0').check()
    yes()
    click('writing-generate')
    assert selected() == ['70']
    yes()
    expect(tid('writing-repeat-reference')).to_be_visible()
    latest.locator('.choice').click()
    expect(tid('writing-repeat-reference')).not_to_be_visible()
    expect(tid('writing-fill-0')).to_have_count(0)
    base['open_room'](page, 'b')
    click('install-writing')
    expect(draft).to_have_value('')
    expect(tid('writing-fill-0')).to_have_count(0)
    expect(host).to_have_value('')
    base['open_room'](page, 't')
    click('open-writing')
    expect(draft).to_have_value('微调后的句子')
    expect(tid('writing-repeat-reference')).not_to_be_visible()
    expect(tid('writing-fill-0')).to_have_count(0)
    expect(host).to_have_value('只转这句话')
    print('PASS WR5 switching candidates and chats releases old references, results and undo')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    parser.add_argument('--workspace', action='store_true', help='build only a disposable offline preview')
    args = parser.parse_args()
    with preview(args.workspace) as source, sync_playwright() as p:
        if not source.is_file():
            raise FileNotFoundError(source)
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
                                    args=['--mute-audio','--disable-background-networking','--disable-sync'])
        ctx = browser.new_context(offline=True, viewport={'width':1160,'height':900})
        ctx.set_default_timeout(5500)
        errors = []
        ctx.route('http**://**/*', lambda route:(errors.append(route.request.url),route.abort()))
        ctx.add_init_script(base['base']['SPEECH'])
        page = ctx.new_page()
        page.on('pageerror', lambda exc:errors.append(str(exc)))
        page.on('dialog', lambda dialog:dialog.accept())
        try:
            page.goto(source.as_uri())
            expect(page.get_by_test_id('install-writing')).to_be_visible()
            writing(page)
            assert not errors, errors
        except Exception:
            print(errors, page.locator('#amin-platform .window').inner_text(timeout=1000)[:640])
            raise
        finally:
            ctx.close()
            browser.close()


if __name__ == '__main__':
    main()
