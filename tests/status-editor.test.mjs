import test from 'node:test';
import assert from 'node:assert/strict';
import { empty, validate, describe, summary } from '../apps/status/model.js';
import { mountEditor } from '../apps/status/index.js';
import { mountWorkspace } from '../ui/progress.js';

function sample(type = 'number', value = '100') {
    return { groups: [{ id: 'group-id', title: '日常', fields: [{ id: 'field-id', name: '余额', type, value }] }] };
}

const dom = await import('jsdom').catch(error => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
});

test('真实进度栏挂载只读楼层，沿用折叠和布局，临时调整不写入，刷新重读候选差值', { skip: !dom }, async t => {
    const { window } = new dom.JSDOM('<main></main>');
    const root = window.document.querySelector('main');
    const by = key => root.querySelector('[data-testid="status-' + key + '"]');
    const preferences = preferenceStore();
    await preferences.write({ layout:'compact', folded:['group-id'] }, 0);
    const stored = preferences.read();
    let reloads = 0;
    const view = {
        read: () => ({ readOnly:true, head:1, own:true, saved:sample('number', reloads ? '80' : '70'),
            previousSaved:sample(), label:'本楼' }),
        check() {}, keep() { assert.fail('不允许创建草稿'); }, async reload() { reloads++; },
    };
    const dispose = mountWorkspace(root, { view, name:'状态面板', mountEditor, signal:new AbortController().signal,
        preferences, floor:{index:1} });
    t.after(() => { dispose(); window.close(); });
    assert.equal(by('layout').value, 'compact');
    assert.equal(by('group-0').open, false);
    const expanded = new Promise(resolve => by('group-0').addEventListener('toggle', resolve, { once:true }));
    by('fold-0').click();
    await expanded;
    assert.equal(by('group-0').open, true);
    assert.match(by('delta-0-0').textContent, /−30/u);
    assert.equal(by('value-0-0').textContent, '70');
    by('layout').value = 'profile';
    by('layout').dispatchEvent(new window.Event('change'));
    assert.ok(by('group-0').classList.contains('status-profile'));
    assert.equal(by('group-0').open, true);
    assert.equal(by('editor').querySelector('input, textarea'), null);
    assert.equal(by('overview'),null);
    assert.deepEqual(preferences.read(),stored);
    const old = by('refresh');
    old.click();
    await settled();
    assert.equal(reloads,1);
    assert.equal(by('group-0').open, false);
    assert.equal(by('layout').value, 'compact');
    assert.match(by('delta-0-0').textContent, /−20/u);
    assert.equal(by('value-0-0').textContent, '80');
    old.click();
    assert.equal(reloads,1);
    assert.deepEqual(preferences.read(),stored);
});

test('已存变化按稳定标识比较，编辑优先显示相对已存值的差异，缺少前一版本时不猜测', () => {
    const previousSaved = sample('number', '100');
    previousSaved.groups[0].id = 'prior-group';
    const v = view(sample('number', '70'), { previousSaved });
    assert.match(v.el('delta-0-0').textContent, /上次保存.*−30/u);
    v.fill('value-0-0','72');
    assert.equal(v.el('delta-0-0').textContent,'+2');
    v.click('overview');
    assert.equal(v.el('delta-0-0').textContent,'+2');
    v.dispose();
    const read = view(sample('number','70'), { readOnly:true, previousSaved:null });
    assert.equal(read.el('delta-0-0'), undefined);
    read.dispose();
});

test('状态面板允许从空白开始，分组和字段以各自标识区分', () => {
    const first = empty();
    first.groups.push(...sample().groups);
    assert.deepEqual(empty(), { groups: [] });
    assert.equal(validate(empty()), true);
    assert.equal(validate(first), true);
    const group = first.groups[0];
    group.fields.push({ ...group.fields[0], id: 'another-field' });
    assert.equal(validate(first), true);
    group.fields[1].id = 'group-id';
    assert.throws(() => validate(first), /重复/u);
    group.fields[1].id = 'field-id';
    assert.throws(() => validate(first), /重复/u);
    group.fields[1].id = '';
    assert.throws(() => validate(first), /标识/u);
    group.fields[1].id = 'field\n2';
    assert.throws(() => validate(first), /标识/u);
});

test('无效数据拒绝保存或恢复，不会抹掉未知字段', () => {
    for (const value of [null, [], { groups: {} }, { groups: [null] }, { groups: [], unknown: [] },
        sample('other', '值'), sample('text', false), sample('boolean', 1), sample('list', ['a\nb']),
        sample('list', ['一', 2]), sample('progress', null), sample('progress', { current: 0, max: '1' })]) {
        assert.throws(() => validate(value));
    }
    const v = sample();
    v.groups[0].title = ' ';
    assert.throws(() => validate(v), /组的名称/u);
    v.groups[0].title = '改名';
    v.groups[0].fields[0].name = '空\n行';
    assert.throws(() => validate(v), /项的名称/u);
    assert.equal(v.groups[0].fields[0].value, '100');
});

test('数字保留原精度，进度拒绝越界，数字过长和单独负号均不可提交', () => {
    for (const text of ['+2.5', '001.20', '-.2', '0', '1'.repeat(80)]) {
        const state = sample('number', text);
        assert.equal(validate(state), true);
        assert.equal(state.groups[0].fields[0].value, text);
    }
    for (const text of [null, 2, '-', '.', '', '1.', 'e1', '2e3', 'NaN', 'Infinity', '1'.repeat(81)]) {
        assert.throws(() => validate(sample('number', text)), /整数或小数/u);
    }
    for (const [current, max] of [['0', '1'], ['01.00', '1.0'], ['9007199254740992.9', '9007199254740993']]) {
        assert.equal(validate(sample('progress', { current, max })), true);
    }
    for (const [current, max] of [['0', '0'], ['-1', '1'], ['0.999999999999999999', '.999999999999999998'],
        ['9007199254740993', '9007199254740992']]) {
        assert.throws(() => validate(sample('progress', { current, max })), /上限/u);
    }
});

test('存档预览展示分组和值，勾选、列表、进度和空值都能读懂', () => {
    const v = sample();
    v.groups[0].fields.push(
        { id: 'b', name: '入场', type: 'boolean', value: false },
        { id: 'l', name: '行李', type: 'list', value: ['相机', '票'] },
        { id: 'p', name: '行程', type: 'progress', value: { current: '2', max: '5' } },
        { id: 't', name: '备注', type: 'text', value: '' },
    );
    const saved = JSON.parse(JSON.stringify(v));
    assert.equal(validate(saved), true);
    assert.match(summary(saved), /1 组 5 项.*余额 100.*未勾选/u);
    assert.match(describe(saved), /日常.*余额.*100.*未勾选.*相机.*票.*2 \/ 5.*空白/su);
    assert.doesNotMatch(describe(saved), /field-id|group-id/u);
    assert.equal(describe(empty()), '暂无状态');
    assert.equal(summary(empty()), '暂无状态');
});

// Minimal DOM for exercising the actual editor without a browser dependency.
function view(value = empty(), options = {}) {
    const changes = [], prompts = [], notices = [];
    const controller = new AbortController();
    function* elements(node) {
        yield node;
        for (const child of node.children) yield* elements(child);
    }
    const doc = {
        createElement(tag) {
            return {
                tag, ownerDocument: doc, children: [], dataset: {}, style: {}, attributes: {},
                setAttribute(name, v) { this.attributes[name] = v; },
                append(el) { el.parent = this; this.children.push(el); },
                replaceChildren() { this.children = []; this.textContent = ''; },
                remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
                contains(el) { return [...elements(this)].includes(el); },
                querySelector(selector) {
                    return [...elements(this)].find(el => '[data-testid="' + el.dataset.testid + '"]' === selector);
                },
                focus() { doc.focused = this; }, select() {},
            };
        },
    };
    const root = doc.createElement('root');
    let next = 0;
    const dispose = mountEditor(root, {
        value, readOnly: false, change: data => changes.push(structuredClone(data)),
        signal: controller.signal, newId: () => String(++next),
        notice: message => notices.push(message),
        confirm: question => {
            const wait = Promise.withResolvers();
            prompts.push({ question, ...wait });
            return wait.promise;
        },
        ...options,
    });
    const el = key => root.querySelector('[data-testid="status-' + key + '"]');
    return {
        root, value, changes, prompts, notices, el, dispose, doc,
        leave: () => controller.abort(),
        click(key) { el(key).onclick(); },
        fill(key, text) {
            const node = el(key);
            if (node.type === 'checkbox') node.checked = text;
            else node.value = text;
            (node.oninput ?? node.onchange)();
        },
        async answer(allowed) { prompts.at(-1).resolve(allowed); await Promise.resolve(); },
        tags() { return [...elements(root)].map(el => el.tag); },
    };
}

test('空面板一键创建首项，输入立即形成草稿，修正后可存，改名和改类型不换标识', () => {
    const v = view();
    assert.equal(v.changes.length, 0);
    v.click('add');
    assert.equal(v.doc.focused, v.el('name-0-0'));
    v.fill('name-0-0', '余额');
    v.fill('value-0-0', '100');
    v.fill('type-0-0', 'number');
    assert.equal(v.changes.length, 4);
    assert.equal(v.el('value-0-0').value, '100');
    assert.equal(v.prompts.length, 0);
    const field = v.value.groups[0].fields[0];
    v.fill('title-0', '出行');
    v.fill('name-0-0', '交通费');
    v.fill('value-0-0', '-');
    assert.equal(v.changes.at(-1).groups[0].fields[0].value, '-');
    assert.throws(() => validate(v.value), /交通费/u);
    v.fill('value-0-0', '-12.50');
    assert.equal(v.el('value-0-0').attributes['aria-invalid'], 'false');
    assert.equal(validate(v.value), true);
    assert.equal(field.id, v.changes[0].groups[0].fields[0].id);
    assert.equal(v.value.groups[0].id, v.changes[0].groups[0].id);
    v.dispose();
});

test('进度输入可以临时越界，转成数字前要求确认，取消不改原值', async () => {
    const v = view(sample('text', '2 / 5'));
    v.fill('type-0-0', 'progress');
    const field = v.value.groups[0].fields[0];
    assert.deepEqual(field.value, { current: '2', max: '5' });
    v.fill('value-0-0', '8');
    assert.match(v.el('feedback-0-0').textContent, /上限/u);
    assert.equal(v.el('max-0-0').attributes['aria-invalid'], 'true');
    assert.throws(() => validate(v.value));
    v.fill('max-0-0', '10');
    assert.equal(validate(v.value), true);
    assert.ok(v.tags().includes('progress'));
    v.fill('type-0-0', 'number');
    assert.equal(v.prompts[0].question.preview, '8 / 10');
    await v.answer(false);
    assert.equal(v.el('type-0-0').value, 'progress');
    assert.deepEqual(field.value, { current: '8', max: '10' });
    v.fill('type-0-0', 'number');
    await v.answer(true);
    assert.equal(field.value, '8');
    assert.equal(v.el('max-0-0'), undefined);
    v.dispose();
});

test('高精度数值转进度时按原文本设置足够的上限，简短预览不切断表情', () => {
    const amount = '100.00000000000000000001';
    const v = view(sample('number', amount));
    v.fill('type-0-0', 'progress');
    v.fill('name-0-0', '🌷'.repeat(50));
    assert.equal(v.el('max-0-0').value, amount);
    assert.equal(validate(v.value), true);
    assert.ok(summary(v.value).includes('🌷'.repeat(10) + '…'));
    assert.ok(!summary(v.value).includes('🌷'.repeat(11)));
    v.dispose();
});

test('列表逐行往返，破坏性转换先确认。正在确认时修改数据会使旧确认无效', async () => {
    const v = view(sample('text', '车票\n行李'));
    v.fill('type-0-0', 'list');
    const field = v.value.groups[0].fields[0];
    assert.deepEqual(field.value, ['车票', '行李']);
    v.fill('value-0-0', '车票\n行李\n');
    v.fill('type-0-0', 'text');
    assert.equal(field.value, '车票\n行李\n');
    v.fill('type-0-0', 'boolean');
    v.fill('value-0-0', '已更新');
    await v.answer(true);
    assert.equal(field.value, '已更新');
    assert.equal(field.type, 'text');
    v.fill('type-0-0', 'boolean');
    await v.answer(true);
    assert.equal(field.value, false);
    v.fill('value-0-0', true);
    assert.equal(field.value, true);
    assert.equal(validate(v.value), true);
    v.dispose();
});

test('删除前显示这次分组或字段，位置前移后仍保留标识，已移除节点的回调不能动新记录', async () => {
    const v = view(sample());
    v.click('add-0');
    v.fill('name-0-1', '地点');
    v.fill('value-0-1', '车站');
    const id = v.value.groups[0].fields[1].id;
    const old = v.el('value-0-0');
    v.click('remove-0-0');
    assert.equal(v.prompts[0].question.preview, '100');
    await v.answer(true);
    assert.equal(v.value.groups[0].fields[0].id, id);
    const count = v.changes.length;
    old.value = '错写';
    old.oninput();
    assert.equal(v.changes.length, count);
    assert.equal(v.el('value-0-0').value, '车站');
    v.click('add-group');
    v.fill('title-1', '独立分组');
    v.click('add-1');
    v.fill('name-1-0', '去向');
    v.click('fold-1');
    assert.equal(v.el('fold-1').attributes['aria-expanded'], 'false');
    v.click('remove-group-0');
    assert.match(v.prompts.at(-1).question.preview, /日常.*地点.*车站/su);
    await v.answer(false);
    assert.equal(v.value.groups.length, 2);
    v.click('remove-group-0');
    await v.answer(true);
    assert.equal(v.value.groups.length, 1);
    assert.equal(v.el('title-0').value, '独立分组');
    assert.equal(v.el('fold-0').attributes['aria-expanded'], 'false');
    v.dispose();
});

test('历史快照和简览只显示值，特殊字符原样显示，不创建可执行节点', () => {
    const content = '<img src="x" onerror="fail()">\n第二行';
    const data = sample('text', content);
    const read = view(structuredClone(data), { readOnly: true });
    assert.equal(read.el('value-0-0').textContent, content);
    assert.ok(!read.tags().some(tag => ['input', 'button', 'textarea', 'select', 'img'].includes(tag)));
    read.dispose();
    assert.equal(read.changes.length, 0);
    const v = view(structuredClone(data));
    v.click('overview');
    assert.equal(v.el('value-0-0').textContent, content);
    v.click('overview');
    assert.equal(v.el('value-0-0').value, content);
    assert.deepEqual(v.value, data);
    assert.equal(v.changes.length, 0);
    v.dispose();
});

for (const close of ['leave', 'dispose']) {
    test('旧删除确认和输入事件在视图结束后无效 · ' + close, async () => {
        const v = view(sample());
        const old = v.el('value-0-0');
        v.click('remove-group-0');
        v[close]();
        await v.answer(true);
        old.value = '1';
        old.oninput();
        assert.deepEqual(v.value, sample());
        assert.deepEqual(v.changes, []);
        assert.deepEqual(v.notices, []);
        assert.deepEqual(v.root.children, []);
        v.dispose();
    });
}

test('视图节点已被替换时，过期的确认不再修改原草稿', async () => {
    const v = view(sample());
    v.click('remove-0-0');
    v.root.replaceChildren();
    await v.answer(true);
    assert.deepEqual(v.value, sample());
    assert.deepEqual(v.changes, []);
    v.dispose();
});

const settled = () => new Promise(resolve => setImmediate(resolve));

test('正文只给已存版本，操作不脏写剧情，两处写锁同步且与正文选项独立', async () => {
    const preferences = preferenceStore();
    const v = view(sample('number', '888'), { preferences, saved: sample() });
    assert.equal(v.el('share-0-0').checked, false);
    v.click('organize');
    v.fill('policy-lock-0-0', true);
    assert.equal(v.el('lock-0-0').checked, true);
    assert.equal(v.el('source-0').disabled, true);
    v.click('share-all');
    assert.match(v.prompts[0].question.preview, /余额.*100/u);
    assert.doesNotMatch(v.prompts[0].question.preview, /888/u);
    await v.answer(true);
    await settled();
    assert.equal(v.el('share-0-0').checked, true);
    v.fill('lock-0-0', false);
    assert.equal(v.el('policy-lock-0-0').checked, false);
    await settled();
    assert.deepEqual(preferences.read().value.remind, ['field-id']);
    assert.deepEqual(preferences.read().value.locked, []);
    assert.deepEqual(v.changes, []);
    v.dispose();

    const other = view(sample(), { preferences: preferenceStore() });
    assert.equal(other.el('share-0-0').checked, false);
    other.dispose();
    const older = view(empty(), { preferences });
    assert.match(older.el('permission-state').textContent, /另有 1 项/u);
    older.click('share-none');
    await settled();
    older.dispose();
    const restored = view(sample(), { preferences });
    assert.equal(restored.el('share-0-0').checked, false);
    restored.dispose();
    const read = view(sample(), { preferences, readOnly: true });
    assert.equal(read.el('permissions'), undefined);
    read.dispose();
});

test('正文全选确认期间改变范围或关页，旧确认不扩权，新增字段不会跟着全选', async () => {
    const preferences = preferenceStore();
    const v = view(sample(), { preferences });
    v.click('share-all');
    v.fill('share-0-0', true);
    v.fill('share-0-0', false);
    await v.answer(true);
    await settled();
    assert.deepEqual(preferences.read().value.remind, []);
    v.click('share-all');
    await v.answer(true);
    await settled();
    v.dispose();
    const expanded = sample();
    expanded.groups[0].fields.push({ ...expanded.groups[0].fields[0], id: 'another' });
    const next = view(expanded, { preferences });
    assert.equal(next.el('share-0-0').checked, true);
    assert.equal(next.el('share-0-1').checked, false);
    next.click('share-all');
    next.leave();
    await next.answer(true);
    await settled();
    assert.deepEqual(preferences.read().value.remind, ['field-id']);
});

test('状态正文分享和独立请求分开，10 万字符以上仍按选材原样交给各自连接', async () => {
    const calls = [];
    const preferences = preferenceStore();
    const v = view(sample('text', '文'.repeat(100001)), { preferences, host: {
        generate(text) { calls.push(text); return '{"edits":[]}'; },
    } });
    assert.equal(v.el('share-0-0').checked, false);
    v.fill('share-0-0', true);
    await settled();
    assert.equal(v.el('share-0-0').checked, true);
    assert.deepEqual(preferences.read().value.remind, ['field-id']);
    v.fill('instructions', '核对状态');
    v.click('all');
    v.click('prompt');
    await settled();
    assert.match(v.el('budget').textContent, /单独计算上下文/u);
    const approved = v.el('prompt-text').value;
    assert.ok(approved.length > 100000);
    v.click('generate');
    await settled();
    assert.deepEqual(calls, [approved]);
    assert.deepEqual(preferences.read().value.remind, ['field-id']);
    v.dispose();
});

test('场景摘要只读，点击来源重新核验且清除后不再授权', async () => {
    const calls = [], wait = Promise.withResolvers();
    const references = { pick: async () => ({
        items: [{ owner: 'amin.map', title: '位置', text: '城南' }, { owner: 'amin.scene', title: '天气', text: '雨' }],
        assertActive() {}, verify: () => wait.promise, open: id => calls.push(id),
    }) };
    const v = view(sample(), { references });
    v.click('pick');
    await settled();
    v.click('open-0');
    v.click('clear');
    wait.resolve();
    await settled();
    assert.deepEqual(calls, []);
    v.click('pick');
    await settled();
    v.click('open-1');
    await settled();
    assert.deepEqual(calls, ['amin.scene']);
    assert.equal(v.changes.length, 0);
    v.dispose();
});

test('已取消的偏好写入不再访问存储，写入冲突还原锁定并提示重开', async () => {
    const store = preferenceStore();
    const a = view(sample(), { preferences: store });
    a.click('fold-0');
    a.dispose();
    await settled();
    assert.equal(store.read().version, 0);
    const b = view(sample(), { preferences: { ...store, async write() { throw Error('偏好版本冲突'); } } });
    b.click('organize');
    b.fill('lock-0-0', true);
    await settled();
    assert.equal(b.el('lock-0-0').checked, false);
    assert.equal(b.el('source-0').disabled, false);
    assert.match(b.notices.at(-1), /版本冲突/u);
    b.dispose();
});
function preferenceStore() {
    let state = { value: null, version: 0 };
    return {
        read: () => structuredClone(state),
        async write(value, version) {
            assert.equal(version, state.version);
            state = { value: structuredClone(value), version: version + 1 };
            return { version: state.version };
        },
    };
}

test('状态刷新可在当前和只读楼层使用，拦截未保存、迟到表单与重复请求', async () => {
    const task = Promise.withResolvers();
    let calls = 0;
    const v = view(sample(), { refreshSaved: () => { calls++; return task.promise; } });
    v.fill('value-0-0', '80');
    v.click('refresh');
    assert.equal(calls, 0);
    assert.match(v.notices.at(-1), /保存或放弃/u);
    v.fill('value-0-0', '100');
    const old = v.el('value-0-0');
    v.click('refresh');
    v.click('refresh');
    v.fill('value-0-0', '50');
    assert.equal(v.changes.length, 2);
    assert.equal(calls, 1);
    v.dispose();
    task.resolve(true);
    await settled();
    old.oninput();
    assert.equal(v.changes.length, 2);
    const read = view(sample(), { readOnly: true, refreshSaved: async () => { calls++; } });
    read.click('refresh');
    await settled();
    assert.equal(calls, 2);
    assert.equal(read.changes.length, 0);
    const changed = view(sample(), { assertActive() { throw Error('已换候选'); }, refreshSaved: () => calls++ });
    changed.click('refresh');
    assert.equal(calls, 2);
    assert.equal(changed.el('refresh').disabled, false);
    assert.match(changed.notices.at(-1), /已换候选/u);
});

test('酒馆人设按次发送，选取角色名称不附带原文，变化后阻止请求', async () => {
    const prompts = [];
    let contents = '本次游客';
    const host = {
        listSources: async kind => kind === 'persona'
            ? [{ source: '当前用户人设', title: '客人', text: contents }]
            : [{ source: '角色卡', title: '甲', text: '不分享的原卡' }],
        generate: async prompt => { prompts.push(prompt); return '{"edits":[]}'; },
    };
    const v = view(sample(), { host });
    v.fill('source-0', true);
    v.fill('instructions', '核对');
    v.click('character-load');
    await settled();
    v.click('character-name-0');
    assert.equal(v.el('role').value, '甲');
    v.click('identity-load');
    await settled();
    v.click('prompt');
    await settled();
    assert.doesNotMatch(v.el('prompt-text').value, /本次游客|不分享的原卡/u);
    v.fill('identity-0', true);
    v.click('prompt');
    await settled();
    assert.match(v.el('prompt-text').value, /本次游客/u);
    v.click('generate');
    await settled();
    assert.match(prompts[0], /本次游客/u);
    assert.equal(v.el('identity-0').checked, false);
    v.click('generate');
    await settled();
    assert.doesNotMatch(prompts[1], /本次游客|不分享的原卡/u);
    v.fill('identity-0', true);
    contents = '已换人设';
    v.click('generate');
    await settled();
    assert.equal(prompts.length, 2);
    assert.match(v.notices.at(-1), /人设.*变更/u);
});

test('按角色与阶段共享一条规则，跨聊导入先预览，默认停用且不改状态', async () => {
    const a = view(sample(), { preferences: preferenceStore() });
    a.el('rule-title').value = '车票';
    a.fill('rule-role', '甲');
    assert.match(a.el('rule-scope').textContent, /仅角色.*甲/u);
    a.el('rule-mode').value = 'create';
    a.el('rule-body').value = '为 {{char}} 建立车票';
    a.click('rule-save');
    await settled();
    a.click('rule-export-0');
    const json = a.el('rule-json').value;
    assert.doesNotMatch(json, /余额|100|enabled/u);
    const preferences = preferenceStore();
    const b = view(sample(), { preferences });
    b.el('rule-json').value = json;
    b.click('rule-import');
    assert.match(b.prompts[0].question.preview, /甲.*初建.*车票/su);
    await b.answer(false);
    assert.equal(preferences.read().value, null);
    b.click('rule-import');
    await b.answer(true);
    await settled();
    assert.equal(preferences.read().value.rules[0].enabled, false);
    b.click('rule-edit-0');
    b.el('rule-enabled').checked = true;
    b.click('rule-save');
    await settled();
    b.fill('instructions', '出行');
    b.fill('source-0', true);
    for (const [role, mode, matched] of [['甲', 'update', false], ['乙', 'fill', false], ['甲', 'replace', true]]) {
        b.fill('role', role);
        b.fill('mode', mode);
        b.click('prompt');
        await settled();
        assert.equal(b.el('prompt-text').value.includes('为 甲 建立车票'), matched);
    }
    b.click('rule-import');
    await settled();
    assert.match(b.notices.at(-1), /同名规则/u);
    b.el('rule-json').value = JSON.stringify({ ...JSON.parse(json), enabled: true });
    b.click('rule-import');
    await settled();
    assert.match(b.notices.at(-1), /格式/u);
    assert.equal(preferences.read().value.rules.length, 1);
    assert.equal(b.changes.length, 0);
});

test('整理保留身份，重名移动须核对，折叠、视图与锁定按聊天记住', async () => {
    const preferences = preferenceStore(), data = sample();
    data.groups.push({ id: 'other', title: '行程', fields: [{ ...data.groups[0].fields[0], id: 'alt', value: '0' }] });
    const v = view(data, { preferences });
    v.click('organize');
    v.fill('lock-0-0', true);
    assert.equal(v.el('source-0').disabled, true);
    v.click('down-group-0');
    v.fill('move-1-0', '0');
    await v.answer(false);
    assert.equal(data.groups[1].fields.length, 1);
    v.fill('move-1-0', '0');
    await v.answer(true);
    v.click('up-field-0-1');
    assert.deepEqual(data.groups[0].fields[0], sample().groups[0].fields[0]);
    assert.equal(data.groups[0].fields[1].value, '0');
    v.click('fold-0');
    v.click('overview');
    v.fill('layout', 'profile');
    await settled();
    v.dispose();
    const reopened = view(data, { preferences });
    assert.equal(reopened.el('fold-0').attributes['aria-expanded'], 'false');
    reopened.click('organize');
    assert.equal(reopened.el('lock-0-0').checked, true);
    reopened.click('overview');
    assert.equal(reopened.el('layout').value, 'profile');
    const other = view(data, { preferences: preferenceStore() });
    assert.equal(other.el('fold-0').attributes['aria-expanded'], 'true');
    other.dispose();
    reopened.dispose();
});

test('保存模板只读取已确认值，JSON 导入另一聊天仅应用至草稿，删除不反向清除', async () => {
    const a = view(sample('number', '777'), { preferences: preferenceStore(), saved: sample() });
    a.el('template-name').value = '旅程';
    a.click('template-save');
    await settled();
    a.click('template-export');
    const text = a.el('template-json').value;
    assert.match(text, /100/u);
    assert.doesNotMatch(text, /777/u);
    a.dispose();
    const b = view(empty(), { preferences: preferenceStore() });
    b.el('template-json').value = text;
    b.click('template-import');
    await b.answer(true);
    await settled();
    assert.equal(b.changes.length, 0);
    b.click('template-fill');
    await b.answer(true);
    assert.equal(b.value.groups[0].fields[0].value, '100');
    b.click('template-delete');
    await b.answer(true);
    await settled();
    assert.equal(b.el('template-preview'), undefined);
    assert.equal(b.changes.length, 1);
    b.dispose();
});

test('角色规则与个人要求、发言、已存参考和原卡按勾选发送，模型改型二次确认', async () => {
    let prompt, checks = 0;
    const host = {
        recent: () => [{ name: '未选楼层', text: '不要发送' }, { name: '旅行者', text: '已扣款' }],
        listSources: async () => [{ title: '甲', text: '列车员', source: '原卡' }],
        generate: async text => {
            prompt = text;
            return JSON.stringify({ edits: [{ index: 1, type: 'text', value: '已结清', reason: '已扣款' }] });
        },
    };
    const references = { pick: async () => ({ items: [{ title: '地图', text: '城南车站' }],
        assertActive() {}, verify: async () => { checks++; } }) };
    const v = view(sample(), { host, references, preferences: preferenceStore() });
    v.el('rule-title').value = '出行';
    v.el('rule-role').value = '甲';
    v.el('rule-body').value = '跟随 {{char}}';
    v.click('rule-save');
    await settled();
    v.fill('role', '甲');
    v.fill('persona', '游客');
    v.click('pick');
    await settled();
    v.fill('include', true);
    v.click('recent-load');
    await settled();
    v.fill('recent-1', true);
    v.click('character-load');
    await settled();
    v.fill('character-0', true);
    v.fill('source-0', true);
    v.fill('allow-type', true);
    v.click('generate');
    await settled();
    for (const fragment of ['游客', '跟随 甲', '城南车站', '已扣款', '列车员', '余额']) assert.ok(prompt.includes(fragment));
    assert.doesNotMatch(prompt, /不要发送|未选楼层/u);
    assert.equal(v.changes.length, 0);
    v.fill('suggestion-0', true);
    v.click('apply');
    await settled();
    assert.match(v.prompts[0].question.preview, /100.*已结清.*已扣款/su);
    await v.answer(true);
    assert.equal(v.changes.length, 0);
    await v.answer(true);
    await settled();
    assert.equal(v.value.groups[0].fields[0].type, 'text');
    assert.equal(v.value.groups[0].fields[0].value, '已结清');
    assert.ok(checks >= 3);
    v.dispose();
});

test('生成分组先预览，确认中切换聊天或修改草稿丢弃结果', async () => {
    const host = { generate: async () => JSON.stringify({ groups: [{ title: '出行',
        fields: [{ name: '出发', type: 'boolean', value: false }] }] }) };
    for (const action of ['leave', 'edit', 'ok']) {
        const v = view(empty(), { host });
        v.fill('instructions', '准备出行');
        v.click('generate');
        await settled();
        assert.match(v.el('new-preview').textContent, /出行.*未勾选/su);
        v.click('apply');
        await settled();
        if (action === 'leave') v.leave();
        if (action === 'edit') v.click('add-group');
        await v.answer(true);
        await settled();
        assert.equal(v.value.groups[0]?.title, { leave: undefined, edit: '分组 1', ok: '出行' }[action]);
        v.dispose();
    }
});

test('参考消息或分支发生变化、手动取消及视图销毁，均阻止延迟生成回写', async () => {
    for (const action of ['cancel', 'leave', 'change', 'stale']) {
        const wait = Promise.withResolvers();
        let text = '余额已变', signal;
        const host = {
            recent: () => [{ name: '旅客', text }],
            generate(prompt, options) { signal = options.signal; return wait.promise; },
        };
        const v = view(sample(), { host });
        v.click('recent-load');
        await settled();
        v.fill('recent-0', true);
        v.click('all');
        v.click('generate');
        await settled();
        if (action === 'leave') v.leave();
        if (action === 'cancel') v.click('cancel');
        if (action === 'change') v.fill('value-0-0', '50');
        if (action === 'stale') text = '其他候选';
        assert.equal(signal.aborted, action !== 'stale');
        wait.resolve(JSON.stringify({ edits: [{ index: 1, type: 'number', value: '60', reason: '更新' }] }));
        await settled();
        assert.equal(v.el('apply'), undefined);
        assert.equal(v.value.groups[0].fields[0].value, action === 'change' ? '50' : '100');
        if (action === 'stale') assert.match(v.notices.at(-1), /变更/u);
        v.dispose();
    }
});
