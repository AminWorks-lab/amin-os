"""Offline acceptance for two local sample packages in the shipped preview."""
import argparse
from contextlib import nullcontext
import hashlib
import json
import os
from pathlib import Path
import runpy

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))['version']
PREVIEW = ROOT / 'dist' / f'AminOS-platform-{VERSION}-preview.html'
SAMPLES = ROOT / 'docs/sample-app'
FIRST = SAMPLES / 'scene-notes.json'
UPDATE = SAMPLES / 'scene-notes-1.1.json'
APP = 'demo.scene-notes'


def exercise(page, source=PREVIEW):
    tid = page.get_by_test_id

    def ext(name):
        return tid('extensions-' + name)

    def action(name):
        return ext(name + '-' + APP)

    def field(name):
        return ext('field-' + name)

    def tab(name):
        button = ext('tab-' + name)
        button.click()
        expect(button).to_have_attribute('aria-selected', 'true')

    def workshop(install=False):
        if install:
            tid('nav-market').click()
            tid('install-extensions').click()
        else:
            tid('nav-home').click()
        tid('open-extensions').click()
        expect(ext('tabs').get_by_role('tab')).to_have_count(3)
        if install:
            expect(ext('tab-install')).to_have_attribute('aria-selected', 'true')
            expect(ext('file')).to_be_visible()

    def room(key, title):
        page.locator(f'[data-room="{key}"]').click()
        expect(tid('chat-name')).to_contain_text(title)

    def load(path, verb='安装'):
        tab('install')
        expect(action('clear')).to_be_hidden()
        ext('file').set_input_files(path)
        expect(ext('install')).to_have_text(verb)
        expect(tid('content')).to_contain_text(APP)
        expect(tid('content')).to_contain_text('无脚本、网络或宿主权限')

    def install():
        ext('install').click()
        expect(ext('notice')).to_contain_text('已更新当前聊天')
        expect(ext('tab-view')).to_have_attribute('aria-selected', 'true')
        expect(ext('file')).to_be_hidden()
        expect(action('disable')).to_be_hidden()
        action('open').click()

    def save():
        ext('save').click()
        expect(ext('notice')).to_contain_text('表单已保存到当前聊天')

    def verify(title='', day='', phase='', notes='', ended=False, clue=None):
        for key, text in [('title', title), ('day', day), ('phase', phase), ('next', notes)]:
            expect(field(key)).to_have_value(text)
        expect(field('ended')).to_be_checked(checked=ended)
        if clue is None:
            expect(field('clue')).to_have_count(0)
        else:
            expect(field('clue')).to_have_value(clue)

    def reject(payload, error):
        ext('paste').fill(payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False))
        ext('preview').click()
        expect(ext('notice')).to_contain_text(error)
        expect(ext('install')).to_have_count(0)
        expect(action('open')).to_have_count(1)

    def clear(accept, label):
        tab('manage')
        messages = []

        def confirm(dialog):
            messages.append(dialog.message)
            if accept:
                dialog.accept()
            else:
                dialog.dismiss()

        page.once('dialog', confirm)
        action('clear').click()
        assert len(messages) == 1 and APP in messages[0] and label in messages[0], messages

    page.goto(source.as_uri())
    workshop(install=True)
    load(FIRST)
    expect(tid('content')).to_contain_text('1.0.0')
    ext('cancel').click()
    expect(action('open')).to_have_count(0)
    load(FIRST)
    install()
    verify()
    station = ('车站 · 黄昏', '12', '探索', '先问站长\n再查公告', True)
    field('title').fill(station[0])
    field('day').fill('12.5')
    field('phase').select_option(station[2])
    field('next').fill(station[3])
    field('ended').check()
    ext('save').click()
    expect(ext('notice')).to_contain_text('故事第几天')
    field('day').fill(station[1])
    save()
    page.reload()
    workshop()
    expect(ext('tab-view')).to_have_attribute('aria-selected', 'true')
    expect(ext('file')).to_be_hidden()
    action('open').click()
    verify(*station)
    print('PASS E01 real file, reject invalid integer, five field types and reload')

    ext('back').click()
    load(UPDATE, '更新')
    expect(tid('content')).to_contain_text('1.0.0 → 1.1.0')
    expect(tid('content')).to_contain_text('新增 · 留给下一场的线索')
    ext('cancel').click()
    expect(ext('tab-install')).to_have_attribute('aria-selected', 'true')
    expect(ext('paste')).to_have_value(UPDATE.read_text(encoding='utf-8').replace('\r\n', '\n'))
    tab('view')
    action('open').click()
    verify(*station)
    ext('back').click()
    load(UPDATE, '更新')
    install()
    verify(*station, clue='')
    field('phase').select_option('转场')
    field('clue').fill('末班车票')
    save()
    updated = (*station[:2], '转场', *station[3:], '末班车票')
    verify(*updated)
    print('PASS E02 cancel and apply compatible upgrade, retain original answers')

    room('b', '书房')
    workshop(install=True)
    expect(action('open')).to_have_count(0)
    expect(ext('paste')).to_have_value('')
    load(FIRST)
    install()
    verify()
    field('title').fill('书房 · 清晨')
    save()
    room('a', '车站')
    workshop()
    action('open').click()
    verify(*updated)
    ext('back').click()
    print('PASS E03 same role, independent packages, versions and values per chat')

    current = json.loads(UPDATE.read_text(encoding='utf-8'))
    newer = {**current, 'version':'1.2.0'}
    tab('install')
    reject('{bad json', 'JSON 无法解析')
    reject({**newer, 'format':'other/1'}, '不支持此包格式')
    reject({**newer, 'script':'unsupported'}, '不接受脚本')
    reject({**newer, 'fields':[{**current['fields'][0], 'script':'unsupported'}]}, '不接受脚本')
    reject({**newer, 'fields':[{**current['fields'][0], 'type':'script'}]}, '不支持此字段类型')
    reject({**newer, 'fields':current['fields'][:-1]}, '更新移除或改变了原字段')
    reject(FIRST.read_text(encoding='utf-8'), '版本须高于')
    ext('file').set_input_files(dict(name='large.json', mimeType='application/json', buffer=b' ' * 32769))
    expect(ext('notice')).to_contain_text('包大小上限')
    tab('view')
    action('open').click()
    verify(*updated)
    ext('back').click()
    print('PASS E04 malformed files, scripts, incompatible upgrades, downgrade and oversize blocked')

    tab('manage')
    action('disable').click()
    expect(action('enable')).to_be_visible()
    expect(action('open')).to_have_count(0)
    action('enable').click()
    action('uninstall').click()
    expect(action('restore')).to_be_visible()
    expect(action('open')).to_have_count(0)
    page.reload()
    workshop()
    clear(False, '彻底移除包和资料')
    action('restore').click()
    tab('view')
    action('open').click()
    verify(*updated)
    ext('back').click()
    print('PASS E05 disable, re-enable, uninstall, cancel erase and restore after reload')

    tab('manage')
    action('uninstall').click()
    expect(action('restore')).to_be_visible()
    clear(True, '彻底移除包和资料')
    expect(action('restore')).to_have_count(0)
    expect(action('clear')).to_have_count(0)
    page.reload()
    workshop()
    expect(ext('tab-install')).to_have_attribute('aria-selected', 'true')
    expect(ext('file')).to_be_visible()
    load(UPDATE)
    install()
    verify(clue='')
    room('b', '书房')
    workshop()
    action('open').click()
    verify('书房 · 清晨')
    print('PASS E06 erase package and values in A, fresh install, B remains on 1.0.0')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default=os.getenv('AMIN_BROWSER', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'))
    parser.add_argument('--workspace', action='store_true', help='build only a disposable offline preview')
    args = parser.parse_args()
    preview = (runpy.run_path(str(Path(__file__).with_name('test-writing-return-browser.py')))['preview'](True)
               if args.workspace else nullcontext(PREVIEW))
    with preview as source, sync_playwright() as p:
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        print('Preview SHA-256', digest)
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
            args=['--mute-audio', '--disable-background-networking', '--disable-sync', '--disable-extensions'])
        try:
            errors = []
            ctx = browser.new_context(offline=True, service_workers='block', viewport={'width':1400, 'height':900})
            ctx.set_default_timeout(5500)

            def intercept(route):
                if route.request.url == source.as_uri():
                    route.continue_()
                else:
                    errors.append(route.request.url[:120])
                    route.abort()

            ctx.route('**/*', intercept)
            page = ctx.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            exercise(page, source)
            assert not errors, errors
            assert hashlib.sha256(source.read_bytes()).hexdigest() == digest, 'Preview changed during test'
            print('PASS E07 no external requests or page errors')
        finally:
            browser.close()


if __name__ == '__main__':
    main()
