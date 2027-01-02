import test from 'node:test';
import assert from 'node:assert/strict';
import { activate } from '../apps/writing/index.js';
import { pages } from '../ui/pages.js';

const dom = await import('jsdom').catch(error => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
});
const ui = dom ? test : test.skip;

function fixture(t) {
    const {window} = new dom.JSDOM('<body></body>');
    window.confirm = () => true;
    const controller = new AbortController(), prompts = [], spoken = [];
    function store() {
        let version = 0, value = null;
        return {
            read: () => structuredClone({ version, value }),
            async write(next, expected) {
                if (expected !== version) throw Error('版本冲突');
                value = structuredClone(next);
                return { version: ++version };
            },
        };
    }
    const input = { value:'原文字句', token:1 };
    const ctx = {
        signal:controller.signal, assertActive:()=>controller.signal.throwIfAborted(),
        scratch:{}, store:store(), preferences:store(),
        capabilities:{ subscribe:()=>()=>{}, list:()=>['reader'], linked:()=>true,
            request(_, data) { spoken.push(data.text); } },
        host:{
            input:()=>({...input}),
            setInput(value, token) {
                assert.equal(token, input.token);
                input.value = value;
                input.token++;
                return {...input};
            },
            recent:()=>[], canGenerate:()=>true,
            listSources:async()=>[{id:'p', source:'人物卡', title:'原卡', text:'陆地'}],
            async generate(prompt, options) {
                await options.verify?.();
                options.assertActive();
                prompts.push(prompt);
                return '["甲","乙","丙"]';
            },
        },
    };
    const app = activate(ctx);
    t.after(()=>{controller.abort();window.close();});
    async function open(floor, inline = false) {
        const root = window.document.createElement('section');
        window.document.body.append(root);
        const close = await app.mount(root, {floor, inline});
        const by = id => root.querySelector('[data-testid="writing-' + id + '"]');
        return { close, by,
            click(id) { assert.ok(by(id) && !by(id).disabled, id); return by(id).onclick(); },
            edit(id, value) {
                const el = by(id);
                el.value = value;
                el.dispatchEvent(new window.Event(el.tagName === 'SELECT' ? 'change' : 'input'));
            },
        };
    }
    function floor(key) {
        return {index:3, text:'同一楼', assertActive(){}, draftIdentity:async()=>({key,assertActive(){}})};
    }
    return {open,floor,app,ctx,prompts,spoken,input};
}

ui('写作与楼层窗口独立分页，首屏可编辑、生成和填回，切换不读原件或丢失表单', async t => {
    const {ctx, open, floor, prompts} = fixture(t);
    ctx.pages = pages;
    let reads = 0;
    const sources = ctx.host.listSources;
    ctx.host.listSources = (...args) => {reads++;return sources(...args);};
    const main = await open(), other = await open(floor('独立'), true);
    const {by, click, edit} = main;
    const visible = id => !by(id).closest('[hidden],[data-amin-offpage],details:not([open])');
    assert.deepEqual([...by('tabs').children].map(el => el.textContent), ['写作','取材','文风','设置','存稿']);
    for (const id of ['draft','generate','fill','expand-input','save','speak']) assert.ok(visible(id),id);
    for (const id of ['load-world','mode','writing-preset','check-saved','undo']) assert.ok(!visible(id),id);
    edit('draft','主稿');
    await click('tab-material');
    assert.ok(visible('load-world'));
    assert.equal(reads,0);
    assert.equal(other.by('tab-compose').getAttribute('aria-selected'),'true');
    await click('tab-style');
    edit('style','利落');
    edit('writing-name','未保存文风');
    await click('tab-settings');
    edit('request','留有余地');
    await click('tab-drafts');
    assert.ok(visible('check-saved'));
    await click('tab-style');
    assert.equal(by('writing-name').value,'未保存文风');
    assert.equal(by('style').value,'利落');
    await click('tab-settings');
    assert.equal(by('request').value,'留有余地');
    await click('back');
    assert.ok(visible('draft'));
    assert.equal(by('draft').value,'主稿');
    assert.deepEqual(prompts,[]);
    assert.equal(reads,0);
    assert.equal(ctx.store.read().version,0);
    assert.equal(ctx.preferences.read().version,0);
});

ui('取材页可直接勾选和生成，普通翻页保留候选与撤销，重选后自动进入资料清单', async t => {
    const {ctx, open, input, prompts} = fixture(t);
    ctx.pages = pages;
    const {by, click} = await open();
    const current = key => assert.equal(by('tab-' + key).getAttribute('aria-selected'),'true');
    await click('tab-material');
    await click('load-character');
    by('original-character-0').click();
    await click('material-back');
    current('compose');
    await click('reference-note');
    current('material');
    assert.ok(by('reference-preview').open);
    await click('material-generate');
    current('compose');
    assert.match(prompts[0],/陆地/);
    await click('fill-0');
    assert.equal(input.value,'甲');
    await click('tab-style');
    await click('tab-compose');
    await click('undo');
    assert.equal(input.value,'原文字句');
    await click('retry-reference');
    current('material');
    assert.match(by('material-note').textContent,/已选 1 项/);
    assert.equal(prompts.length,1);
    await click('clear-reference');
    await click('tab-compose');
    assert.equal(by('reference-note').hidden,true);
    assert.equal(by('undo').hidden,true);
});

ui('翻页不打断生成，任何页都可以停止等待；记住文风后回到写作，窗口接续后仍有草稿保护', async t => {
    const {ctx, open, floor, spoken} = fixture(t);
    ctx.pages = pages;
    const main = await open(), branch = await open(floor('甲'),true);
    main.edit('draft','跨窗口');
    await main.click('tab-style');
    main.edit('style','多用对白');
    await main.click('style-remember');
    assert.equal(main.by('tab-compose').getAttribute('aria-selected'),'true');
    assert.equal(ctx.store.read().version,0);
    assert.deepEqual(spoken,[]);
    await branch.click('tab-drafts');
    await branch.click('recover-refresh');
    await branch.click('recover-load-1');
    assert.equal(branch.by('tab-compose').getAttribute('aria-selected'),'true');
    assert.equal(branch.by('draft').value,'跨窗口');
    await branch.click('revert');
    assert.equal(branch.by('draft').value,'');
    const gate = Promise.withResolvers();
    ctx.host.generate = async () => gate.promise;
    const running = main.click('generate');
    await main.click('tab-settings');
    assert.equal(main.by('stop').closest('[hidden],[data-amin-offpage]'),null);
    await main.click('stop');
    gate.resolve('["迟到甲","迟到乙"]');
    await running;
    assert.equal(main.by('fill-0'),null);
});

ui('最新楼桌面入口与楼内按同一候选接续，拒绝重复窗口，主草稿及另一候选独立', async t => {
    const { open, floor } = fixture(t);
    const main = await open();
    main.edit('draft','主窗口草稿');
    const a = await open(floor('甲'));
    assert.equal(a.by('draft').value,'');
    a.edit('draft','甲的暂存');
    await assert.rejects(open(floor('甲'),true),/已有打开/);
    a.close();
    const inline = await open(floor('甲'),true);
    assert.equal(inline.by('draft').value,'甲的暂存');
    const other = await open(floor('乙'));
    assert.equal(other.by('draft').value,'');
    assert.equal(main.by('draft').value,'主窗口草稿');
    await other.click('recover-refresh');
    assert.equal(other.by('recover-discard-2'),null);
    assert.doesNotMatch(other.by('floor-recovery').textContent,/甲的暂存|主窗口草稿/);
    inline.edit('draft','甲刚修改');
    await other.click('recover-load-2');
    assert.equal(other.by('draft').value,'');
    assert.match(other.by('notice').textContent,/变化/);
    await other.click('recover-refresh');
    await other.click('recover-load-2');
    assert.equal(other.by('draft').value,'甲刚修改');
    await other.click('recover-load-1');
    assert.equal(other.by('draft').value,'主窗口草稿');
    await other.click('revert');
    assert.equal(other.by('draft').value,'甲刚修改');
    assert.equal(inline.by('draft').value,'甲刚修改');
});

ui('桌面最新楼失去最新身份时，仍有效的旧候选也不能操作输入框', async t => {
    const {open, floor, input} = fixture(t);
    const latest = floor('甲');
    const view = await open(latest);
    await view.click('generate');
    latest.assertActive = () => { throw Error('最新楼已改变'); };
    await view.click('fill-0');
    assert.equal(input.value, '原文字句');
    assert.match(view.by('notice').textContent,/最新楼已改变/);
});

ui('分开取用其他窗口已保存的设置和正文，保留本地编辑并拒绝载入过期预览', async t => {
    const { open, floor, ctx, spoken } = fixture(t);
    const main = await open(), a = await open(floor('甲'));
    main.edit('draft','手头草稿');
    a.edit('content-preset','absurd');
    await a.click('remember');
    await main.click('load-settings');
    assert.equal(main.by('content-preset').value,'absurd');
    assert.equal(main.by('draft').value,'手头草稿');
    assert.equal(ctx.store.read().version,0);
    a.edit('draft','楼层稿');
    await a.click('save');
    await main.click('check-saved');
    assert.match(main.by('saved-preview').textContent,/楼层稿/);
    a.edit('draft','新版');
    await a.click('save');
    await main.click('load-saved-text');
    assert.equal(main.by('draft').value,'手头草稿');
    await main.click('check-saved');
    await main.click('load-saved-text');
    assert.equal(main.by('draft').value,'新版');
    await main.click('revert');
    assert.equal(main.by('draft').value,'手头草稿');
    assert.deepEqual(spoken,[]);
});

ui('转文风可对照原文、微调后朗读或填回，另存草稿时仍能比较同批候选', async t => {
    const { open, input, spoken } = fixture(t);
    const a = await open();
    await a.click('restyle');
    assert.match(a.by('restyle-original').textContent,/原文字句/);
    await a.click('edit-0');
    a.edit('edit-result-0','调整后');
    await a.click('speak-0');
    assert.deepEqual(spoken,['调整后']);
    await a.click('choose-0');
    assert.equal(a.by('draft').value,'调整后');
    await a.click('fill-0');
    assert.equal(input.value,'调整后');
    await a.click('fill-1');
    assert.equal(input.value,'乙');
    await a.click('undo');
    assert.equal(input.value,'原文字句');
    await a.click('reset-result-0');
    assert.equal(a.by('edit-result-0').value,'甲');
    assert.equal(a.by('draft').value,'调整后');
});

ui('其他窗口更新保存稿时，先对照再覆盖，过期或取消都保留两边文字', async t => {
    const { open, floor, ctx } = fixture(t);
    const main = await open(), a = await open(floor('甲'));
    main.edit('draft','主稿');
    a.edit('draft','楼层原稿');
    await a.click('save');
    await main.click('save');
    assert.equal(ctx.store.read().value.text,'楼层原稿');
    assert.match(main.by('saved-preview').textContent,/楼层原稿/);
    a.edit('draft','楼层新稿');
    await a.click('save');
    await main.click('overwrite-saved');
    assert.equal(ctx.store.read().value.text,'楼层新稿');
    assert.match(main.by('notice').textContent,/重新核对/);
    await main.click('check-saved');
    const browser = main.by('draft').ownerDocument.defaultView;
    browser.confirm = () => false;
    await main.click('overwrite-saved');
    assert.equal(main.by('draft').value,'主稿');
    assert.equal(ctx.store.read().value.text,'楼层新稿');
    browser.confirm = () => true;
    await main.click('overwrite-saved');
    assert.equal(ctx.store.read().value.text,'主稿');
    assert.equal(main.by('state').textContent,'已保存');
});

ui('其他窗口更新预设库后，重载设置不会吞掉正在编辑的预设或正文', async t => {
    const {open, floor} = fixture(t);
    const main = await open(), a = await open(floor('甲'));
    main.edit('draft','主稿');
    main.edit('writing-name','还在编辑');
    main.edit('writing-prompt','临时文风');
    a.edit('writing-name','同聊新风格');
    a.edit('writing-prompt','新要求');
    await a.click('writing-save');
    await a.click('remember');
    await main.click('load-settings');
    assert.match(main.by('notice').textContent,/预设编辑/);
    assert.equal(main.by('writing-prompt').value,'临时文风');
    await main.click('writing-discard');
    await main.click('load-settings');
    assert.equal(main.by('writing-prompt').value,'新要求');
    assert.equal(main.by('draft').value,'主稿');
});

for (const reverse of [false, true]) {
    const direction = reverse ? '主窗记设置、楼层存正文' : '楼层记设置、主窗存正文';
    for (const order of ['先记设置', '先存正文', '并发先记设置', '并发先存正文']) {
        ui(direction + ' · ' + order + '，重开同时保留两项', async t => {
            const { open, floor, ctx } = fixture(t);
            const main = await open(), a = await open(floor('甲'));
            const [body, prefs] = reverse ? [a, main] : [main, a];
            body.edit('draft','手稿');
            prefs.edit('count','6');
            prefs.edit('style','简练');
            const jobs = [() => prefs.click('remember'), () => body.click('save')];
            if (order.endsWith('先存正文')) jobs.reverse();
            if (order.startsWith('并发')) await Promise.all(jobs.map(job => job()));
            else for (const job of jobs) await job();
            assert.equal(ctx.store.read().version,1);
            assert.equal(ctx.preferences.read().version,1);
            if (order.endsWith('先记设置')) assert.equal(body.by('count').value,'6');
            main.close();
            a.close();
            const fresh = await open();
            assert.equal(fresh.by('count').value,'6');
            assert.equal(fresh.by('style').value,'简练');
            assert.equal(fresh.by('draft').value,'手稿');
            assert.equal(fresh.by('state').textContent,'已保存');
        });
    }
}

ui('两个窗口都改设置时不写入，在关闭重开后仍能核对并选择本地版本', async t => {
    const {open, floor, ctx} = fixture(t);
    const main = await open(), a = await open(floor('甲'));
    main.edit('draft','本地正文');
    main.edit('count','4');
    a.edit('count','6');
    await a.click('remember');
    main.close();
    const reopened = await open();
    await reopened.click('save');
    assert.equal(reopened.by('settings-conflict').hidden,false);
    assert.match(reopened.by('settings-conflict').textContent,/候选数量.*4.*6/);
    assert.equal(ctx.store.read().version,0);
    assert.equal(ctx.preferences.read().value.creative.settings.count,6);
    assert.equal(reopened.by('draft').value,'本地正文');
    assert.equal(reopened.by('count').value,'4');
    await reopened.click('keep-local-settings');
    assert.equal(ctx.store.read().version,0);
    await reopened.click('save');
    assert.equal(ctx.store.read().value.settings.count,4);
    const fresh = await open(floor('乙'));
    assert.equal(fresh.by('count').value,'4');
    assert.equal(fresh.by('draft').value,'本地正文');
});

ui('保存正文先提交了新设置时，另一窗口不能把旧选项记到新版本；过期核对不确认', async t => {
    const {open, floor, ctx} = fixture(t);
    const main = await open(), a = await open(floor('甲'));
    main.edit('draft','桌面正文');
    main.edit('count','5');
    a.edit('draft','楼内未保存');
    a.edit('count','2');
    await Promise.all([main.click('save'),a.click('remember')]);
    assert.equal(ctx.preferences.read().version,0);
    assert.equal(a.by('settings-conflict').hidden,false);
    assert.equal(a.by('count').value,'2');
    main.edit('count','6');
    await main.click('remember');
    await a.click('keep-local-settings');
    assert.match(a.by('notice').textContent,/再次变化/);
    await a.click('remember');
    await a.click('use-saved-settings');
    assert.equal(a.by('count').value,'6');
    assert.equal(a.by('draft').value,'楼内未保存');
    assert.equal(ctx.store.read().value.text,'桌面正文');
    assert.equal(ctx.preferences.read().version,1);
});

ui('只有正文的暂存重开时沿用后来记住的设置', async t => {
    const {open, floor} = fixture(t);
    const main = await open(), a = await open(floor('甲'));
    main.edit('draft','正文暂存');
    main.close();
    a.edit('count','6');
    await a.click('remember');
    const reopened = await open();
    assert.equal(reopened.by('draft').value,'正文暂存');
    assert.equal(reopened.by('count').value,'6');
    await reopened.click('save');
    assert.equal(reopened.by('state').textContent,'已保存');
});

ui('写入正文期间编辑尚未同步的设置，仍需核对两边的版本', async t => {
    const {open, floor, ctx} = fixture(t);
    const main = await open(), a = await open(floor('甲'));
    main.edit('draft','正文');
    a.edit('count','6');
    await a.click('remember');
    const write = ctx.store.write;
    ctx.store.write = async (...args) => {
        main.edit('count','4');
        return write(...args);
    };
    await main.click('save');
    assert.equal(main.by('count').value,'4');
    assert.equal(ctx.store.read().value.settings.count,6);
    assert.equal(ctx.store.read().value.text,'正文');
    await main.click('save');
    assert.equal(main.by('settings-conflict').hidden,false);
    assert.equal(ctx.store.read().version,1);
});

ui('输入框和草稿各自转文风，取消或完成都不消耗已选应用、世界书及上批复核入口', async t => {
    const {open, ctx, input, prompts} = fixture(t);
    let checks = 0;
    ctx.references = {available:()=>true, pick:async()=>({
        items:[{title:'应用',text:'港口'}], assertActive(){}, async verify(){checks++;},
    })};
    ctx.host.listSources = async () => {checks++;return [{id:'w', source:'绑定书', title:'城镇', text:'灯塔'}];};
    const a = await open();
    a.edit('draft','独立稿件');
    await a.click('reference');
    await a.click('load-world');
    a.by('original-world-0').click();
    const generate = ctx.host.generate;
    checks = 0;
    ctx.host.generate = async () => { throw Error('已取消'); };
    await a.click('restyle');
    assert.match(a.by('reference-note').textContent,/2 项/);
    ctx.host.generate = generate;
    await a.click('restyle-draft');
    assert.deepEqual(JSON.parse(prompts[0].split('\n').at(-1)),{原文:'独立稿件'});
    assert.match(a.by('restyle-original').textContent,/独立稿件/);
    assert.equal(input.value,'原文字句');
    assert.equal(a.by('draft').value,'独立稿件');
    assert.equal(checks,0);
    assert.match(a.by('reference-preview').textContent,/港口.*灯塔/);
    await a.click('generate');
    assert.match(prompts[1],/港口.*灯塔/);
    assert.ok(checks > 0);
    checks = 0;
    await a.click('restyle');
    assert.deepEqual(JSON.parse(prompts[2].split('\n').at(-1)),{原文:'原文字句'});
    assert.equal(a.by('repeat-reference').hidden,false);
    assert.equal(checks,0);
    ctx.host.generate = async () => { throw Error('已取消'); };
    await a.click('restyle-draft');
    assert.equal(a.by('repeat-reference').hidden,false);
    ctx.host.generate = generate;
    await a.click('repeat-reference');
    assert.match(prompts[3],/港口.*灯塔/);
    assert.ok(checks > 0);
});

ui('转文风不使用内容风格，不受其未存编辑影响，仍核对实际使用的文风预设', async t => {
    const {open, prompts} = fixture(t);
    const a = await open();
    a.edit('writing-name','短句');
    a.edit('writing-prompt','每句简明');
    await a.click('writing-save');
    a.edit('content-preset','absurd');
    a.edit('content-prompt','未保存的情节要求');
    await a.click('generate');
    assert.match(a.by('notice').textContent,/保存或放弃/);
    assert.equal(prompts.length,0);
    await a.click('restyle');
    assert.deepEqual(JSON.parse(prompts[0].split('\n').at(-1)),{原文:'原文字句',文风预设:'每句简明'});
    assert.doesNotMatch(prompts[0],/未保存的情节要求|荒诞幽默/);
    a.edit('writing-prompt','尚未确认的新文风');
    await a.click('restyle');
    assert.match(a.by('notice').textContent,/保存或放弃/);
    assert.equal(prompts.length,1);
});

ui('草稿转文风不借用聊天输入，空草稿不调用模型，修改原稿后的迟到结果失效', async t => {
    const {open, ctx, input, prompts} = fixture(t);
    const a = await open();
    await a.click('restyle-draft');
    assert.match(a.by('notice').textContent,/写作草稿/);
    assert.deepEqual(prompts,[]);
    a.edit('draft','只读这一段');
    ctx.host.generate = async () => {
        a.edit('draft','更新后的正文');
        return '["迟到甲","迟到乙","迟到丙"]';
    };
    await a.click('restyle-draft');
    assert.equal(a.by('fill-0'),null);
    assert.equal(a.by('draft').value,'更新后的正文');
    assert.equal(input.value,'原文字句');
});

ui('去掉单条引用后，只有复核通过才可沿用其余内容，普通换批不夹带任何来源', async t => {
    const {open,ctx,prompts} = fixture(t);
    const previews = [];
    let ok = false;
    ctx.confirm = async ({preview}) => {previews.push(preview);return ok;};
    ctx.references = { available:()=>true, pick:async()=>({
        items:[{title:'应用一',text:'湖泊'},{title:'应用二',text:'山脉'}],
        assertActive(){}, verify:async()=>{},
    })};
    const a = await open();
    await a.click('reference');
    await a.click('load-character');
    a.by('original-character-0').click();
    await a.click('reference-remove-0');
    assert.match(a.by('reference-note').textContent,/2 项/);
    await a.click('generate');
    assert.equal(a.by('repeat-reference').hidden,false);
    await a.click('repeat-reference');
    assert.equal(prompts.length,1);
    ok = true;
    await a.click('repeat-reference');
    assert.equal(prompts.length,2);
    for (const text of [...previews, ...prompts]) {
        assert.match(text,/山脉/);
        assert.match(text,/陆地/);
        assert.doesNotMatch(text,/湖泊/);
    }
    await a.click('generate');
    assert.doesNotMatch(prompts[2], /湖泊|山脉|陆地/);
    assert.equal(a.by('repeat-reference').hidden,true);
    assert.doesNotMatch(JSON.stringify([ctx.scratch,ctx.preferences.read(),ctx.store.read()]),/湖泊|山脉|陆地/);
});

ui('换批时来源删除、确认期间授权变化、切候选或迟到的确认都不能发出请求', async t => {
    const {open,ctx,app,prompts} = fixture(t);
    let valid = true;
    ctx.references = { available:()=>true, pick:async()=>({
        items:[{title:'应用',text:'参考'}], assertActive(){},
        async verify(){if (!valid) throw Error('授权撤回');},
    })};
    const a = await open();
    await a.click('reference');
    await a.click('load-character');
    a.by('original-character-0').click();
    await a.click('generate');
    const list = ctx.host.listSources;
    ctx.host.listSources = async()=>[];
    await a.click('repeat-reference');
    assert.match(a.by('notice').textContent,/变化或移除/);
    ctx.host.listSources = list;
    ctx.confirm = async()=>{app.clearCandidates();return true;};
    await a.click('repeat-reference');
    assert.equal(a.by('fill-0'),null);
    assert.equal(a.by('repeat-reference').hidden,true);
    await a.click('reference');
    await a.click('generate');
    ctx.confirm = async()=>{valid=false;return true;};
    await a.click('repeat-reference');
    assert.match(a.by('notice').textContent,/授权撤回/);
    assert.equal(prompts.length,2);
});
