import test from 'node:test';
import assert from 'node:assert/strict';
import { createAI } from '../services/ai/index.js';
import { blank } from '../services/ai/config.js';

function fixture(fetchImpl = () => assert.fail('不应访问外部接口')) {
    const calls = [], confirmations = [], config = blank();
    const settings = { chat_completion_source: 'custom', custom_url: 'https://models.invalid/a', custom_model: 'same' };
    const ctx = { mainApi: 'openai', chatCompletionSettings: settings,
        async generateRaw(request) { calls.push(request); return '模拟结果'; } };
    const state = { ctx, settings, calls, confirmations, config };
    state.ai = createAI({
        scope: { key: 'synthetic', context: () => ctx }, signal: new AbortController().signal, assertActive() {},
        manifest: { id: 'amin.linkage', permissions: ['analysis', 'generate'] }, settings: () => config,
        confirm: async options => { confirmations.push(options); state.onConfirm?.(); return true; },
        fetchImpl,
    });
    state.route = () => state.ai.background.route();
    state.run = (stamp, options = {}) => state.ai.background.generate('仅包含合成资料', options, stamp);
    return state;
}

test('自动分析独立通道按消息正文合计，不按 JSON 转义长度拦截，预设改变须重新授权',async()=>{
    const posted=[];
    const f=fixture(async (_,init)=>{
        posted.push(JSON.parse(init.body));
        return Response.json({choices:[{message:{content:'完成'},finish_reason:'stop'}]});
    }), text='固定\n预设🚄';
    Object.assign(f.config.profiles[0],{mode:'direct',base:'https://mock.invalid/v1',model:'example'});
    f.config.presets[0].blocks.push({role:'system',type:'text',enabled:true,text});
    const {stamp}=f.route();
    assert.equal(f.ai.background.fixedChars(),text.length);
    assert.deepEqual(Object.keys(f.route()).sort(),['label','stamp']);
    const approval=f.ai.background.route(true);
    assert.equal(JSON.parse(approval.preset.preview)[1].content,text);
    assert.equal(approval.stamp,stamp);
    await assert.rejects(f.ai.background.generate('A'.repeat(1001-text.length),{},stamp,1000),{code:'BUDGET'});
    const escaped='"'.repeat(78000-text.length);
    await f.ai.background.generate(escaped,{},stamp,78000);
    assert.equal(posted[0].messages[0].content,escaped);
    assert.equal(posted[0].messages[1].content,text);
    const long='长'.repeat(100001);
    await assert.rejects(f.ai.background.generate(long,{},stamp),{code:'BUDGET'});
    await assert.rejects(f.ai.background.generate(long,{},stamp,100001),{code:'BUDGET'});
    await f.ai.background.generate(long,{},stamp,100001+text.length);
    await f.ai.background.generate(long,{},stamp,null);
    assert.equal(posted.length,3);
    assert.deepEqual(posted[1],posted[2]);
    assert.equal(posted[2].messages[0].content,long);
    assert.throws(()=>f.ai.background.generate(long,{},stamp,1000001),{code:'BUDGET'});
    f.config.presets[0].blocks[1].text='其他文字';
    assert.throws(()=>f.run(stamp),{code:'MODEL_CHANGED'});
    assert.equal(f.confirmations.length,0);
});

test('按连接上下文发送长文仍保留全部固定预设，旧授权未给上限时保留 24000',async()=>{
    const f=fixture(), text='参考🚄\n'+'标'.repeat(2000);
    f.config.presets[0].blocks.unshift({role:'system',type:'text',enabled:true,text});
    const bg=f.ai.background, {stamp}=bg.route(), fixed=bg.fixedChars();
    assert.equal(fixed,('[system]\n'+text+'\n\n[user]\n').length);
    await bg.generate('字'.repeat(24000-fixed),{},stamp);
    assert.equal(f.calls[0].prompt.length,24000);
    await assert.rejects(bg.generate('字'.repeat(24001-fixed),{},stamp),{code:'BUDGET'});
    const prompt='长'.repeat(101000)+'尾';
    await bg.generate(prompt,{},stamp,null);
    assert.equal(f.calls.length,2);
    assert.equal(f.calls[1].prompt.length,prompt.length+fixed);
    assert.ok(f.calls[1].prompt.endsWith(prompt));
});

test('相同模型改域名、同域换路径、代理或自定义提供方均撤销旧请求资格', async () => {
    for (const change of [
        f => { f.settings.custom_url = 'https://other.invalid/a'; },
        f => { f.settings.custom_url = 'https://models.invalid/b'; },
        f => { f.settings.reverse_proxy = 'https://proxy.invalid/v1'; },
        f => { f.ctx.customProviders = { active: () => 'another-provider' }; },
        f => { f.settings.custom_model = 'other'; },
    ]) {
        const f = fixture();
        const { stamp, label } = f.route();
        assert.match(label, /models\.invalid/);
        assert.ok(!label.includes('/a'));
        await assert.rejects(f.run(stamp, { verify: async () => change(f) }), { code: 'MODEL_CHANGED' });
        assert.equal(f.calls.length, 0);
        assert.notEqual(f.route().stamp, stamp);
    }
});

test('无法辨明路由或自定义覆盖时拒绝自动发送，保留每次确认，确认时换地址仍拦截', async () => {
    for (const change of [
        f => { f.ctx.mainApi = 'unknown'; },
        f => { delete f.settings.custom_model; },
        f => { delete f.settings.custom_url; },
        f => { f.settings.custom_url = 'https://models.invalid/a?key=private'; },
        f => { f.settings.custom_include_headers = 'A: test\nB: private'; },
        f => { f.settings.custom_include_body = 'model: {{variable}}'; },
        f => { f.settings.additional_parameters = { custom: { model: 'private' } }; },
    ]) {
        const f = fixture();
        change(f);
        assert.throws(f.route, { code: 'UNAVAILABLE' });
        assert.equal(await f.ai.generate('手动测试'), '模拟结果');
        assert.equal(f.confirmations.length, 1);
        assert.doesNotMatch(JSON.stringify(f.confirmations), /private/);
    }
    const f = fixture();
    f.onConfirm = () => { f.settings.custom_url = 'https://another.invalid/a'; };
    await assert.rejects(f.ai.generate('手动测试'), { code: 'MODEL_CHANGED' });
    assert.equal(f.calls.length, 0);
});

test('原版 1.20.2 文本补全的回环接口、在线模型和明确模型分别核对', async () => {
    const f = fixture();
    const text = { type: 'ooba', server_urls: { ooba: 'http://127.0.0.1:1' }, custom_model: '' };
    Object.assign(f.ctx, { mainApi: 'textgenerationwebui', textCompletionSettings: text,
        getTextGenServer: type => text.server_urls[type], onlineStatus: 'Local QA' });
    const initial = f.route();
    assert.match(initial.label, /127\.0\.0\.1:1.*Local QA/);
    assert.equal(await f.run(initial.stamp), '模拟结果');
    f.ctx.onlineStatus = 'Other QA';
    assert.throws(() => f.run(initial.stamp), { code: 'MODEL_CHANGED' });
    f.ctx.onlineStatus = 'no_connection';
    assert.throws(f.route, { code: 'UNAVAILABLE' });
    text.custom_model = 'Local QA';
    const explicit = f.route();
    text.server_urls.ooba = 'http://127.0.0.1:2';
    assert.throws(() => f.run(explicit.stamp), { code: 'MODEL_CHANGED' });
    assert.equal(f.calls.length, 1);
    assert.equal(f.confirmations.length, 0);
});

test('同名连接更改底层配置被拦截，隐藏代理和自定义快照只允许手动确认', async () => {
    const f = fixture();
    Object.assign(f.config.profiles[0], { mode: 'profile', connection: 'selected' });
    const raw = { id: 'selected', api: 'text', name: '同名', model: 'QA', 'api-url': 'https://server.invalid/a' };
    f.ctx.CONNECT_API_MAP = { text: { selected: 'textgenerationwebui', type: 'ooba' } };
    f.ctx.ConnectionManagerRequestService = {
        getSupportedProfiles: () => [raw],
        async sendRequest(id) { f.calls.push(id); return { content: '模拟结果' }; },
    };
    const { stamp } = f.route();
    raw['api-url'] = 'https://server.invalid/b';
    assert.throws(() => f.run(stamp), { code: 'MODEL_CHANGED' });
    raw.proxy = 'proxy';
    assert.throws(f.route, { code: 'UNAVAILABLE' });
    delete raw.proxy;
    raw['custom-connection'] = { name: 'private' };
    assert.throws(f.route, { code: 'UNAVAILABLE' });
    await f.ai.generate('手动确认');
    assert.deepEqual(f.calls, ['selected']);
    assert.doesNotMatch(JSON.stringify(f.confirmations), /private/);
});

test('离线预览和明确的原生模型可用，预览身份不可沿用至真实连接', async () => {
    const f = fixture();
    f.ctx.aminPreview = true;
    f.ctx.chatCompletionSettings = {};
    const mock = f.route();
    await f.run(mock.stamp);
    delete f.ctx.aminPreview;
    f.ctx.chatCompletionSettings = { chat_completion_source: 'openai', openai_model: 'fixture' };
    assert.throws(() => f.run(mock.stamp), { code: 'MODEL_CHANGED' });
    await f.run(f.route().stamp);
    assert.equal(f.calls.length, 2);
});
