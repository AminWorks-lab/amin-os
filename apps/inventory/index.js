import { amount, description, entryText, modes, transact, units } from './model.js';

// Keep the active section through a save of the same editor, never the contents.
const sections = new WeakMap();
// Saving may replace the editor before save() resolves. Only the same live
// progress view may finish appending the action the user just approved.
const mounted = new WeakMap();
const labels = { items: '物品', accounts: '账户', journal: '流水', templates: '模板' };
const modeOptions = Object.entries(modes);
const fresh = { name: '', mode: 'reusable', charges: 0, slot: '', layer: '', action: '', appearance: '' };

export function mountEditor(root, options) {
    const { value, signal, readOnly, save, change, notice, confirm, host, newId = () => crypto.randomUUID() } = options;
    if (signal?.aborted) return () => {};
    const doc = root.ownerDocument;
    let closed = false, busy = false;
    let dirty = !!options.dirty || (options.saved !== undefined && JSON.stringify(options.saved) !== JSON.stringify(value));
    let tab = sections.get(root) || 'items', owner = '', filter = '', limit = 30;
    let focusCard, search = '';
    if (options.focusId) {
        if (value.items.some(it => it.id === options.focusId)) tab = 'items';
        else if (value.accounts.some(a => a.id === options.focusId)) tab = 'accounts';
        else notice('原物品或账户已不在此进度，已返回列表。', true);
    }
    function markSource(card, id) {
        if (id !== options.focusId) return;
        add(card, 'span', '关联来源', 'badge', 'focus');
        focusCard = card;
    }
    const active = () => !closed && !signal?.aborted && root.contains(editor);
    function add(parent, tag, text = '', cls = '', key = '') {
        const node = doc.createElement(tag);
        if (key) node.dataset.testid = 'inventory-' + key;
        if (text) node.textContent = text;
        if (cls) node.className = cls;
        parent.append(node);
        return node;
    }
    const editor = add(root, 'div', '', 'stack', 'editor');
    let page = editor, nav;
    function button(parent, id, title, run, cls = '') {
        const node = add(parent, 'button', title, cls, id);
        node.type = 'button';
        node.onclick = async () => {
            if (busy || !active() || !page.contains(node) || node.disabled || root.inert) return;
            busy = true;
            try { await run(); }
            catch (error) { if (active()) notice(error.message || '操作未完成，请核对内容。', true); }
            finally { busy = false; }
        };
        return node;
    }
    function field(parent, key, title, initial = '', choices = null) {
        const label = add(parent, 'label', title, 'field');
        const node = add(label, choices === true ? 'textarea' : choices ? 'select' : 'input', '', '', key);
        if (Array.isArray(choices)) for (const [v, caption] of choices) add(node, 'option', caption).value = v;
        if (!choices) node.type = 'text';
        node.value = String(initial);
        return node;
    }
    const refs = options.references;
    const canPick = !readOnly && refs?.canPickNames?.();
    function pickName(parent, id, input) {
        if (!canPick) return;
        const current = () => active() && !root.inert && page.contains(input) && !input.disabled &&
            !input.closest?.('details:not([open]), [hidden]');
        button(parent, 'pick-' + id, '从人物卡选姓名', async () => {
            const before = input.value;
            if (before.trim() && !await options.confirm({
                title: '替换已填姓名？', description: '当前为「' + before + '」。选定人物后才替换，取消选择保留原文。', accept: '继续选人'
            })) return;
            if (!current() || input.value !== before) return;
            const names = await refs.pickNames({floor: options.floor, signal: options.signal, multiple: false});
            if (!names?.length || !current() || input.value !== before) return;
            const next = names[0];
            if (next.length > 120) throw Error('姓名超过 120 个字符，请手写简称。');
            if (names.length !== 1 || !next.trim() || /[\r\n]/u.test(next) || next === before) return;
            options.assertActive?.();
            input.value = next;
            input.oninput?.();
        });
    }
    function details(parent, title, key) {
        const panel = add(parent, 'details', '', 'stack');
        add(panel, 'summary', title, '', key);
        return add(panel, 'div', '', 'stack');
    }
    function panel(title, key) {
        const section = add(page, 'section', '', 'panel stack', key);
        add(section, 'strong', title);
        return section;
    }
    function setTab(next) {
        sections.set(root, next);
        tab = next;
        limit = 30;
        filter = '';
        if (tab === 'journal') owner = '';
    }
    function commit(next, section = tab) {
        if (readOnly || !active()) return;
        Object.assign(value, next);
        dirty = true;
        change(value);
        setTab(section);
        if (active()) draw();
    }
    const run = (cmd, section) => commit(transact(value, cmd), section);
    async function destructive(title, description, cmd) {
        const next = transact(value, cmd);
        if (await confirm({ title, description, dangerous: true, accept: '确认移除' }) && active()) commit(next);
    }
    function lock(row, key, it) {
        button(row, key + '-lock', it.locked ? '解除联动锁定' : '锁定联动', () => run({ type: 'lock', id: it.id }), 'quiet');
    }
    function props(form, key, item, template = false, compact = false) {
        const name = field(form, key + '-name', '名称', item.name);
        if (compact) form = details(form, '外观、穿戴与行动（选填）', key + '-more');
        const slot = field(form, key + '-slot', '穿戴部位（可空）', item.slot);
        const layer = field(form, key + '-layer', '层次（如内层、外层）', item.layer);
        const condition = !template && field(form, key + '-condition', '湿污情况', item.condition ?? '');
        const damage = !template && field(form, key + '-damage', '破损情况', item.damage ?? '');
        const appearance = field(form, key + '-appearance', '外观与说明', item.appearance, true);
        const action = field(form, key + '-action', '行动模板（留空自动组织）', item.action, true);
        action.placeholder = '{人物}拿起{物品}，对{对象}说出{意图}。';
        add(form, 'div', '可插入 {人物}、{物品}、{对象}、{意图}。行动只生成文字，不会自动发送。', 'muted');
        return () => ({ name: name.value.trim(), slot: slot.value.trim(), layer: layer.value.trim(),
            action: action.value, appearance: appearance.value, ...template ? {} :
                { condition: condition.value.trim(), damage: damage.value.trim() } });
    }
    function create(item, template = false, editing = false, person = owner) {
        page.replaceChildren();
        const form = panel(editing ? '编辑道具模板' : template ? '新建道具模板' : '登记物品', 'create');
        if (editing) add(form, 'p', '修改仅对今后登记的物品生效。', 'muted');
        const holder = !template && field(form, 'owner', '持有人', person);
        if (holder) pickName(form, 'owner', holder);
        const count = !template && field(form, 'quantity', '数量', '1');
        let payment, price;
        if (!template && value.accounts.length) {
            const pay = details(form, '同时记录购买支出（可选）', 'purchase');
            payment = field(pay, 'pay-from', '付款账户', '', [['', '不扣款'], ...value.accounts.map((a, i) =>
                [a.id, (i + 1) + '. ' + a.owner + ' · ' + a.name + ' · ' + amount(a.balance) + ' ' + a.unit])]);
            price = field(pay, 'price', '总价');
        }
        const mode = field(form, 'mode', '使用方式', item.mode, modeOptions);
        const charges = field(form, 'charges', '剩余次数', item.mode === 'charges' ? item.charges : '1');
        const update = () => { charges.parentNode.hidden = mode.value !== 'charges'; };
        mode.onchange = update;
        update();
        const read = props(form, 'new', item, template, !!nav && !editing && !template);
        const bar = add(form, 'div', '', 'row');
        button(bar, 'create-ok', editing ? '应用修改' : template ? '加入模板' : '加入背包', () => {
            const data = { ...read(), mode: mode.value, charges: mode.value === 'charges' ? units(charges.value) : 0 };
            if (!template) Object.assign(data, { owner: holder.value.trim(), quantity: units(count.value) });
            if (price?.value && !payment?.value) throw Error('请指定付款账户，或清空总价。');
            const next = transact(value, { type: editing ? 'editTemplate' : template ? 'template' : 'add',
                id: editing ? item.id : newId(), data,
                payFrom: payment?.value, price: price?.value });
            if (!template) owner = '';
            commit(next, template ? 'templates' : 'items');
        }, 'primary');
        button(bar, 'create-cancel', '取消', redrawSection, 'quiet');
    }
    function templates() {
        if (!readOnly) button(page, 'add-template', '新建道具模板', () => create(fresh, true));
        if (!value.templates.length) add(page, 'p', '把常用物品的外观、使用方式与行动写成模板，登记时再填持有人。', 'muted');
        value.templates.forEach((it, index) => {
            const key = 'template-' + index;
            const card = panel(it.name, key);
            add(card, 'div', description(it), 'sub');
            if (it.action) add(card, 'p', it.action);
            if (readOnly) return;
            const bar = add(card, 'div', '', 'row');
            button(bar, key + '-add', '用此模板登记', () => create(it), 'primary');
            button(bar, key + '-edit', '编辑', () => create(it, true, true), 'quiet');
            button(bar, key + '-copy', '另建副本', () => create(it, true), 'quiet');
            button(bar, key + '-delete', '删除模板', () => destructive('删除这份模板？', '已有物品保留现状。',
                { type: 'removeTemplate', id: it.id }), 'danger-text');
        });
    }
    function duplicate(row, previous, report) {
        if (previous === row.draft || previous.endsWith('\n' + row.draft)) {
            report('输入框末尾已有这次行动，没有重复追加。');
            return true;
        }
        return false;
    }
    function writeDraft(row, input, report) {
        const { value: previous, token } = input;
        host.setInput(previous + (previous && !previous.endsWith('\n') ? '\n' : '') + row.draft, token);
        report('已追加到输入框，尚未发送。');
    }
    async function use(it, target, intent, autoAppend) {
        const next = transact(value, { type: 'use', id: it.id, target, intent });
        const row = next.journal.at(-1);
        const input = autoAppend ? host.input() : null;
        const allowed = await confirm({ title: '使用「' + it.name + '」？',
            description: row.reason + (save ? '。同时保存当前背包的修改。' : '。请随后保存。') +
                (input ? '保存成功后将以下行动追加到聊天输入框，保留原文，不发送。' : '保存后可在流水中单独追加行动。'),
            preview: row.draft, accept: input ? '使用、保存并追加' : save ? '使用并保存' : '记录使用' });
        if (!allowed || !active()) return;
        options.assertActive?.();
        commit(next, 'journal');
        if (!save || !active()) return;
        if (!await save()) {
            if (active()) notice('消耗已记入待保存内容，请重试保存，不要再次使用道具。', true);
            return;
        }
        if (!input || signal?.aborted) return;
        const current = mounted.get(root);
        if (!current || current.signal !== signal || !current.active() || current.readOnly) return;
        const entries = current.journal();
        if (entries.length !== next.journal.length || Object.keys(row).some(key => entries.at(-1)?.[key] !== row[key])) {
            current.notice('已保存，但当前流水与预览不一致。请核对记录后手动追加。', true);
            return;
        }
        try {
            current.check?.();
            if (host.input().value !== input.value) throw Error('聊天输入框已经改动，已保留手动输入。');
            if (!duplicate(row, input.value, current.notice)) writeDraft(row, input, current.notice);
        } catch (error) {
            current.notice('已保存使用记录。请核对输入框，需要时从流水重试追加，不要再次使用。' + error.message, true);
        }
    }
    function quickCounts(card, it, key) {
        const charge = it.mode === 'charges' && it.quantity > 0;
        if (it.worn || (!charge && it.slot && it.quantity)) return;
        const current = charge ? it.charges : it.quantity;
        const bar = add(card, 'div', '', 'row');
        add(bar, 'span', charge ? '校正次数' : '校正库存', 'muted');
        for (const delta of [-1, 1]) {
            const next = current + delta;
            const max = !charge && (it.slot || it.mode === 'charges') ? 1 : 999999999;
            const changeCount = button(bar, key + (delta < 0 ? '-minus' : '-plus'),
                (delta < 0 ? '−1' : '+1') + (charge ? ' 次' : ' 件'), () => {
                    options.assertActive?.();
                    run(charge ? { type: 'charge', id: it.id, count: next, reason: '快捷校正' }
                        : { type: 'stock', id: it.id, quantity: next, reason: '快捷校正' });
                }, 'quiet');
            changeCount.disabled = next < 0 || next > max;
        }
    }
    function itemCard(it, i) {
        if (owner && it.owner !== owner) return;
        const key = 'item-' + i, id = it.id;
        const card = panel(it.name + ' × ' + it.quantity, key);
        markSource(card, id);
        add(card, 'div', it.owner + ' · ' + description(it), 'sub');
        if (it.locked) add(card, 'div', '联动已锁定', 'muted');
        if (readOnly) {
            if (it.action) add(card, 'p', it.action);
            return card;
        }
        quickCounts(card, it, key);
        if (it.slot && it.quantity) {
            const old = value.items.find(other => other.worn && other.owner === it.owner &&
                other.slot === it.slot && other.layer === it.layer);
            button(card, key + '-wear', it.worn ? '卸下' : old ? '换下「' + old.name + '」并穿戴' : '穿戴',
                () => run({ type: 'wear', id }));
        }
        if (it.quantity && (it.mode !== 'charges' || it.charges)) {
            const action = details(card, '使用与行动草稿', key + '-action-open');
            const target = field(action, key + '-target', '对象（可空）');
            pickName(action, key + '-target', target);
            const intent = field(action, key + '-intent', '意图（可空）');
            let append;
            if (save && host?.input && host?.setInput) {
                const label = add(action, 'label', '', 'check');
                append = add(label, 'input', '', '', key + '-append');
                append.type = 'checkbox';
                add(label, 'span', '保存成功后追加行动到聊天输入框（不发送）');
            }
            button(action, key + '-use', '预览使用', () => use(it, target.value.trim(), intent.value.trim(), append?.checked), 'primary');
        }
        if (it.quantity) {
            const transfer = details(card, '转交物品', key + '-give-open');
            const to = field(transfer, key + '-to', '交给');
            pickName(transfer, key + '-to', to);
            const count = field(transfer, key + '-count', '件数', '1');
            button(transfer, key + '-give', it.worn ? '卸下并转交' : '转交', () => {
                const next = transact(value, { type: 'give', id, count: count.value, to: to.value.trim(), newId: newId() });
                owner = '';
                commit(next);
            });
        }
        const adjust = details(card, '调整库存与联动', key + '-adjust');
        const quantity = field(adjust, key + '-quantity', '调整后数量', it.quantity);
        const reason = field(adjust, key + '-reason', '原因（可空）');
        button(adjust, key + '-stock', '更新数量', () => run({ type: 'stock', id, quantity: quantity.value, reason: reason.value }));
        if (it.mode === 'charges' && it.quantity) {
            const charges = field(adjust, key + '-charges', '调整后剩余次数', it.charges);
            button(adjust, key + '-charge', '更新次数', () => run({ type: 'charge', id, count: charges.value, reason: reason.value }));
        }
        lock(adjust, key, it);
        const edit = details(card, '编辑外观与用法', key + '-edit');
        const read = props(edit, key, it);
        button(edit, key + '-apply', '应用修改', () => run({ type: 'profile', id, data: read() }));
        button(edit, key + '-remove', '移除物品', () => destructive('移除「' + it.name + '」？',
            '将从 ' + it.owner + ' 的背包移除 ' + it.quantity + ' 件。既有流水保留。', { type: 'remove', id }), 'danger-text');
        return card;
    }
    function accounts(person) {
        if (!readOnly) {
            const form = details(page, '开设账户', 'add-account');
            if (person || (nav && !value.accounts.length)) form.parentNode.open = true;
            const holder = field(form, 'account-owner', '持有人', person || owner);
            pickName(form, 'account-owner', holder);
            const name = field(form, 'account-name', '账户名称');
            const unit = field(form, 'account-unit', '资源单位', '元');
            const initial = field(form, 'account-initial', '期初余额', '0');
            button(form, 'account-create', '加入账本', () => {
                const next = transact(value, { type: 'account', id: newId(), amount: initial.value,
                    data: { owner: holder.value.trim(), name: name.value.trim(), unit: unit.value.trim() } });
                owner = '';
                commit(next);
            }, 'primary');
        }
        if (!value.accounts.length) add(page, 'p', '为人物登记资产。相同单位的账户之间可以转账。', 'muted');
        value.accounts.forEach((a, i) => {
            if (owner && a.owner !== owner) return;
            const key = 'account-' + i, id = a.id;
            const card = panel(a.owner + ' · ' + a.name, key);
            markSource(card, id);
            add(card, 'strong', amount(a.balance) + ' ' + a.unit);
            if (a.locked) add(card, 'div', '联动已锁定', 'muted');
            if (readOnly) return;
            const body = details(card, '收支与转账', key + '-open');
            const sum = field(body, key + '-amount', '金额');
            const reason = field(body, key + '-reason', '事由');
            const operation = (type, to) => run({ type, id, amount: sum.value, reason: reason.value, to });
            const row = add(body, 'div', '', 'row');
            button(row, key + '-income', '收入', () => operation('income'));
            button(row, key + '-expense', '支出', () => operation('expense'));
            const others = value.accounts.flatMap((b, index) => a !== b && b.unit === a.unit ?
                [[b.id, (index + 1) + '. ' + b.owner + ' · ' + b.name]] : []);
            if (others.length) {
                const to = field(body, key + '-to', '转入账户', '', [['', '请选择'], ...others]);
                button(body, key + '-transfer', '转账', () => operation('transfer', to.value));
            }
            const bar = add(card, 'div', '', 'row');
            button(bar, key + '-history', '查看流水', () => {
                setTab('journal');
                filter = id;
                if (nav) nav.select(tab);
                redrawSection();
            }, 'quiet');
            lock(bar, key, a);
            if (!a.balance) button(bar, key + '-close', '删除账户', () => destructive('删除空账户？',
                a.owner + ' · ' + a.name + ' 的流水仍保留。', { type: 'close', id }), 'danger-text');
        });
    }
    async function append(row) {
        if (dirty || !active()) return;
        try {
            const input = host.input();
            if (duplicate(row, input.value, notice)) return;
            if (!await confirm({ title: '追加到当前聊天输入框？',
                description: '保留已有内容，另起一行。不会发送或再次扣除。', preview: row.draft, accept: '追加草稿' })) return;
            if (!active() || dirty) return;
            writeDraft(row, input, notice);
        } catch (error) {
            if (active()) notice('使用已记账。追加未确认，请先核对输入框，再从此处重试，勿重复使用。' + error.message, true);
        }
    }
    function journal() {
        const names = new Map();
        for (const row of value.journal) if (row.type === 'account') names.set(row.source, row.title);
        const select = field(page, 'filter', '筛选流水', filter, [['', '全部记录'], ['@item', '物品'], ['@account', '收支'],
            ...[...names].map(([k, v], i) => [k, (i + 1) + '. ' + v])]);
        select.onchange = () => {
            if (!active() || busy) return;
            filter = select.value;
            limit = 30;
            redrawSection();
        };
        let shown = 0;
        for (let i = value.journal.length - 1; i >= 0; i--) {
            const row = value.journal[i];
            if (filter && filter !== row.source && filter !== '@' + row.type) continue;
            if (++shown > limit) {
                button(page, 'more', '查看更多', () => { limit += 30; redrawSection(); });
                break;
            }
            const card = panel((i + 1) + '. ' + entryText(row), 'entry-' + i);
            if (!row.draft) continue;
            add(card, 'p', row.draft, 'sub');
            if (readOnly) continue;
            if (dirty) add(card, 'div', '保存后可追加行动，无需重新使用。', 'muted');
            else if (host?.input && host?.setInput) {
                button(card, 'append-' + i, '追加到输入框', () => append(row));
            }
        }
        if (!shown) add(page, 'p', '当前没有流水。', 'muted');
    }
    function redrawSection() {
        if (!nav) return draw();
        page.replaceChildren();
        renderSection();
    }
    function draw(accountFor) {
        if (!active()) return;
        editor.replaceChildren();
        page = editor;
        if (options.pages) {
            const holders = new Map();
            const panels = Object.fromEntries(Object.keys(labels).map(key =>
                [key, add(editor, 'div', '', 'stack', 'panel-' + key)]));
            // Build each section on first visit. Switching back retains unsubmitted
            // fields, while an applied transaction rebuilds the cards from its result.
            nav = options.pages(editor, {
                prefix: 'inventory', label: '背包', initial: tab,
                tabs: Object.entries(labels).map(([key, label]) => ({key, label, panel: panels[key]})),
                onChange(key, prev) {
                    if (!active() || !editor.contains(panels[key])) return;
                    if (busy && tab !== key) return nav.select(tab);
                    holders.set(prev, owner);
                    owner = holders.get(key) ?? owner;
                    tab = key;
                    sections.set(root, key);
                    page = panels[key];
                    if (!page.children.length) renderSection();
                },
            });
            if (nav) {
                page = panels[tab];
                // Account shortcuts, search jumps and use→journal override the last tab.
                nav.select(tab);
                if (page.children.length) page.replaceChildren();
            } else editor.replaceChildren();
        }
        if (!nav) {
            const bar = add(page, 'div', '', 'row');
            for (const [id, label] of Object.entries(labels)) {
                const link = button(bar, 'tab-' + id, label, () => { setTab(id); draw(); }, 'quiet');
                link.setAttribute('aria-pressed', String(tab === id));
            }
        }
        renderSection(accountFor);
    }
    function renderSection(accountFor) {
        if (tab === 'accounts' || tab === 'items') {
            const holders = [...new Set([...value.items, ...value.accounts].map(it => it.owner))];
            if (!holders.includes(owner)) owner = '';
            if (holders.length > 1 || !nav && holders.length) {
                const select = field(page, nav && tab === 'accounts' ? 'account-holder' : 'holder',
                    '查看持有人', owner, [['', '所有人'], ...holders.map(it => [it, it])]);
                select.onchange = () => {
                    if (active() && !busy && page.contains(select)) { owner = select.value; redrawSection(); }
                };
            }
        }
        if (tab === 'items') {
            if (!readOnly) button(page, 'add-item', '登记物品', () => create(fresh));
            if (!value.items.length) add(page, 'p', '登记随身物品，或在模板中选择常用道具。', 'muted');
            if (value.items.length) {
                const query = field(page, 'search', '查找物品', search);
                query.placeholder = '名称、持有人、部位或外观';
                const count = add(page, 'span', '', 'muted', 'matches');
                const cards = value.items.map(itemCard);
                query.oninput = () => {
                    if (!active() || !page.contains(query)) return;
                    search = query.value;
                    const term = search.trim().toLowerCase();
                    let matches = 0;
                    cards.forEach((card, i) => {
                        if (!card) return;
                        const it = value.items[i];
                        card.hidden = ![it.name, it.owner, it.slot, it.appearance].some(s => s.toLowerCase().includes(term));
                        if (!card.hidden) matches++;
                    });
                    count.textContent = '匹配 ' + matches + ' 条记录';
                    count.hidden = !term && matches > 0;
                };
                query.oninput();
            }
        } else if (tab === 'accounts') accounts(accountFor);
        else if (tab === 'templates') templates();
        else journal();
    }
    const request = !readOnly && !options.focusId && options.shortcut;
    if (request) options.assertActive?.();
    if (request?.id === 'item') {
        tab = 'items';
        if (options.pages) draw();
        create(fresh, false, false, request.name);
    } else if (request?.id === 'account') {
        tab = 'accounts';
        draw(request.name);
    } else draw();
    mounted.set(root, { signal, active, readOnly, check: options.assertActive, notice, journal: () => value.journal });
    focusCard?.scrollIntoView?.({ block: 'nearest' });
    return () => {
        if (mounted.get(root)?.active === active) mounted.delete(root);
        closed = true;
        nav?.dispose?.();
        editor.remove();
    };
}
