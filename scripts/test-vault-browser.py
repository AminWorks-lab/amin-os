"""Exercise the packaged preview's local vault in a disposable, offline Edge context."""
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
suite = runpy.run_path(str(Path(__file__).with_name('test-linkage-browser.py')))
base = suite['base']


def exercise(page):
    tid = page.get_by_test_id
    toast = page.locator('#amin-platform .toast')
    amount = tid('status-value-0-0')
    first, second = '锚地甲专属副本', '锚地乙专属副本'

    def click(name):
        tid(name).click()

    def yes(label=None):
        if label:
            expect(tid('consent-yes')).to_have_text(label)
        click('consent-yes')

    def expand(name):
        panel = tid(name)
        expect(panel).to_be_attached()
        if name == 'progress-history' and tid('status-tab-history').count():
            click('status-tab-history')
        if not panel.evaluate('el=>el.open'):
            panel.locator('summary').first.click()

    def recent(count, editor=False):
        if editor:
            expand('progress-history')
        expect(tid('progress-recent')).to_contain_text(f'{count} / 3')
        expand('progress-recent')

    def app(name):
        click('nav-home')
        click('open-' + name)
        if name == 'status':
            click('status-tab-edit')
        expect(tid('progress-source')).to_be_visible()

    def room(key, label):
        page.locator(f'[data-room="{key}"]').click()
        expect(tid('chat-name')).to_contain_text(label)
        click('nav-home')

    def save():
        click('progress-save')
        expect(tid('progress-notice')).to_contain_text('已保存到当前进度')

    def start(n):
        click('install-status')
        click('status-tab-edit')
        click('status-add')
        tid('status-name-0-0').fill('余额')
        tid('status-type-0-0').select_option('number')
        amount.fill(n)
        save()

    def copy_text():
        summary = tid('copies-toggle-0')
        expect(summary).to_be_attached()
        if not summary.evaluate('el=>el.parentElement.open'):
            summary.click()
        return tid('copies-text-0')

    def uninstall_all():
        click('nav-market')
        for name in ('copies', 'status'):
            click('uninstall-' + name)
            yes('卸载并保留资料')
            expect(tid('install-' + name)).to_be_visible()
        click('nav-storage')

    def clear(name):
        click('storage-tab-usage')
        click('clear-' + name)
        yes('永久清除')
        expect(tid('clear-' + name)).to_have_count(0)
        click('storage-tab-backup')

    def export(button):
        with page.expect_download() as task:
            click(button)
        data = task.value.path().read_bytes()
        item = json.loads(data)
        assert item['format'] == 'amin-app-content/1'
        raw = item['progress']['raw']
        info = item['progress']['index']
        assert len(raw.encode()) == info['bytes'] and sha256(raw.encode()).hexdigest() == info['digest']
        return json.loads(raw), {'name': task.value.suggested_filename, 'mimeType': 'application/json', 'buffer': data}

    def verify_removed(key):
        # Read only the three keys for the synthetic chat in our isolated DB.
        remaining = page.evaluate("""async key => {
            const req = indexedDB.open('amin-os-platform-preview-v1');
            req.onupgradeneeded = () => req.transaction.abort();
            const db = await new Promise((resolve,reject)=>{
                req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error);
            });
            try {
                const store=db.transaction('chats','readonly').objectStore('chats');
                const read=k=>new Promise((resolve,reject)=>{
                    const r=store.get(k); r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error);
                });
                const [meta,body,vault]=await Promise.all([read(key),read(['progress',key]),read(['progress-backups',key])]);
                return [!!meta,!!meta?.progress,meta?.progressBackups?.length||0,body!==undefined,vault!==undefined];
            } finally { db.close(); }
        }""", key)
        assert remaining == [True, False, 0, False, False], remaining

    start('100')
    click('nav-market')
    click('install-copies')
    app('copies')
    click('copies-add-world')
    copy_text().fill(first)
    tid('copies-title-0').fill('测试港口')
    save()
    expand('progress-history')
    tid('progress-name').fill('登船前')
    click('progress-pin')
    expect(tid('progress-title-0')).to_have_text('登船前')
    expand('progress-checkpoints')
    tid('progress-retention').select_option('5')
    click('progress-retention-save')
    expect(tid('progress-notice')).to_contain_text('保留最近 5')
    recent(0, editor=True)
    click('progress-recent-create')
    yes('保存本机备份')
    expect(tid('progress-notice')).to_contain_text('已保存并核验')
    recent(1, editor=True)
    original, file = export('progress-recent-export-0')
    assert original['retention'] == 5 and len(original['autoPoints']) == 2
    assert original['pins'][0]['title'] == '登船前'
    assert first in str(original)
    print('PASS V01 两个应用、自动保留数量、命名档、新建并核验本机备份、导出校验')

    copy_text().fill(second)
    save()
    app('status')
    amount.fill('70')
    save()
    recent(1, editor=True)
    click('progress-recent-status-0')
    tid('consent-choice-0').check()
    yes('核对状态差异')
    expect(tid('consent-preview')).to_contain_text('余额')
    yes('只恢复状态栏')
    click('status-tab-edit')
    expect(amount).to_have_value('100')
    app('copies')
    expect(copy_text()).to_have_value(second)
    app('status')
    click('progress-undo')
    yes()
    expect(amount).to_have_value('70')
    print('PASS V02 单独导回状态，副本保持原样，撤销恢复余额')

    recent(1, editor=True)
    click('progress-recent-reset')
    click('consent-cancel')
    recent(1, editor=True)
    click('progress-recent-reset')
    yes('保存本机备份')
    expect(tid('consent-yes')).to_have_text('清空本聊天剧情')
    click('consent-cancel')
    expect(tid('progress-notice')).to_contain_text('未清空')
    recent(2, editor=True)
    click('status-tab-edit')
    expect(amount).to_have_value('70')
    amount.fill('42')
    save()
    recent(2, editor=True)
    click('progress-recent-reset')
    yes('保存本机备份')
    expect(tid('consent-preview')).to_contain_text('1 份存档')
    yes('清空本聊天剧情')
    expect(tid('progress-notice')).to_contain_text('已清空')
    expect(tid('progress-state')).to_have_text('尚无记录')
    expect(amount).to_have_count(0)
    recent(3, editor=True)
    print('PASS V03 首次取消无写入，二次取消保留备份，双确认后当前剧情清空')

    uninstall_all()
    recent(3)
    page.reload()
    click('nav-storage')
    recent(3)
    click('progress-recent-restore-0')
    yes('恢复全部进度')
    expect(toast).to_contain_text('已恢复并核对')
    click('nav-market')
    for name in ('copies', 'status'):
        click('install-' + name)
        expect(tid('open-' + name)).to_be_visible()
    app('status')
    expect(amount).to_have_value('42')
    expand('progress-history')
    expect(tid('progress-title-0')).to_have_text('登船前')
    app('copies')
    expect(copy_text()).to_have_value(second)
    print('PASS V04 最后一个进度应用卸载、重开、数据页整套找回、重装两款应用')

    room('b', '书房')
    start('17')
    click('nav-storage')
    recent(0)
    tid('progress-file').set_input_files(file)
    expect(toast).to_contain_text('归属')
    app('status')
    expect(amount).to_have_value('17')
    room('a', '车站')
    app('status')
    expect(amount).to_have_value('42')
    print('PASS V05 另一个聊天无近期记录，拒绝导入，双方余额保持独立')

    uninstall_all()
    clear('copies')
    recent(3)
    for i in range(3):
        graph, _ = export(f'progress-recent-export-{i}')
        assert set(graph['owners']) == {'amin.status'}
        assert first not in str(graph) and second not in str(graph)
    graph, _ = export('export')
    assert set(graph['owners']) == {'amin.status'}
    assert first not in str(graph) and second not in str(graph)
    clear('status')
    recent(0)
    verify_removed(original['key'])
    print('PASS V06 逐项清除同步移除三份备份中的副本，最后一项清除后核查存储键')

    tid('progress-file').set_input_files(file)
    yes('恢复全部进度')
    expect(toast).to_contain_text('已恢复并核对')
    graph, _ = export('export')
    assert graph == original
    recent(0)
    clear('copies')
    clear('status')
    verify_removed(original['key'])
    room('b', '书房')
    app('status')
    expect(amount).to_have_value('17')
    print('PASS V07 手选原导出文件完整读回，与原图逐项相同，清除不影响其他聊')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    parser.add_argument('--workspace', action='store_true', help='Build a disposable offline preview')
    args = parser.parse_args()
    errors = []
    with suite['local_preview'](args.workspace) as source, \
            TemporaryDirectory(dir=source.parent, prefix='.vault-edge-') as tmp, \
            patch.dict(os.environ, {'TMP': tmp, 'TEMP': tmp, 'TMPDIR': tmp}), sync_playwright() as p:
        digest = sha256(source.read_bytes()).hexdigest().upper()
        print(source.name, digest)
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
                page.goto(source.as_uri())
                exercise(page)
                assert not errors, errors
                assert sha256(source.read_bytes()).hexdigest().upper() == digest, 'Preview changed during run'
                print('PASS V08 预览哈希未变，无外发请求或页面异常')
            except Exception:
                print(errors, page.locator('#amin-platform .window').inner_text(timeout=1000)[:1500])
                raise
            finally:
                context.close()
        finally:
            browser.close()


if __name__ == '__main__':
    main()
