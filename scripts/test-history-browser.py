"""Offline round-trip of synthetic history through the packaged preview, in disposable Edge."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

sys.stdout.reconfigure(encoding='utf-8')
base = runpy.run_path(str(Path(__file__).with_name('test-platform-browser.py')))
ROOT, SOURCE = base['ROOT'], base['SOURCE']
NOTE = '返程之前\n<a href="https://example.invalid/">只是备注</a>'


def exercise(page):
    tid = page.get_by_test_id

    def click(name):
        tid(name).click()

    def expand(name):
        panel = tid(name)
        if not panel.evaluate('e=>e.open'):
            panel.locator('summary').first.click()

    def amount(n):
        tid('status-value-0-0').fill(str(n))
        click('progress-save')
        expect(tid('progress-notice')).to_contain_text('已保存到当前进度')
        expect(tid('status-value-0-0')).to_have_value(str(n))

    def setup(n):
        click('install-status')
        expect(tid('progress-state')).to_have_text('尚无记录')
        click('status-add')
        tid('status-name-0-0').fill('余额')
        tid('status-type-0-0').select_option('number')
        amount(n)

    def room(code, label):
        page.locator(f'[data-room="{code}"]').click()
        expect(tid('chat-name')).to_contain_text(label)
        click('nav-home')

    def export(branch=False):
        with page.expect_download() as task:
            click('progress-branch-0' if branch else 'progress-export-0')
            if branch:
                click('consent-yes')
        data = task.value.path().read_bytes()
        item = json.loads(data)
        assert item['format'] == ('amin-branch-point/1' if branch else 'amin-app-content/1')
        payload = item['progress']
        assert payload['point'] is True
        assert sha256(payload['raw'].encode()).hexdigest() == payload['index']['digest']
        assert '林岚收起车票' not in payload['raw'] and '我们还有多久出发' not in payload['raw']
        snap = json.loads(payload['raw'])
        assert len(snap['changes']) == len(snap['pins']) == 1
        assert snap['pins'][0]['note'] == NOTE
        return {'name': task.value.suggested_filename, 'mimeType': 'application/json', 'buffer': data}

    def inspect(upload):
        expand('progress-history')
        expand('progress-backup-list')
        tid('progress-backup-picker').set_input_files(upload)
        expect(tid('progress-backup-results')).to_contain_text(upload['name'])
        click('progress-backup-open-0')

    def load_undo(previous):
        click('progress-load-0')
        expect(tid('consent-preview')).to_contain_text('余额')
        click('consent-yes')
        expect(tid('status-value-0-0')).to_have_value('100')
        click('progress-undo')
        click('consent-yes')
        expect(tid('status-value-0-0')).to_have_value(previous)

    setup(100)
    expand('progress-history')
    tid('progress-name').fill('车站')
    tid('progress-note').fill('原备注')
    click('progress-pin')
    expect(tid('progress-saved-note-0')).to_have_text('原备注')
    tid('progress-edit-note-0').locator('..').locator('summary').click()
    tid('progress-edit-note-0').fill(NOTE)
    click('progress-update-note-0')
    expect(tid('progress-saved-note-0')).to_have_text(NOTE)
    expect(tid('progress-saved-note-0').locator('a')).to_have_count(0)
    amount(80)
    amount(70)
    page.reload()
    click('nav-home')
    click('open-status')
    expand('progress-history')
    expect(tid('progress-saved-note-0')).to_have_text(NOTE)
    expect(tid('status-value-0-0')).to_have_value('70')
    print('PASS H01 保存、编辑、重开后纯文本备注与余额独立')
    click('progress-versions')
    click('progress-filters')
    tid('progress-filter-speaker').select_option(label='角色 · 林岚')
    expect(tid('progress-results')).to_contain_text('符合条件的记录 · 3')
    expect(tid('progress-latest')).to_be_disabled()
    click('progress-previous')
    expect(tid('progress-results')).to_contain_text('第 2 条起')
    click('progress-previous')
    expect(tid('progress-previous')).to_be_disabled()
    expect(tid('progress-recover-1')).to_have_count(0)
    click('progress-next')
    expect(tid('progress-recover-1')).to_be_visible()
    click('progress-latest')
    expect(tid('progress-results')).to_contain_text('第 1 条起')
    click('progress-back-editor')
    expect(tid('status-value-0-0')).to_have_value('70')
    print('PASS H02 按发言人筛选、较早、较新、最新、返回编辑不改当前值')
    expand('progress-history')
    point, branch = export(), export(True)
    click('progress-delete-0')
    click('consent-yes')
    expect(tid('progress-title-0')).to_have_count(0)
    inspect(point)
    click('consent-cancel')
    expect(tid('progress-title-0')).to_have_count(0)
    click('progress-backup-open-0')
    click('consent-yes')
    expect(tid('progress-saved-note-0')).to_have_text(NOTE)
    expect(tid('status-value-0-0')).to_have_value('70')
    load_undo('70')
    print('PASS H03 下载真实单档，删除名称、取消、收纳、读回与撤销')
    room('b', '书房')
    setup(45)
    inspect(point)
    expect(tid('progress-notice')).to_contain_text('归属')
    expect(tid('consent-yes')).to_have_count(0)
    expect(tid('progress-title-0')).to_have_count(0)
    expect(tid('status-value-0-0')).to_have_value('45')
    inspect(branch)
    expect(tid('consent-yes')).to_have_text('收纳存档')
    click('consent-yes')
    expect(tid('progress-saved-note-0')).to_have_text(NOTE)
    expect(tid('status-value-0-0')).to_have_value('45')
    load_undo('45')
    room('g', '海边')
    setup(12)
    inspect(branch)
    expect(tid('progress-notice')).to_contain_text('同一账号')
    expect(tid('progress-title-0')).to_have_count(0)
    expect(tid('status-value-0-0')).to_have_value('12')
    room('a', '车站')
    click('open-status')
    expect(tid('status-value-0-0')).to_have_value('70')
    print('PASS H04 普通档拒绝其他聊天，分支只在同角色收纳，群聊拒绝，源聊不变')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    args = parser.parse_args()
    digest = sha256(SOURCE.read_bytes()).hexdigest().upper()
    print(SOURCE.name, digest)
    errors = []
    with TemporaryDirectory(dir=ROOT / "dist", prefix='.history-edge-') as tmp, \
            patch.dict(os.environ, {'TMP': tmp, 'TEMP': tmp, 'TMPDIR': tmp}), sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.browser, headless=True, downloads_path=tmp,
            args=['--mute-audio', '--disable-extensions', '--disable-background-networking',
                  '--disable-sync', '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND'])
        try:
            context = browser.new_context(offline=True, service_workers='block', accept_downloads=True,
                                          viewport={'width': 1366, 'height': 920})
            context.set_default_timeout(6000)
            context.add_init_script(base['SPEECH'])
            context.add_init_script("Object.defineProperty(navigator,'clipboard',{value:undefined})")
            for pattern in ('https://**/*', 'http://**/*'):
                context.route(pattern, lambda route: (errors.append(route.request.url), route.abort()))
            context.route_web_socket('**/*', lambda ws: (errors.append(ws.url), ws.close()))
            page = context.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            try:
                page.goto(SOURCE.as_uri())
                exercise(page)
                assert not errors, errors
                assert sha256(SOURCE.read_bytes()).hexdigest().upper() == digest, 'Preview changed during run'
                print('PASS H05 预览哈希未变，未触发外发请求或页面异常')
            except Exception:
                print(errors, page.locator('#amin-platform .window').inner_text(timeout=1000)[:1100])
                raise
            finally:
                context.close()
        finally:
            browser.close()


if __name__ == '__main__':
    main()
