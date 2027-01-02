"""Verify one-request linkage in a disposable offline preview, with no external model."""
import argparse
import json
from pathlib import Path
import re
import runpy

from playwright.sync_api import expect, sync_playwright

base = runpy.run_path(str(Path(__file__).with_name('test-linkage-browser.py')))
REPLY = '行程 · 人数=3'
OTHER = '林岚对我说：“只有我们两个人。”'

# Observe the preview's actual host prompt and reply before the plugin reads it.
# Only the explicitly missing-tail case changes host data. The simulated model
# then returns plain text to all listeners before the host renders the new row.
TRACE = r"""() => {
    const ctx = SillyTavern.getContext();
    const trace = window.inlineTrace = { prompts: [], replies: [], extra: [], omit: false };
    const generate = ctx.generateRaw, emit = ctx.eventSource.emit;
    ctx.generateRaw = function(options) {
        trace.extra.push(options.prompt);
        return generate.apply(this, arguments);
    };
    ctx.eventSource.emit = function(name, ...args) {
        if (name === 'MESSAGE_RECEIVED') {
            const row = ctx.chat[args[0]];
            trace.replies.push(row.mes);
            if (trace.omit) {
                trace.omit = false;
                const text = row.mes.replace(/\s*<!--AMINOS:[a-f0-9]{32}\r?\n[^\r\n]+\r?\n-->\s*$/, '');
                row.mes = row.swipes[row.swipe_id] = text;
            }
        }
        const pending = emit.apply(this, arguments);
        if (name !== 'GENERATE_AFTER_DATA') return pending;
        return pending.then(result => {
            trace.prompts.push(structuredClone(args[0].prompt));
            return result;
        });
    };
}"""


def exercise(page, missing):
    tid = page.get_by_test_id
    click = lambda name: tid(name).click()
    yes = lambda: click('consent-yes')
    app = lambda name: base['app'](page, name)
    rows = page.locator('#chat .mes')
    last = rows.last
    preview = tid('consent-preview')
    trace = lambda: page.evaluate('window.inlineTrace')
    expect(tid('install-writing')).to_be_visible()
    page.evaluate(TRACE)
    click('minimize')
    base['open_room'](page, 'j')
    app('status')
    expect(tid('status-value-0-0')).to_have_value('2')
    app('linkage')
    expect(tid('link-reanalyze')).to_have_count(0)
    click('linkage-tab-automatic')
    expect(tid('content')).to_contain_text('尚未授权')
    click('link-start')
    expect(preview).to_contain_text('状态面板')
    yes()
    expect(tid('link-delivery')).to_have_value('inline')
    expect(tid('link-field-0')).to_have_value('skip')
    expect(tid('link-input')).to_be_hidden()
    click('link-auto-status')
    expect(tid('link-field-0')).to_have_value('auto')
    expect(tid('link-budget')).to_contain_text('选中 1/120')
    base['fits'](page)
    click('link-authorize')
    expect(preview).to_contain_text('行程 · 人数')
    expect(preview).not_to_contain_text('钱包')
    expect(preview).to_contain_text('<!--AMINOS:')
    click('consent-cancel')
    expect(tid('link-off')).to_have_count(0)
    click('link-authorize')
    yes()
    expect(tid('link-current-delivery')).to_contain_text('同次生成')
    expect(tid('link-off')).to_be_visible()
    base['fits'](page)
    click('linkage-tab-view')
    expect(tid('link-reanalyze')).to_be_visible()
    assert trace()['extra'] == []
    if missing:
        page.evaluate('window.inlineTrace.omit = true')
    else:
        print('PASS I01 initial state, explicit single-field authorization, cancel and approve, 320px layout')
        page.set_viewport_size({'width': 1280, 'height': 900})

    page.locator('.demo > summary').click()
    page.locator('#advance').click()
    expect(rows).to_have_count(3)
    if missing:
        expect(page.locator('.toast')).to_contain_text('没有收到可用的同次更新')
    else:
        expect(tid('link-notice')).to_contain_text('已按授权更新')
    recorded = trace()
    assert len(recorded['prompts']) == len(recorded['replies']) == 1
    assert not recorded['extra'] and not recorded['omit']
    systems = [row['content'] for row in recorded['prompts'][0] if row['role'] == 'system']
    assert len(systems) == 1, systems
    system = systems[0]
    fields = json.loads(next(s for s in system.splitlines() if s.startswith('{"fields":')))['fields']
    assert len(fields) == 1 and fields[0]['title'].endswith('行程 · 人数') and fields[0]['value'] == '2', fields
    nonce, = re.findall(r'<!--AMINOS:([a-f0-9]{32})\r?\n', system)
    assert nonce != '0' * 32
    body, tail = recorded['replies'][0].split('<!--AMINOS:' + nonce)
    assert body.rstrip() == REPLY and tail.strip().endswith('-->')
    event, = json.loads(tail.strip()[:-3])['events']
    assert event['quote'] in REPLY
    assert event['changes'] == [{'field': fields[0]['field'], 'after': '3'}]
    expect(last.locator('.mes_text')).to_have_text(REPLY)
    host = page.evaluate('SillyTavern.getContext().chat.at(-1)')
    assert host['mes'] == REPLY and host['swipes'] == [REPLY, OTHER], host

    def reanalyze():
        click('link-reanalyze')

    def status(value):
        app('status')
        expect(tid('status-value-0-0')).to_have_value(value)

    if missing:
        status('2')
        app('linkage')
        reanalyze()
        expect(preview).to_contain_text(REPLY)
        expect(preview).not_to_contain_text('钱包')
        click('consent-cancel')
        expect(tid('link-reanalyze')).to_be_enabled()
        assert not trace()['extra']
        reanalyze()
        expect(preview).to_contain_text(REPLY)
        yes()
        expect(tid('link-review')).to_contain_text('行程 · 人数')
        expect(tid('link-event-0')).to_be_checked()
        click('link-save')
        expect(preview).to_contain_text('人数')
        click('consent-cancel')
        expect(tid('link-event-0')).to_be_checked()
        click('link-save')
        yes()
        expect(tid('link-notice')).to_contain_text('一起保存')
        raw, = trace()['extra']
        request = json.loads(next(s for s in raw.splitlines() if s.startswith('{"floor":')))
        assert request['reply'] == REPLY and 'input' not in request
        assert request['fields'] == fields, request
        print('PASS I05 missing segment keeps body, no fallback, manual retry asks before request and save')
    else:
        expect(last.get_by_test_id('floor-summary')).to_contain_text('本楼变更')
        print('PASS I02 nonce-bound update, only selected field, clean body and candidates, no extra request')

    status('3')
    app('linkage')
    reanalyze()
    expect(tid('link-notice')).to_contain_text('已处理')
    expect(tid('consent-yes')).to_have_count(0)
    expect(tid('link-review')).to_have_count(0)
    status('3')
    last.locator('.choice').click()
    expect(last.locator('.mes_text')).to_have_text(OTHER)
    expect(tid('status-value-0-0')).to_have_text('2')
    last.locator('.choice').click()
    expect(last.locator('.mes_text')).to_have_text(REPLY)
    expect(tid('status-value-0-0')).to_have_text('3')
    click('status-tab-edit')
    click('progress-undo')
    yes()
    expect(tid('progress-notice')).to_contain_text('已撤销')
    click('status-tab-view')
    expect(tid('status-value-0-0')).to_have_text('2')
    assert len(trace()['extra']) == int(missing) and len(trace()['prompts']) == 1
    if missing:
        print('PASS I06 manual save protected from replay and reversible without another request')
        return
    print('PASS I03 no double application, sibling isolated, undo restores 2')

    def no_inline():
        page.locator('#advance').click()
        expect(rows).to_have_count(3)
        expect(page.locator('#prompt-result pre')).to_contain_text('本次没有附加资料')
        assert not any('AMINOS:' in str(row) for row in trace()['prompts'][-1])

    base['open_room'](page, 'b')
    expect(tid('install-writing')).to_be_visible()
    no_inline()
    base['open_room'](page, 'j')
    app('linkage')
    click('linkage-tab-automatic')
    expect(tid('link-current-delivery')).to_contain_text('同次生成')
    click('link-off')
    expect(tid('link-off')).to_have_count(0)
    page.locator('#rewind').click()
    expect(rows).to_have_count(2)
    no_inline()
    status('2')
    assert len(trace()['prompts']) == 3 and not trace()['extra']
    print('PASS I04 authorization stays in one chat and revocation stops future injection')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    parser.add_argument('--workspace', action='store_true', help='use a disposable offline preview')
    args = parser.parse_args()
    with base['local_preview'](args.workspace) as source, sync_playwright() as pw:
        if not source.is_file():
            raise FileNotFoundError(source)
        print(source.name)
        browser = pw.chromium.launch(executable_path=args.browser, headless=True,
            args=['--mute-audio', '--disable-background-networking', '--disable-sync', '--disable-extensions'])
        try:
            for missing in (False, True):
                errors = []
                context = browser.new_context(offline=True, service_workers='block',
                    viewport={'width': 1280 if missing else 320, 'height': 900})
                try:
                    context.set_default_timeout(5500)
                    context.add_init_script(base['base']['SPEECH'])
                    context.route('http**://**/*', lambda route: (errors.append(route.request.url), route.abort()))
                    context.route_web_socket('**/*', lambda ws: (errors.append(ws.url), ws.close()))
                    page = context.new_page()
                    page.on('pageerror', lambda error: errors.append(str(error)))
                    page.goto(source.as_uri())
                    exercise(page, missing)
                    assert not errors, errors
                except Exception:
                    print('missing', missing, errors, page.locator('#amin-platform .window').inner_text(timeout=1000)[:650])
                    raise
                finally:
                    context.close()
            print('PASS zero external requests and zero uncaught page errors')
        finally:
            browser.close()


if __name__ == '__main__':
    main()
