"""Exercise an unmodified AminOS release ZIP against an offline TT contract double."""
import argparse
import hashlib
import io
import json
from pathlib import Path
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = 'https://tt.invalid'
EXT = '/scripts/extensions/third-party/amin/'
HTML = """<!doctype html><meta charset=utf-8>
<div id="chat"></div><textarea id="send_textarea"></textarea>
<link rel="stylesheet" href="{css}"><script type="module" src="/mock.js"></script>"""

# The host's source lease is deliberately separate from chat state. No real
# Tauri API, OS path, account or saved room is reachable from this page.
MOCK = r"""
const defs = new Map(), leases = new Map(), events = new Map();
let frozen = false;
const stats = {loads:[], saves:0, settings:0, mounts:0, unmounts:0};
const types = Object.fromEntries(('CHAT_CHANGED APP_READY MESSAGE_EDITED MESSAGE_UPDATED ' +
    'MESSAGE_SWIPED MESSAGE_SWIPE_DELETED MESSAGE_RECEIVED MESSAGE_DELETED MESSAGE_SENT ' +
    'GENERATION_STARTED GENERATION_ENDED GENERATION_STOPPED').split(' ').map(n=>[n,n]));
const bus = {
    on(type,fn) { if(!events.has(type)) events.set(type,new Set()); events.get(type).add(fn); },
    removeListener(type,fn) { events.get(type)?.delete(fn); },
    emit(type,...args) { for(const fn of events.get(type)??[]) fn(...args); }
};
const surface = {
    protocolVersion:1, isManagedOwnershipRequired:()=>true,
    registerParticipant(def) {
        if (frozen || defs.has(def.id) || def.protocolVersion!==1 || typeof def.didMount!=='function')
            throw Error('late, invalid or duplicate participant');
        defs.set(def.id,def);
        return Object.freeze({fault(error){throw error;}});
    }
};
globalThis.__TAURITAVERN__ = {api:{chatSurface:surface}};
const template = (key) => {
    const twin=key==='twins'||key==='failed';
    const choices=['A',twin?'A':'B'];
    return [{name:'Host',mes:'system',is_system:true,extra:{}},
            {name:'Guide',mes:'Start',send_date:'01',extra:{}},
            {name:'Guide',mes:'A',send_date:'02',extra:{local:1},swipe_id:0,
                swipes:choices,swipe_info:choices.map(()=>({send_date:'02',extra:{local:1}}))}];
};
const directory = {a:'same',b:'same',twins:'twins',other:'same',group:'same',failed:'failed'};
let current='', chat=[], metadata={}, coldSource, resume, hydrateMode='ok';
const settings = JSON.parse(sessionStorage.getItem('prefs')||'{}');
const ctx = ()=>({
    chat,chatMetadata:metadata,extensionSettings:settings,characterId:0,
    groupId:current==='group'?'g':undefined,groups:[{id:'g',name:'Team'}],
    characters:[{avatar:current==='other'?'other.png':'guide.png',name:'Guide'}],
    eventSource:bus,eventTypes:types, getCurrentChatId:()=>directory[current],
    saveSettingsDebounced(){stats.settings++;sessionStorage.setItem('prefs',JSON.stringify(settings));},
    async saveChat(){stats.saves++;persist();},
    getRequestHeaders:()=>({'Content-Type':'application/json'}),
});
globalThis.SillyTavern = {getContext:ctx};
function persist(){ sessionStorage.setItem('chat-'+current,JSON.stringify(chat)); }
function unmount(el) {
    const lease=leases.get(el);
    if(!lease) return;
    lease.controller.abort();
    for (const dispose of lease.cleanups.reverse()) dispose();
    leases.delete(el);stats.unmounts++;
    if (el.querySelector('.amin-platform-actions,.amin-floor-stack')) throw Error('mount lease did not remove controls or panels');
}
function mount(el) {
    if(leases.has(el)) throw Error('duplicate host mount');
    const lease={controller:new AbortController(),cleanups:[]};
    for(const def of defs.values()) {
        const release=def.didMount(Object.freeze({element:el,mesid:Number(el.getAttribute('mesid')),
            content:el.querySelector('.mes_text'),signal:lease.controller.signal}));
        if (typeof release!=='function') throw Error('synchronous disposer missing');
        lease.cleanups.push(release);
    }
    leases.set(el,lease);stats.mounts++;
}
const container=document.getElementById('chat');
function row(index,owned=true) {
    const el=document.createElement('div');
    el.className='mes'; el.setAttribute('mesid',String(index));
    el.innerHTML='<div class="mes_block"><div class="mes_text"></div></div>';
    el.querySelector('.mes_text').textContent=chat[index].mes;
    el.id=owned?'row-'+index:'unmanaged';
    container.append(el);
    if(owned) mount(el);
}
function project() {
    for(const el of [...leases.keys()]) unmount(el);
    container.replaceChildren();
    chat.forEach((_,i)=>row(i));
    if (chat.length) row(chat.length-1,false);
}
function cold() {
    const last=chat.at(-1), selected=last.swipe_id;
    coldSource=structuredClone(last);
    last.tt_swipe_cold={sourceId:current,record:2};
    last.swipes=last.swipes.map((s,i)=>selected===i?s:null);
    last.swipe_info=last.swipe_info.map((s,i)=>selected===i?s:null);
}
async function hydrate(index) {
    stats.loads.push([current,index]);
    const target=chat[index], source=coldSource;
    if (hydrateMode==='wait') await new Promise(r=>{resume=r;});
    if (hydrateMode==='fail') return false;
    for (const k of ['swipes','swipe_info']) source[k].forEach((v,i)=>{target[k][i]??=v;});
    delete target.tt_swipe_cold;
    return target===chat[index];
}
function room(key,freeze=false) {
    current=key;
    chat=key?JSON.parse(sessionStorage.getItem('chat-'+key)||'null')??template(key):[];
    metadata=key?{integrity:key==='b'?'independent':'fixture'}:{};
    if(freeze)cold();
    bus.emit(types.CHAT_CHANGED,directory[key]);
    project();
}
function swipe(i,notify=true) {
    const msg=chat[2];
    if (msg.tt_swipe_cold || !msg.swipes[i]) throw Error('incomplete swipe');
    const old=msg.swipe_id;
    msg.swipe_info[old].extra=structuredClone(msg.extra);
    Object.assign(msg,{swipe_id:i,mes:msg.swipes[i],extra:structuredClone(msg.swipe_info[i].extra),
        send_date:msg.swipe_info[i].send_date});
    persist();
    if(notify) bus.emit(types.MESSAGE_SWIPED,2);
    project();
}
function dropFirst() {
    const msg=chat[2];
    if (msg.swipe_id!==1) throw Error('select second first');
    msg.swipes.shift();msg.swipe_info.shift();msg.swipe_id=0;
    bus.emit(types.MESSAGE_SWIPE_DELETED,{messageId:2,swipeId:0,newSwipeId:0});
    persist();project();
}
function edit(text) {
    const msg=chat[2];msg.mes=msg.swipes[msg.swipe_id]=text;
    bus.emit(types.MESSAGE_EDITED,2);bus.emit(types.MESSAGE_UPDATED,2);persist();project();
}
const nativeFetch=globalThis.fetch.bind(globalThis);
globalThis.fetch=async (url,init)=>{
    if (url!=='/api/chats/get') return nativeFetch(url,init);
    const payload=JSON.parse(init.body);
    if (!['twins','failed'].includes(current) || init.method!=='POST' || payload.file_name!==directory[current] ||
        payload.avatar_url!=='guide.png') throw Error('wrong chat readback');
    stats.readback=(stats.readback??0)+1;
    const copy=tt.stored();
    if(current==='failed') copy[0].chat_metadata.integrity='different-file';
    return Response.json(copy);
};
const manifest=MANIFEST_DATA;
const mod=await import('PACKAGE_BASE'+manifest.js);
const result=mod[manifest.hooks.chatSurface]();
if(result?.then || !defs.has('amin-platform/apps') || defs.size!==1) throw Error('missed registration');
frozen=true;
globalThis.tt={stats,room,swipe,project,unmount,mount,dropFirst,edit,hydrate,
    hold:mode=>{hydrateMode=mode;},waiting:()=>!!resume,release:()=>{resume();resume=undefined;},
    refreshMetadata:()=>{metadata={...metadata,decorative:'updated'};},
    snapshot:()=>structuredClone(chat),
    stored:()=>[{chat_metadata:{...metadata}},...JSON.parse(sessionStorage.getItem('chat-'+current)||'[]')],
};
bus.emit(types.APP_READY);
AminOSPlatform.open();
"""

def exercise(page):
    js, tid = page.evaluate, page.get_by_test_id

    def click(name):
        tid(name).click()

    def select(key, cold=False):
        js("([key,cold])=>{tt.room(key,cold);AminOSPlatform.open()}", [key, cold])
        expect(tid('chat-name')).to_contain_text(key if key in ('twins', 'failed') else 'same')

    def launch():
        js("AminOSPlatform.open()")
        click('nav-home')
        click('open-status')

    def amount(n, new=False):
        if new:
            click('status-add')
            tid('status-name-0-0').fill('Score')
            tid('status-type-0-0').select_option('number')
        tid('status-value-0-0').fill(str(n))
        click('progress-save')
        expect(tid('progress-state')).to_contain_text('已保存')

    def value(n):
        expect(tid('status-home')).to_be_visible()
        expect(tid('status-value-0-0')).to_have_text(str(n))

    def floor(index=2):
        return page.locator(f'#row-{index} [data-amin-app="amin.status"]')

    def ready():
        page.goto(ORIGIN + '/')
        page.wait_for_function('!!window.tt')
        expect(tid('launcher')).to_be_attached()

    ready()
    assert js('tt.stats.settings===0')
    expect(tid('install-status')).to_have_count(0)
    select('a', True)
    click('install-status')
    expect(tid('progress-remedy')).to_have_text('补齐候选')
    assert js('tt.stats.settings===1 && tt.stats.loads.length===0')
    expect(floor()).to_have_count(1)
    expect(floor(1)).to_have_count(1)
    expect(floor(0)).to_have_count(0)
    expect(page.locator('#unmanaged .amin-platform-actions')).to_have_count(0)
    js("tt.unmount(document.getElementById('row-2'))")
    expect(floor()).to_have_count(0)
    js("tt.mount(document.getElementById('row-2'))")
    expect(floor()).to_have_count(1)
    for _ in range(5):
        js('tt.project()')
        expect(floor()).to_have_count(1)
    assert js("tt.stats.mounts-tt.stats.unmounts===3")
    print('PASS TT01 manifest hook, managed ownership, system/unmanaged exclusion, synchronous teardown and re-projection')

    js("tt.hold('fail')")
    click('progress-remedy')
    expect(tid('progress-blocked')).to_contain_text('未能补齐')
    expect(tid('progress-save')).to_have_count(0)
    js("tt.hold('wait')")
    click('progress-remedy')
    page.wait_for_function('tt.waiting()')
    select('b')
    expect(tid('install-status')).to_be_visible()
    js('tt.release()')
    page.wait_for_function('!tt.waiting()')
    expect(tid('progress-source')).to_have_count(0)
    expect(floor()).to_have_count(0)
    assert js('tt.snapshot()[2].mes==="A" && !tt.snapshot()[2].tt_swipe_cold')
    js("tt.hold('ok')")
    select('a', True)
    launch()
    expect(tid('progress-remedy')).to_be_visible()
    click('progress-remedy')
    expect(tid('progress-source')).to_contain_text('候选 1/2')
    assert js('tt.stats.loads') == [['a', 2]] * 3
    assert js('tt.stats.saves===0')
    print('PASS TT02 cold candidate fail closed, obsolete hydration discarded, explicit retry and hydration')

    js('tt.refreshMetadata()')
    amount(70, True)
    js('tt.swipe(1)')
    expect(tid('progress-source')).to_contain_text('候选 2/2')
    expect(tid('progress-state')).to_have_text('尚无记录')
    amount(100, True)
    js('tt.swipe(0)')
    value(70)
    js('tt.swipe(1,false)')
    value(100)
    js('tt.swipe(0)')
    value(70)
    assert js('tt.stats.saves===0 && !tt.snapshot()[2].extra.aminCandidateV1')
    click('nav-home')
    click('minimize')
    floor(1).click()
    old = page.locator('#row-1 .amin-floor-stack > [data-floor-window="amin.status"]')
    expect(old.get_by_test_id('progress-state')).to_contain_text('只读')
    expect(old.get_by_test_id('progress-save')).to_be_hidden()
    expect(tid('launcher')).to_have_attribute('aria-expanded', 'false')
    floor(1).click()
    expect(old).to_be_hidden()
    expect(floor(1)).to_have_attribute('aria-expanded', 'false')
    floor(1).click()
    expect(old).to_be_visible()
    floor().click()
    latest = page.locator('#row-2 .amin-floor-stack > [data-floor-window="amin.status"]')
    expect(latest.get_by_test_id('status-value-0-0')).to_have_text('70')
    expect(tid('launcher')).to_have_attribute('aria-expanded', 'false')
    js("tt.unmount(document.getElementById('row-1'))")
    expect(old).to_have_count(0)
    expect(latest.get_by_test_id('status-value-0-0')).to_have_text('70')
    js("tt.mount(document.getElementById('row-1'))")
    expect(floor(1)).to_have_attribute('aria-expanded', 'false')
    print('PASS TT03 independent candidates 70/100, no-event switch, metadata replacement, prior floor read-only')

    for key in ['b','other','group']:
        select(key)
        expect(tid('install-status')).to_be_visible()
        expect(floor()).to_have_count(0)
    select('b')
    click('install-status')
    amount(33, True)
    select('a')
    launch()
    value(70)
    page.reload()
    page.wait_for_function('!!window.tt')
    select('b')
    launch()
    value(33)
    select('a', True)
    launch()
    click('progress-remedy')
    value(70)
    js('tt.swipe(1)')
    value(100)
    js('tt.dropFirst()')
    expect(tid('progress-source')).not_to_contain_text('候选 2/2')
    value(100)
    js("tt.edit('edited')")
    expect(tid('progress-state')).to_have_text('尚无记录')
    js("tt.edit('B')")
    value(100)
    print('PASS TT04 same-name integrity, owner, group isolation, reload, reindex and edit/revert')

    select('twins')
    click('install-status')
    expect(tid('progress-blocked')).to_contain_text('相同')
    original = js('tt.snapshot()')
    click('progress-remedy')
    click('consent-cancel')
    assert js('tt.snapshot()') == original and js('tt.stats.saves===0')
    click('progress-remedy')
    click('consent-yes')
    expect(tid('progress-source')).to_contain_text('候选 1/2')
    assert js('tt.stats.saves===1 && tt.stats.readback===1')
    got = js('tt.snapshot()')
    keys = [info['extra'].pop('aminCandidateV1') for info in got[2]['swipe_info']]
    assert keys[0] != keys[1] and got[2]['extra'].pop('aminCandidateV1') == keys[0]
    assert got == original
    amount(4, True)
    js('tt.swipe(1)')
    amount(8, True)
    page.reload()
    page.wait_for_function('!!window.tt')
    select('twins')
    launch()
    value(8)
    js('tt.swipe(0)')
    value(4)
    print('PASS TT05 identical twins, denied/approved markers, mock readback and post-reload branch separation')

    select('failed')
    click('install-status')
    expect(tid('progress-blocked')).to_contain_text('相同')
    before = js('tt.snapshot()')
    click('progress-remedy')
    click('consent-yes')
    expect(tid('progress-blocked')).to_contain_text('未能确认')
    expect(tid('progress-save')).to_have_count(0)
    assert js('tt.snapshot()') == before
    # Host persistence precedes verification. Only the live changes can be
    # rolled back here. A real disk write may already have succeeded.
    assert js('!!tt.stored()[3].extra.aminCandidateV1')
    assert js('tt.stats.saves===1 && tt.stats.readback===1')
    select('a')
    launch()
    value(100)
    print('PASS TT06 readback integrity mismatch prevents progress edits; live markers restored, mock saved copy retained')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--zip', type=Path)
    parser.add_argument('--channel', choices=['chrome', 'msedge', 'chromium'], default='chrome')
    args = parser.parse_args()
    archive = args.zip or ROOT / 'dist' / ('AminOS-platform-' +
        json.loads((ROOT / 'manifest.json').read_text(encoding='utf8'))['version'] + '.zip')
    data = archive.read_bytes()
    print(archive.name, hashlib.sha256(data).hexdigest())
    with ZipFile(io.BytesIO(data)) as bundle:
        files = {name: bundle.read(name) for name in bundle.namelist()}
    manifest = json.loads(files['manifest.json'])
    host = MOCK.replace('MANIFEST_DATA', json.dumps(manifest)).replace('PACKAGE_BASE', EXT)
    pages = {
        '/': ('text/html', HTML.format(css=EXT + manifest['css'])),
        '/mock.js': ('text/javascript', host),
        '/script.js': ('text/javascript', 'export const hydrateChatMessageSwipes=i=>tt.hydrate(i);'),
    }
    faults, touched = [], set()

    def route(request):
        url = request.request.url
        path = url.removeprefix(ORIGIN)
        if url.startswith(ORIGIN + '/') and path in pages:
            mime, body = pages[path]
        elif url.startswith(ORIGIN + EXT) and path[len(EXT):] in files:
            name = path[len(EXT):]
            mime = 'text/css' if name.endswith('.css') else 'text/javascript'
            body = files[name]
            touched.add(name)
        else:
            faults.append('Unexpected request: ' + url)
            return request.abort()
        return request.fulfill(content_type=mime + '; charset=utf-8', body=body)

    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=args.channel, headless=True, args=[
            '--disable-background-networking', '--disable-sync', '--disable-component-update',
            '--host-resolver-rules=MAP * ~NOTFOUND', '--no-first-run'])
        try:
            context = browser.new_context(offline=True, service_workers='block', viewport={'width':1100,'height':850})
            context.route('**/*', route)
            page = context.new_page()
            page.set_default_timeout(4500)
            page.on('pageerror', lambda error: faults.append(str(error)))
            try:
                exercise(page)
            except Exception:
                print('Diagnostics', faults, page.evaluate(
                    "document.querySelector('#amin-platform')?.shadowRoot?.textContent.trim().slice(-420)"))
                raise
            assert {'index.js','host/floors.js','host/selection.js','apps/status/index.js'} <= touched
            assert not faults, faults
            print('PASS loaded', len(touched), 'ZIP assets; no external requests or page errors')
        finally:
            browser.close()


if __name__ == '__main__':
    main()
