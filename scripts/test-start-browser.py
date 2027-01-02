"""Exercise Start, app presets, importing abilities and reviewing prompt grants offline."""
import argparse
from pathlib import Path
import runpy
from playwright.sync_api import sync_playwright, expect

base = runpy.run_path(str(Path(__file__).with_name('test-linkage-browser.py')))


def settle(page):
    page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")


def verify_grid(page):
    settle(page)
    result = page.locator('#amin-platform .start-grid').evaluate("""grid=>{
        const styles = getComputedStyle(grid);
        const unit = parseFloat(styles.getPropertyValue('--unit'));
        const cells = [...grid.querySelectorAll('.start-tile')];
        const box=grid.getBoundingClientRect();
        const errors=[];
        for (const [i, t] of cells.entries()) {
            const r=t.getBoundingClientRect(), style=getComputedStyle(t);
            const width=Number(t.style.gridColumnEnd.split(' ')[1]);
            const height=Number(t.style.gridRowEnd.split(' ')[1]);
            if(Math.abs(r.width-(unit+6)*width+6)>1 || Math.abs(r.height-(unit+6)*height+6)>1 ||
                r.left<box.left-.5 || r.right>box.right+.5 || r.width<=0 || r.height<=0 ||
                style.borderTopLeftRadius!=='0px' || style.backgroundImage!=='none') errors.push(t.dataset.startId);
            for(const item of cells.slice(i+1)){
                const b=item.getBoundingClientRect();
                if(r.bottom>b.top && r.top<b.bottom && r.left<b.right && r.right>b.left) errors.push('overlap');
            }
        }
        const main=grid.closest('.content');
        if (main.scrollWidth>main.clientWidth+1) errors.push('content overflow');
        return {count: cells.length,errors};
    }""")
    assert result['count'] and not result['errors'], result


def grid_case(page):
    tid = page.locator('#amin-platform').get_by_test_id
    click = lambda key: tid(key).click()
    click('app-presets')
    click('preset-all')
    tid('preset-name').fill('全部工具')
    click('preset-save')
    click('preset-use-0')
    expect(tid('open-characters')).to_be_visible()
    verify_grid(page)
    person, bag = tid('open-characters'),tid('open-inventory')
    for _ in range(3):
        tid('desktop-search').fill('人物')
        click('clear-search')
    for system in ('desktop-edit','desktop-history','add-app'):
        expect(tid(system).locator('.app-icon svg')).to_have_count(1)
        expect(tid(system).locator('.desk-tile-copy')).to_have_count(1)
    p,b = person.bounding_box(),bag.bounding_box()
    assert abs(p['width']-2*b['width']-6)<1 and abs(p['height']-b['height'])<1 and abs(p['y']-b['y'])<1
    assert person.evaluate("n=>getComputedStyle(n.querySelector('.app-icon')).color") == 'rgb(255, 255, 255)'
    print('PASS W01 new preset installed the full Start grid in the current chat')
    person.hover()
    page.mouse.down()
    expect(tid('start-save')).to_be_visible()
    page.mouse.up()
    expect(tid('start-size')).to_have_value('wide')
    expect(tid('progress-state')).to_have_count(0)
    tid('start-size').select_option('medium')
    tid('start-label').fill('来往的人')
    click('open-inventory')
    expect(person.locator('.desk-tile-copy')).to_have_text('来往的人')
    click('start-cancel')
    expect(person.locator('.desk-tile-copy')).to_have_text('人物卡')
    expect(person).to_have_attribute('data-size','wide')
    verify_grid(page)
    print('PASS W02 real long press enters edit mode without opening an app, cancel rolls back size and label')
    click('start-edit')
    tid('start-size').select_option('medium')
    settle(page)
    person.hover()
    rect = person.bounding_box()
    x, y = rect['x'] + rect['width']/2, rect['y'] + rect['height']/2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + rect['width'] + 6, y,steps=10)
    expect(page.locator('#amin-platform .start-ghost')).to_be_visible()
    page.mouse.up()
    assert person.evaluate('n=>n.style.gridColumnStart') == '3'
    person.press('ArrowLeft')
    assert person.evaluate('n=>n.style.gridColumnStart') == '2'
    click('start-undo')
    assert person.evaluate('n=>n.style.gridColumnStart') == '3'
    click('start-save')
    verify_grid(page)
    click('nav-market')
    click('nav-home')
    assert person.evaluate('n=>n.style.gridColumnStart') == '3'
    expect(person).to_have_attribute('data-size','medium')
    print('PASS W03 pointer drag, arrow keys, undo and saved layout survive reopening Start')
    page.set_viewport_size({'width':320,'height':640})
    click('start-edit')
    tid('start-columns').select_option('4')
    tid('start-scale').select_option('70')
    for size in ('small','slimWide','slimTall','medium','wide','tall','compactWide','compactTall'):
        tid('start-size').select_option(size)
        verify_grid(page)
    click('nav-market')
    click('consent-cancel')
    expect(tid('start-size')).to_have_value('compactTall')
    click('start-cancel')
    page.set_viewport_size({'width':1160,'height':900})
    base['open_room'](page,'b')
    expect(tid('open-characters')).to_have_attribute('data-size','wide')
    verify_grid(page)
    base['open_room'](page,'a')
    expect(tid('open-characters')).to_have_attribute('data-size','medium')
    print('PASS W04 320px, four columns, 70%, eight sizes and independent layout in the next chat')
    click('open-writing')
    expect(tid('writing-draft')).to_be_visible()
    click('park-app')
    click('nav-market')
    click('app-presets')
    click('preset-edit-0')
    tid('preset-name').fill('先不要放弃')
    click('switch-app')
    click('consent-cancel')
    expect(tid('preset-name')).to_have_value('先不要放弃')
    click('switch-app')
    click('consent-yes')
    expect(tid('writing-draft')).to_be_visible()
    print('PASS W05 returning to a parked editor asks before discarding unsaved preset changes')


def source_case(page):
    tid = page.locator('#amin-platform').get_by_test_id
    click = lambda key: tid(key).click()
    page.evaluate("""()=>{
        const ctx=SillyTavern.getContext(), read=ctx.readPreviewWorld;
        const testBook={entries:{0:{uid:0,comment:'划船',content:'原文甲'},
            1:{uid:1,comment:'修船',content:'原文乙',disable:true}}};
        window.logs=[]; window.book=testBook;
        ctx.worldNames=['另一册','航行',...Array.from({length:10},(_,i)=>'手册 '+i)];
        ctx.readPreviewWorld=async name=>{
            logs.push(name);
            if(name==='另一册')throw Error('不应读取');
            return name==='航行'?structuredClone(testBook):read(name);
        };
    }""")
    click('install-effects')
    click('effects-library')
    click('effects-books')
    expect(tid('effects-book')).to_be_visible()
    assert page.evaluate('logs')==[]
    search=tid('effects-book-search')
    search.fill('航行')
    expect(tid('effects-book').locator('option:not([hidden])')).to_have_count(2)
    expect(tid('effects-book')).to_have_value('')
    assert page.evaluate('logs')==[]
    tid('effects-book').select_option(value='["file","航行"]')
    click('effects-select-book-0')
    search.fill('手册')
    expect(tid('effects-book')).to_have_value('["file","航行"]')
    expect(tid('effects-select-book-0')).to_be_checked()
    assert page.evaluate('logs')==['航行']
    tid('effects-filter').fill('修船')
    click('effects-select-book-1')
    expect(tid('effects-book-save')).to_contain_text('2 项')
    page.evaluate("book.entries[1].content='此条刚刚变化'")
    click('effects-book-save')
    expect(tid('effects-select-book-1')).to_be_checked()
    expect(tid('effects-book-save')).to_be_enabled()
    assert page.evaluate('logs') == ['航行','航行']
    page.evaluate("book.entries[1].content='原文乙'")
    click('effects-book-save')
    expect(tid('effects-edit-1')).to_be_visible()
    assert page.evaluate('logs') == ['航行']*3
    assert page.evaluate('book.entries[1].disable') is True
    print('PASS W06 only the selected unbound book was read, conflict retained selections and retry saved both rows')


def prompt_case(page):
    tid=page.locator('#amin-platform').get_by_test_id
    click=lambda key: tid(key).click()
    base['open_room'](page,'j')
    click('nav-link')
    tid('prompt-apps').locator('summary').click()
    click('allow-prompt-scene')
    expect(tid('consent-preview')).to_contain_text('钟楼')
    click('consent-cancel')
    expect(tid('review-prompts')).to_have_count(0)
    click('allow-prompt-scene')
    click('consent-yes')
    click('review-prompts')
    expect(tid('consent-preview')).to_contain_text('钟楼')
    click('consent-yes')
    click('revoke-prompt-scene')
    expect(tid('review-prompts')).to_have_count(0)
    print('PASS W07 prompt review only includes allowed apps and revocation applies immediately')


def quick_save_case(page):
    tid = page.locator('#amin-platform').get_by_test_id
    base['open_room'](page,'t')
    tid('minimize').click()
    page.get_by_test_id('floor-history').click()
    pane = page.locator('#chat [data-floor-window="history"]')
    inline = pane.get_by_test_id
    expect(inline('progress-pin')).to_have_text('快速存档')
    expect(inline('progress-pin')).to_be_enabled()
    label = inline('progress-source').inner_text()
    inline('progress-pin').click()
    expect(inline('progress-title-0')).to_contain_text(label)
    title = inline('progress-title-0').inner_text()
    inline('progress-name').fill('出发')
    expect(inline('progress-pin')).to_have_text('新建存档')
    inline('progress-pin').click()
    expect(inline('progress-title-1')).to_have_text(title)
    expect(inline('progress-title-0')).to_have_text('出发')
    page.reload()
    base['open_room'](page,'t')
    tid('desktop-history').click()
    expect(tid('progress-title-1')).to_have_text(title)
    expect(tid('progress-title-0')).to_have_text('出发')
    print('PASS W08 inline quick save and explicit name survived reload in the same history')


def shelf_case(page):
    tid = page.locator('#amin-platform').get_by_test_id
    page.set_viewport_size({'width':338,'height':672})
    page.evaluate("""()=>{
        const ctx=SillyTavern.getContext();
        ctx.worldNames=['航行指南',...Array.from({length:80},(_,i)=>'参考手册'+i)];
        ctx.readPreviewWorld=async name=>{
            if(name!=='航行指南')throw Error('不应读其他书');
            return {entries:Array.from({length:55},(_,i)=>({uid:i,comment:'行船记录 '+i,
                key:['海上','航行'],content:'甲板 '+i}))};
        }
    }""")
    tid('install-effects').click()
    tid('effects-library').click()
    tid('effects-books').click()
    tid('effects-book-search').fill('航行')
    tid('effects-book').select_option(value='["file","航行指南"]')
    items = tid('effects-book-list')
    expect(items).to_be_visible()

    def usable(key):
        # Visible rectangles alone don't catch a sticky header covering a control.
        assert tid(key).evaluate("""el=>{
            const r=el.getBoundingClientRect();
            const hit=el.getRootNode().elementFromPoint(r.x+r.width/2,r.y+r.height/2);
            return el===hit||el.contains(hit);
        }"""),key

    for w,h in [(338,672),(1120,910),(670,360)]:
        page.set_viewport_size({'width':w,'height':h})
        settle(page)
        if w != 338:
            tid('effects-book').select_option(value='["file","航行指南"]')
            expect(tid('effects-book-save')).to_be_disabled()
            settle(page)
        usable('effects-select-book-0')
        usable('effects-book-next')
        usable('effects-book-save')
        assert tid('content').evaluate('e=>e.clientWidth===e.scrollWidth')
    tid('effects-select-book-0').check()
    tid('effects-book-next').click()
    expect(tid('effects-select-book-20')).to_be_visible()
    tid('effects-select-book-20').check()
    tid('effects-book-next').click()
    tid('effects-select-book-40').check()
    expect(tid('effects-book-save')).to_contain_text('3 项')
    tid('effects-book-prev').click()
    expect(tid('effects-select-book-20')).to_be_checked()
    usable('effects-book-save')
    tid('effects-book-save').click()
    expect(tid('effects-edit-2')).to_be_visible()
    print('PASS W09 long shelf, narrow, landscape, and three pages of checked abilities in one action')


def source_scope_case(page):
    shell = page.locator('#amin-platform')
    tid = shell.get_by_test_id
    page.evaluate("""()=>{
        const c=SillyTavern.getContext(),books=Array.from({length:16},(_,n)=>'世界读本'+n);
        c.worldInfoSettings={selected_world_info:books,world_info:{charLore:[{name:'example',extraBooks:books}]}};
        c.worldNames=[...books,'未绑定'];
        window.retrieved=[];
        c.readPreviewWorld=async name=>{
            window.retrieved.push(name);
            if(name!=='世界读本12')throw Error('不应打开其他书');
            return {entries:{0:{uid:0,comment:'长歌',key:['长歌'],content:'长歌始于南岸。'}}}
        };
    }""")
    for key in ['app-presets','preset-all','preset-save','preset-use-0']:
        tid(key).click()
    expect(tid('open-writing')).to_be_visible()

    def expand_and_click(key):
        control = tid(key)
        control.evaluate("""el=>{
            for(let n=el.parentElement;n;n=n.parentElement)if(n.tagName==='DETAILS')n.open=true
        }""")
        control.click()

    routes = {
        'writing': ['writing-tab-material','writing-load-world'],
        'status': ['status-tab-generate'],
        'copies': ['copies-tab-import','copies-import-world'],
        'linkage': ['linkage-tab-initial','init-open','consent-yes','init-load-world'],
        'information': ['information-new','information-tab-source','information-load-world'],
        'organizations': ['organizations-new-organization','organizations-tab-advice','organizations-load-world'],
    }
    for app, controls in routes.items():
        tid('nav-home').click()
        tid('open-'+app).click()
        for key in controls:
            expand_and_click(key)
        prefix = 'init' if app == 'linkage' else app
        tid(prefix+'-book-search').fill('读本12')
        assert page.evaluate('retrieved') == [], app
        if app in ['writing','copies','linkage']:
            select = tid(prefix+'-book-select')
            expect(select.locator('option:not([hidden])')).to_have_count(2)
            select.select_option(label='世界读本12')
        else:
            shell.get_by_role('button',name='世界读本12',exact=True).click()
        expect(shell.locator('.content')).to_contain_text('长歌')
        assert page.evaluate('retrieved.splice(0)') == ['世界读本12'], app
    print('PASS W10 writing, status, copies, initialization, information and organizations read only the chosen book')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', default='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    args = parser.parse_args()
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.browser,headless=True,
                                    args=['--mute-audio','--disable-background-networking','--disable-sync'])
        try:
            for case in [grid_case, source_case, prompt_case, quick_save_case, shelf_case, source_scope_case]:
                ctx = browser.new_context(offline=True, viewport={'width':1160,'height':900})
                ctx.set_default_timeout(5500)
                errors = []
                ctx.route('http**://**/*', lambda route:(errors.append(route.request.url),route.abort()))
                page=ctx.new_page()
                page.on('pageerror',lambda exc:errors.append(str(exc)))
                try:
                    page.goto(base['SOURCE'].as_uri())
                    expect(page.get_by_test_id('install-writing')).to_be_visible()
                    case(page)
                    assert not errors, errors
                except Exception:
                    print(case.__name__,errors,page.locator('#amin-platform .window').inner_text(timeout=1000)[:640])
                    raise
                finally:
                    ctx.close()
        finally:
            browser.close()


if __name__ == '__main__':
    main()
