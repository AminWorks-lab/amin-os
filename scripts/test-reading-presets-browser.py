"""Exercise reading in a disposable offline browser with synthetic requests and audio."""
import argparse
from pathlib import Path
import runpy

from playwright.sync_api import expect, sync_playwright

helpers = runpy.run_path(str(Path(__file__).with_name('test-writing-return-browser.py')))
base, preview = (helpers[key] for key in ('base', 'preview'))

# No network fall-through. Give each paragraph distinct dummy bytes so the
# downloaded file can be checked without relying on a decoder or sound device.
MOCK = """
globalThis.recording = {requests: [], played: 0, unexpected: []};
globalThis.fetch = async (url, init) => {
    if (url !== 'https://api.xiaomimimo.com/v1/chat/completions' ||
        init?.method !== 'POST' || init.headers?.Authorization !== 'Bearer fresh-test-only') {
        recording.unexpected.push(String(url));
        throw Error('unexpected fetch');
    }
    const body = JSON.parse(init.body);
    const text = body.messages[1].content;
    recording.requests.push(text);
    const data = btoa((text.includes('对话样本') ? 'D' : 'N').repeat(96));
    return Response.json({choices:[{message:{audio:{data}}}]});
};
globalThis.Audio = class {
    play() {
        if (!this.src.startsWith('blob:')) throw Error('nonlocal playback');
        recording.played++;
        queueMicrotask(() => this.onended?.());
        return Promise.resolve();
    }
    pause() {}
    removeAttribute() {}
    load() {}
};
"""

# Inspect only test writes in this clean in-memory context. The dummy value
# should never reach an IndexedDB key or value, even transiently.
WATCH = """
globalThis.credentialWrites = 0;
for (const key of ['add', 'put']) {
    const original = IDBObjectStore.prototype[key];
    IDBObjectStore.prototype[key] = function(...args) {
        if (/discard-test-only|fresh-test-only/.test(JSON.stringify(args))) credentialWrites++;
        return original.apply(this, args);
    };
}
"""


def exercise(page):
    shell = page.locator('#amin-platform')
    tid = shell.get_by_test_id
    read = lambda name: tid('reading-' + name)
    click = lambda name: tid(name).click()

    def settings():
        read('tab-service').click()
        expect(read('provider')).to_be_visible()

    def history():
        read('tab-history').click()
        expect(read('history-search')).to_be_visible()

    def install():
        click('nav-market')
        click('install-reading')
        click('open-reading')
        expect(read('text')).to_be_visible()

    def idle():
        assert page.evaluate('recording') == {'requests': [], 'played': 0, 'unexpected': []}
        assert page.evaluate('speechSynthesis.spoken') == []
        assert page.evaluate('credentialWrites') == 0

    expect(tid('install-writing')).to_be_visible()
    install()
    expect(read('tabs')).to_be_visible()
    expect(read('play')).to_be_visible()
    expect(read('settings')).not_to_be_visible()
    expect(read('history-search')).not_to_be_visible()
    expect(read('provider')).to_have_count(0)
    read('text').fill('仅留在原页的草稿')
    read('tab-sound').click()
    expect(read('engine')).to_be_visible()
    expect(read('dialogueRate')).to_be_visible()
    expect(read('text')).not_to_be_visible()
    expect(read('play')).not_to_be_visible()
    settings()
    read('provider').select_option('mimo-direct')
    read('voice-prompt').fill('温和的女声')
    history()
    expect(read('provider')).not_to_be_visible()
    expect(read('history-status')).to_contain_text('还没有本机音频')
    read('tab-play').click()
    expect(read('text')).to_have_value('仅留在原页的草稿')
    settings()
    expect(read('voice-prompt')).to_have_value('温和的女声')
    idle()
    print('PASS RP6 play first, sound, service and recordings preserve unsaved fields without playback')
    read('mimo-key').fill('discard-test-only')
    read('dialogue-emotion').select_option('custom')
    read('dialogue-instruction').fill('轻声问候')
    read('narration-emotion').select_option('认真')
    read('preset-name').fill('车站双声')
    read('preset-save').click()
    expect(read('preset-status')).to_contain_text('已保存到本聊天')
    read('voice-prompt').fill('尚未保存')
    read('preset-load').click()
    expect(read('mimo-key')).to_have_value('')
    expect(read('voice-prompt')).to_have_value('温和的女声')
    expect(read('engine')).to_have_value('local')
    idle()
    print('PASS RP1 saved and loaded voice form without credential persistence, engine change or speech')

    base['open_room'](page, 'b')
    install()
    settings()
    expect(read('preset-list').locator('option')).to_have_count(0)
    expect(read('voice-prompt')).to_have_value('')
    base['open_room'](page, 'a')
    click('open-reading')
    settings()
    expect(read('preset-list').locator('option')).to_have_count(1)
    expect(read('preset-list')).to_contain_text('车站双声')
    read('preset-load').click()
    expect(read('dialogue-instruction')).to_have_value('轻声问候')
    expect(read('narration-emotion')).to_have_value('认真')
    expect(read('mimo-key')).to_have_value('')
    read('configure').click()
    expect(read('service-status')).to_contain_text('缺少')
    expect(read('engine')).to_have_value('local')
    read('mimo-key').fill('fresh-test-only')
    read('configure').click()
    expect(read('service-status')).to_contain_text('已应用')
    expect(read('mimo-key')).to_have_value('')
    expect(read('engine')).to_have_value('legacy')
    idle()
    print('PASS RP2 A/B/A isolates presets, restores distinct emotions and requires a fresh credential')

    read('tab-play').click()
    read('text').fill('旁白样本。“对话样本。”收尾样本。')
    read('generate').click()
    expect(tid('consent-preview')).to_contain_text('轻声问候')
    expect(tid('consent-preview')).to_contain_text('对话样本')
    click('consent-cancel')
    expect(read('status')).not_to_contain_text('等待')
    idle()
    read('generate').click()
    click('consent-yes')
    expect(read('status')).to_contain_text('已生成 3 段')
    expect(read('status')).not_to_contain_text('仅本次会话')
    assert len(page.evaluate('recording.requests')) == 3
    assert page.evaluate('recording.played') == 0
    print('PASS RP3 cancellation is silent and confirmed generation archives three synthetic segments')

    history()
    expect(read('history-status')).to_have_text('共 3 段')
    read('history-type').select_option('narration')
    expect(read('history-status')).to_have_text('共 2 段')
    read('history-search').fill('收尾样本')
    expect(read('history-status')).to_have_text('共 1 段')
    expect(read('history')).to_contain_text('第 3 段')
    read('tab-play').click()
    expect(read('text')).to_have_value('旁白样本。“对话样本。”收尾样本。')
    history()
    expect(read('history-type')).to_have_value('narration')
    expect(read('history-search')).to_have_value('收尾样本')
    expect(read('history-status')).to_have_text('共 1 段')
    read('history-search').fill('')
    read('history-type').select_option('dialogue')
    expect(read('history-status')).to_have_text('共 1 段')
    expect(read('history')).to_contain_text('第 2 段')
    read('batch-0').click()
    expect(read('history-status')).to_contain_text('原稿顺序 · 3 条录音')
    labels = read('history').locator('.panel strong').all_text_contents()
    assert len(labels) == 3 and all('第 ' + str(i) + ' 段' in s for i, s in enumerate(labels, 1)), labels
    read('replay-1').click()
    expect(read('status')).to_contain_text('重听完成')
    assert page.evaluate('recording.played') == 1
    with page.expect_download() as event:
        read('download-1').click()
    download = event.value
    assert '第002段' in download.suggested_filename, download.suggested_filename
    assert download.path().read_bytes() == b'D' * 96
    read('history-reset').click()
    expect(read('history-status')).to_have_text('共 3 段')
    print('PASS RP4 category, search, ordered batch, offline replay and exact segment download')

    base['open_room'](page, 'b')
    click('open-reading')
    history()
    expect(read('history-status')).to_contain_text('还没有本机音频')
    expect(read('replay-0')).to_have_count(0)
    base['open_room'](page, 'a')
    click('open-reading')
    history()
    expect(read('history-status')).to_have_text('共 3 段')
    assert len(page.evaluate('recording.requests')) == 3
    assert page.evaluate('recording.played') == 1
    assert page.evaluate('recording.unexpected') == []
    assert page.evaluate('speechSynthesis.spoken') == []
    assert page.evaluate('credentialWrites') == 0
    print('PASS RP5 recordings remain in their own chat, no extra synthesis or automatic playback')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    parser.add_argument('--workspace', action='store_true', help='build only a disposable offline preview')
    args = parser.parse_args()
    with preview(args.workspace) as source, sync_playwright() as p:
        if not source.is_file():
            raise FileNotFoundError(source)
        browser = p.chromium.launch(executable_path=args.browser, headless=True,
                                    args=['--mute-audio', '--disable-background-networking', '--disable-sync'])
        ctx = browser.new_context(offline=True, accept_downloads=True, viewport={'width': 1160, 'height': 900})
        ctx.set_default_timeout(5500)
        errors = []
        ctx.route('http**://**/*', lambda route: (errors.append(route.request.url), route.abort()))
        ctx.add_init_script(base['base']['SPEECH'] + MOCK + WATCH)
        page = ctx.new_page()
        page.on('pageerror', lambda exc: errors.append(str(exc)))
        try:
            page.goto(source.as_uri())
            exercise(page)
            assert not errors, errors
        except Exception:
            print(errors, page.locator('#amin-platform .window').inner_text(timeout=1000)[:700])
            raise
        finally:
            ctx.close()
            browser.close()


if __name__ == '__main__':
    main()
