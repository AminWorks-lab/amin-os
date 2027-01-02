import { dimensionKey, edge, label, recordCrossings, ruleFor, score, validate } from './model.js';
import { drawGraph } from './graph.js';
import { analysis } from './advice.js';

const selection = new WeakMap();

export function mountEditor(root, options) {
    const { value, readOnly, change, signal, host, newId, confirm, notice, preferences } = options;
    if (signal.aborted) return () => {};
    const doc = root.ownerDocument;
    const view = { mode: 'ring', zoom: 1, positions: new Map() };
    const expanded = new Set(options.pages ? ['diagram','new','thresholds','ai'] : ['diagram']);
    let nav,panels,unread;
    const prior = selection.get(root);
    const key = options.draftScope?.key;
    const memory = !options.focusId && prior?.signal === signal && prior.key === key && prior.readOnly === readOnly
        ? prior : { signal, key, readOnly, query: '', direction: 'all', focus: '' };
    selection.set(root, memory);
    const selected = value.edges.find(e => e.id === (options.focusId ?? memory.active));
    if (options.focusId && !selected) notice('原关系已不在此进度，已返回关系列表。', true);
    let active = selected?.id ?? value.edges[0]?.id, focus = '', disposed = false, epoch = 0, frame, invalidate = () => {};
    if (value.nodes.some(p => p.id === memory.focus)) focus = memory.focus;
    else memory.direction = 'all';
    let creating = memory.creating??{};
    let revealForm;
    function fromCard(id,name) {
        const matches=value.nodes.filter(p=>p.name.trim()===name.trim());
        creating[id]=name;
        creating[id+'Id']=matches.length===1?matches[0].id:'';
        creating[id+'Ambiguous']=matches.length>1;
    }
    if (!readOnly && !options.focusId && options.shortcut?.id === 'relationship') {
        options.assertActive?.();
        creating={};
        fromCard('from',options.shortcut.name);
        expanded.add('new');
    }
    function add(parent, tag, text, id, css) {
        const node = doc.createElement(tag);
        if (id) node.dataset.testid = 'relationships-' + id;
        if (text) node.textContent = text;
        if (css) node.className = css;
        parent.append(node);
        return node;
    }
    const page = add(root, 'div', '', 'editor', 'stack');
    function live() {
        if (disposed || signal.aborted || page.isConnected === false || !root.contains(page)) return false;
        try { options.assertActive?.(); return true; } catch { return false; }
    }
    function open(name, title, parent=panels.view) {
        const box = add(parent, 'details', '', name);
        add(box, 'summary', title);
        box.open = expanded.has(name);
        box.ontoggle = () => {
            if (live() && page.contains(box)) box.open ? expanded.add(name) : expanded.delete(name);
        };
        return add(box, 'div', '', '', 'stack');
    }
    function changed() {
        epoch++;
        invalidate();
        change(value);
    }
    function replace(next) {
        validate(next);
        Object.assign(value, next);
        changed();
        draw();
    }
    function button(parent, title, id, action, css) {
        const b = add(parent, 'button', title, id, css);
        b.type = 'button';
        b.onclick = async () => {
            if (!live() || !page.contains(b) || b.disabled) return;
            b.disabled = true;
            try { await action(); }
            catch (error) { if (live() && page.contains(b)) notice(error.message || '操作未完成。', true); }
            finally { b.disabled = false; }
        };
        return b;
    }
    function remove(parent, title, id, description, action) {
        if (readOnly) return;
        button(parent, title, id, async () => {
            const stamp = epoch;
            if (await confirm({ title: title + '？', description, dangerous: true, accept: title }) &&
                live() && stamp === epoch) {
                action();
                changed();
                draw();
            }
        }, 'danger-text');
    }
    function field(parent, title, id, text, update, rows = 0) {
        if (readOnly) {
            if (text) {
                const box = add(parent, 'div', '', '', 'field');
                add(box, 'span', title, '', 'muted');
                add(box, 'p', text, id, 'sub').style.whiteSpace = 'pre-wrap';
            }
            return;
        }
        const box = add(parent, 'label', title, '', 'field');
        const input = add(box, rows ? 'textarea' : 'input', '', id);
        if (rows) input.rows = rows; else input.type = 'text';
        input.maxLength = rows ? 16000 : 160;
        input.value = text;
        input.oninput = () => { if (live() && page.contains(input)) update(input.value); };
        return input;
    }
    function select(parent, title, id, choices, current, update) {
        const box = add(parent, 'label', title, '', 'field');
        const input = add(box, 'select', '', id);
        for (const [key, text] of choices) add(input, 'option', text).value = key;
        input.value = current;
        input.onchange = () => { if (live() && page.contains(input)) update(input.value); };
        return input;
    }
    function check(parent, title, id, state, update) {
        const label = add(parent, 'label', '', '', 'check');
        const input = add(label, 'input', '', id);
        input.type = 'checkbox';
        input.checked = state;
        add(label, 'span', title);
        input.onchange = () => { if (live() && page.contains(input)) update(input.checked); };
        return input;
    }
    const people = () => value.nodes.map((node, i) => [node.id, (i + 1) + ' · ' + node.name]);
    function matchesDirection(e) {
        if (!focus) return true;
        return (memory.direction !== 'in' && e.from === focus) || (memory.direction !== 'out' && e.to === focus);
    }
    function resetFilters() {
        focus = memory.focus = memory.query = '';
        memory.direction = 'all';
    }
    function graph() {
        const section = open('diagram', '关系图 · ' + value.nodes.length + ' 人');
        const graph = add(section, 'div', '', 'graph');
        function show() {
            const term = memory.query.toLowerCase().trim();
            const rows = value.edges.filter(e => matchesDirection(e) && (!term ||
                [label(value, e), e.attitude, e.notes, e.strength].join(' ').toLowerCase().includes(term)));
            results.replaceChildren();
            if (focus || term) {
                add(results, 'small', '匹配 ' + rows.length + ' / ' + value.edges.length + ' 条关系，点选结果定位。', 'count');
                const menu = select(results, '匹配关系', 'matches', [['', '选择要查看的关系'],
                    ...rows.map(e => [e.id, label(value,e)])], '', id => {
                    if (!id) return;
                    active = id;draw();
                });
                menu.disabled = !rows.length;
            }
            drawGraph(graph, { nodes: value.nodes, edges: rows }, view, focus, id => {
                if (live() && page.contains(graph)) choose(focus === id ? '' : id);
            });
        }
        function choose(id) {
            focus = id;memory.direction = 'all';
            draw();
        }
        add(section, 'p', '点选人物只看相关方向，拖动可调整位置。箭头从持有态度的人指向对方。', '', 'muted');
        const tools = add(section, 'div', '', '', 'row');
        const target = select(tools, '聚焦', 'focus', [['', '全部人物'], ...people()], focus, choose);
        select(tools, '关系方向', 'filter-direction', [['all','全部方向'],['out','此人对他人'],['in','他人对此人']],
            memory.direction, d=>{memory.direction=d;draw();}).disabled = !focus;
        const query = add(add(section,'label','搜索姓名、维度、态度或备注','','field'),'input','','search');
        query.type='search';query.value=memory.query;
        query.oninput=()=>{if(live()&&page.contains(query)){memory.query=query.value;show();}};
        const results=add(section,'div','','results','stack');
        button(tools,'清除筛选','clear-filters',()=>{resetFilters();draw();});
        if(focus&&!readOnly)button(tools,'从此人开始记录','new-from',async()=>{
            const before=JSON.stringify(creating);
            if((creating.fromId||creating.from?.trim())&&!await confirm({title:'替换已填的态度持有人？',
                description:'保留未提交的对方、维度和态度。',accept:'替换'}))return;
            if(!live()||!page.contains(query)||before!==JSON.stringify(creating))return;
            creating.fromId=focus;creating.from='';expanded.add('new');draw();nav?.select('new');
            page.querySelector?.('[data-testid="relationships-new"]')?.scrollIntoView?.({block:'center'});
        });
        show();
        select(tools, '布局', 'layout', [['ring', '环形'], ['grid', '网格']], view.mode, mode => {
            view.mode = mode;
            view.positions.clear();
            show();
        });
        button(tools, '缩小', 'out', () => { view.zoom = Math.max(.5, view.zoom - .25); show(); });
        button(tools, '放大', 'in', () => { view.zoom = Math.min(3, view.zoom + .25); show(); });
        button(tools, '复位', 'reset', () => { view.positions.clear(); view.zoom = 1; show(); });
        return () => {
            people().forEach(([, title], i) => { target.children[i + 1].textContent = title; });
            show();
        };
    }
    function pickName(parent, id, input) {
        const refs = options.references;
        if (options.readOnly || !refs?.canPickNames?.()) return;
        const current = () => live() && !input.parentNode.hidden && !root.inert && page.contains(input) && !input.disabled &&
            !input.closest?.('details:not([open]), [hidden], [data-amin-offpage]');
        const pick = button(parent, '从人物卡选姓名', 'pick-' + id, async () => {
            const before = input.value;
            if (before.trim() && !await options.confirm({
                title: '替换已填姓名？', description: '当前为「' + before + '」。选定人物后才替换，取消选择保留原文。', accept: '继续选人'
            })) return;
            if (!current() || input.value !== before) return;
            const names = await refs.pickNames({floor: options.floor, signal: options.signal, multiple: false});
            if (!names?.length || !current() || input.value !== before) return;
            const next = names[0];
            if (names.length !== 1 || !next.trim() || next.length > 160 || /[\r\n]/u.test(next)) return;
            options.assertActive?.();
            fromCard(id,next);
            expanded.add('new');draw();
        });
        return pick;
    }
    function create() {
        const body = value.edges.length ? open('new', '添加其他关系',panels.new) : add(panels.view, 'section', '', '', 'panel stack');
        if (creating.from && options.shortcut?.id === 'relationship') revealForm = body;
        add(body, 'p', '从人物卡选人时沿用唯一同名人物。手写同名会另建，也可从列表选择已有记录。', '', 'muted');
        const pair = add(body, 'div', '', '', 'pair');
        const menus = [];
        for (const [id, title] of [['from', '态度持有人'], ['to', '对方']]) {
            const box = add(pair, 'div', '', '', 'stack');
            const key = id + 'Id';
            if (!value.nodes.some(p => p.id === creating[key])) creating[key] = '';
            if (value.nodes.length) menus.push(select(box, title, id + '-id', [['', '新建人物'], ...people()], creating[key], v => {
                creating[key] = v;
                creating[id+'Ambiguous']=false;
                name.parentNode.hidden = !!v;
                if (pick) pick.hidden = !!v;
                suggest();
            }));
            const name = field(box, title + '的姓名', id, creating[id] ?? '', v => {
                creating[id] = v;creating[id+'Ambiguous']=false;suggest();
            });
            const pick = pickName(box, id, name);
            name.parentNode.hidden = !!creating[key];
            if (pick) pick.hidden = !!creating[key];
            const similar=add(box,'div','','','row');
            function suggest(){
                similar.replaceChildren();
                if(creating[key]||!creating[id]?.trim())return;
                if(creating[id+'Ambiguous']){
                    add(similar,'span','有多个同名人物，请核对编号后选择。','','muted');
                    button(similar,'另建同名人物','distinct-'+id,()=>{
                        creating[id+'Ambiguous']=false;suggest();
                    });
                }
                for(const [i,p] of value.nodes.entries())if(p.name.trim()===creating[id].trim())
                    button(similar,'沿用人物 '+(i+1)+' · '+p.name,'reuse-'+id+'-'+i,()=>{
                        if(p.name.trim()!==creating[id].trim())throw Error('姓名已变更，请重新核对。');
                        creating[key]=p.id;creating[id+'Ambiguous']=false;expanded.add('new');draw();
                    });
            }
            suggest();
        }
        field(body, '关系维度（如信任、合作）', 'type', creating.type ?? '', v => { creating.type = v; });
        field(body, '态度（可选）', 'attitude', creating.attitude ?? '', v => { creating.attitude = v; }, 2);
        field(body, '强度（可选，填数字）', 'strength', creating.strength ?? '', v => { creating.strength = v; });
        button(body, '添加这个方向', 'add', () => {
            const next = structuredClone(value);
            function endpoint(key) {
                if (creating[key + 'Id']) return creating[key + 'Id'];
                if (creating[key+'Ambiguous']) throw Error('请先选择要沿用的同名人物，或明确另建。');
                const node = { id: newId(), name: (creating[key] || '').trim() };
                next.nodes.push(node);
                return node.id;
            }
            dimensionKey(creating.type);
            const item = edge(newId(), endpoint('from'), endpoint('to'), creating.type.trim(), creating.attitude);
            item.strength = (creating.strength || '').trim();
            next.edges.push(item);
            validate(next);
            creating = {};
            if(!options.pages)expanded.delete('new');
            active = item.id;
            resetFilters();
            replace(next);
            nav?.select('view');
        }, 'primary');
        return () => {
            for (const menu of menus) people().forEach(([, title], i) => { menu.children[i + 1].textContent = title; });
        };
    }
    function manage(refreshLabels) {
        const area = open('people', '人物名称与整理',value.edges.length?panels.new:panels.view);
        value.nodes.forEach((node, i) => {
            const fieldNode = field(area, '人物 ' + (i + 1), 'name-' + i, node.name, v => {
                node.name = v;
                changed();
            });
            fieldNode.onchange = () => { if (live() && page.contains(fieldNode)) refreshLabels(); };
            if (!value.edges.some(e => e.from === node.id || e.to === node.id)) {
                remove(area, '移除未关联的人物', 'remove-node-' + i, '已记录的提醒仍会保留。', () => {
                    value.nodes.splice(i, 1);
                    view.positions.delete(node.id);
                    if (focus === node.id) resetFilters();
                });
            }
        });
    }

    function thresholds(item) {
        const body = open('thresholds', '阈值提醒',panels.rules);
        add(body, 'p', '强度从阈值外变到达标才提醒。首次填写、清空、切换候选和读档不会触发。', '', 'muted');
        const once = new Map();
        value.rules.forEach((rule, i) => {
            if (rule.edge !== item.id) return;
            const box = add(body, 'section', '', '', 'panel stack');
            add(box, 'strong', (rule.direction === 'up' ? '升至 ≥ ' : '降至 ≤ ') + rule.limit + ' · ' + rule.message);
            const status = add(box, 'span', (rule.repeat ? '每次跨越' : '只提醒一次') +
                (rule.enabled ? '' : ' · 已停用'), '', 'muted');
            const toggle = !readOnly && button(box, rule.enabled ? '停用' : '启用', 'toggle-' + i, () => {
                rule.enabled = !rule.enabled;
                changed();
                draw();
            });
            if (!rule.repeat) once.set(rule.id, () => {
                status.textContent = '已触发一次';
                if (toggle) toggle.hidden = true;
            });
            remove(box, '删除提醒', 'remove-rule-' + i, '已记录的提醒仍会保留。', () => value.rules.splice(i, 1));
        });
        const refresh = () => { for (const a of value.alerts) once.get(a.rule)?.(); };
        refresh();
        if (readOnly) return;
        const direction = select(body, '触发方向', 'direction', [['up', '上升达到'], ['down', '下降达到']], 'up', () => {});
        const limit = field(body, '阈值', 'limit', '', () => {});
        const message = field(body, '提醒内容', 'message', '', () => {});
        const repeat = check(body, '每次重新跨越时提醒', 'repeat', false, () => {});
        button(body, '添加提醒', 'add-rule', () => {
            const next = structuredClone(value);
            next.rules.push({ id: newId(), edge: item.id, direction: direction.value, limit: limit.value.trim(),
                message: message.value.trim(), repeat: repeat.checked, enabled: true });
            expanded.add('thresholds');
            replace(next);
        });
        return refresh;
    }
    function history(box, keepOpen = false) {
        box.replaceChildren();
        const count = value.alerts.filter(a => !a.read).length;
        if(unread) {
            unread.hidden=!count;
            unread.textContent='未读提醒 · '+count;
        }
        if (!value.alerts.length) return;
        const body = add(box, 'details');
        body.open = keepOpen || !!count;
        add(body, 'summary', '提醒记录 · ' + count + ' 条未读');
        for (let i = value.alerts.length - 1; i >= 0; i--) {
            const a = value.alerts[i];
            const row = add(body, 'section', '', 'alert-' + i, 'panel stack');
            add(row, 'strong', a.message);
            add(row, 'span', a.title + ' · ' + a.before + ' → ' + a.after, '', 'muted');
            if (!readOnly && !a.read) button(row, '标为已读', 'read-' + i, () => {
                a.read = true;
                changed();
                history(box, true);
            });
            else add(row, 'span', a.read ? '已读' : '未读', '', 'badge');
        }
    }
    function preferencesFor(item) {
        if (!preferences?.write) return;
        const saved = preferences.read();
        const rule = ruleFor(saved.value, item.id);
        const box = open('permissions', '本聊天的提醒与改写设置',panels.rules);
        const remind = check(box, '允许正文提醒引用此方向的态度', 'remind', rule.remind, invalidate);
        const locked = check(box, '锁定这个方向，拒绝改写建议', 'locked', rule.locked, invalidate);
        const writer = field(box, '限定改写者（留空不限，单独建议使用 AI）', 'writer', rule.writer, invalidate);
        add(box, 'p', '按聊天单独保存，读档不会恢复旧许可。正文提醒另需系统授权。', '', 'muted');
        button(box, '保存本聊天设置', 'save-settings', async () => {
            const stamp = epoch;
            const next = { id: item.id, locked: locked.checked, remind: remind.checked, writer: writer.value.trim() };
            const prefs = { rules: [...(saved.value?.rules ?? []).filter(r => r.id !== item.id), next] };
            ruleFor(prefs, item.id);
            await preferences.write(prefs, saved.version);
            if (!live() || stamp !== epoch) return;
            expanded.add('permissions');
            draw();
            notice('本聊天设置已保存。');
        });
    }
    function editor(item, refreshLabels, alerts) {
        const main = add(panels.view, 'section', '', 'current', 'panel stack');
        function update(key, v) {
            if (item[key] === v) return;
            item[key] = v;
            if (item.evidence?.field === key) {
                item.evidence = null;
                proof.replaceChildren();
            }
            changed();
        }
        const type = field(main, '维度', 'edit-type', item.type, v => {
            try {
                const key = dimensionKey(v);
                if (value.edges.some(e => e !== item && e.from === item.from && e.to === item.to &&
                    dimensionKey(e.type) === key)) throw Error('这个方向已有相同的关系维度。');
                update('type', v);
            } catch (error) {
                invalidate();
                notice(error.message, true);
            }
        });
        field(main, '态度', 'edit-attitude', item.attitude, v => update('attitude', v), 2);
        const strength = field(main, '强度（可选）', 'edit-strength', item.strength, v => update('strength', v));
        field(main, '备注', 'notes', item.notes, v => update('notes', v), 2);
        const proof = add(main, 'div', '', 'proof', 'stack');
        if (item.evidence) {
            add(proof, 'span', '采纳原因 · ' + item.evidence.reason, '', 'muted');
            add(proof, 'blockquote', item.evidence.quote, '', 'sub');
        }
        if (!readOnly) {
            let previous = item.strength;
            let lastType = item.type;
            try { if (previous) score(previous); } catch { previous = ''; }
            type.onchange = () => {
                if (!live() || !page.contains(type)) return;
                if (type.value !== item.type) {
                    const warning = '维度无效或与已有记录重复，已恢复原维度。';
                    update('type', lastType);
                    type.value = lastType;
                    notice(warning, true);
                } else lastType = item.type;
                refreshLabels();
            };
            strength.onchange = () => {
                if (!live() || !page.contains(strength)) return;
                try {
                    if (item.strength !== '') score(item.strength);
                    const size = value.alerts.length;
                    recordCrossings(value, item, previous);
                    previous = item.strength;
                    if (size !== value.alerts.length) {
                        changed();
                        history(alerts);
                        refreshThresholds();
                        notice('已新增 ' + (value.alerts.length - size) + ' 条提醒。');
                    }
                } catch (error) { notice(error.message, true); }
            };
            button(main, '新建反向关系', 'reverse', () => {
                const next = structuredClone(value);
                const reverse = edge(newId(), item.to, item.from, item.type);
                next.edges.push(reverse);
                validate(next);
                active = reverse.id;
                resetFilters();
                replace(next);
            });
        }
        const heading=add(panels.rules,'strong',label(value,item),'rule-subject');
        const refreshThresholds = thresholds(item);
        if (readOnly) return;
        try {
            if (host?.generate && (!host.canGenerate || host.canGenerate())) {
                const area = open('ai', '单独分析这个方向',panels.analysis);
                add(area,'strong',heading.textContent,'analysis-subject');
                invalidate = analysis(area, item, { add, button, field, select, check, live, replace, signal: frame.signal }, options);
            }
            preferencesFor(item);
        } catch (error) { add(panels.rules, 'div', error.message, '', 'notice error'); }
        remove(panels.rules, '删除这个方向', 'delete', '同时移除它的阈值规则，保留人物、其他方向与已记录的提醒。', () => {
            value.edges.splice(value.edges.indexOf(item), 1);
            value.rules = value.rules.filter(r => r.edge !== item.id);
        });
    }
    function draw() {
        memory.focus=focus;
        frame?.abort();
        frame = new AbortController();
        epoch++;
        invalidate();
        invalidate = () => {};
        page.replaceChildren();
        const labels={view:'关系',new:'新增',rules:'提醒',analysis:'分析'};
        panels=Object.fromEntries(Object.keys(labels).map(key=>[key,add(page,'div','','','stack')]));
        const alerts = add(panels.rules, 'div', '', 'alerts');
        if(options.pages)unread=button(panels.view,'','unread',()=>nav?.select('rules'),'quiet');
        history(alerts);
        const current = add(panels.view,'div','','','stack');
        const refreshGraph = value.nodes.length ? graph() : () => {};
        let refreshMenu = () => {};
        const rows = value.edges.filter(matchesDirection);
        const item = rows.find(e => e.id === active) ?? rows[0];
        if (item) {
            active = item.id;
            memory.active = active;
            const numbering = new Map(value.edges.map((e, i) => [e.id, i + 1]));
            const title = e => numbering.get(e.id) + ' · ' + label(value, e);
            const list = select(current, '查看方向', 'select', rows.map(e => [e.id, title(e)]), active, id => {
                active = id;
                draw();
            });
            refreshMenu = () => {
                rows.forEach((e, i) => { list.children[i].textContent = title(e); });
                for (const node of page.querySelectorAll?.('[data-testid="relationships-rule-subject"],[data-testid="relationships-analysis-subject"]')??[])
                    node.textContent=label(value,item);
            };
            editor(item, () => { refreshMenu(); refreshGraph(); }, alerts);
        } else add(current, 'p', focus ? '这个方向下没有关系。' : '还没有关系记录。', '', 'muted');
        if (!readOnly) {
            const refreshEndpoints = create();
            if (value.nodes.length) manage(() => { refreshGraph(); refreshMenu(); refreshEndpoints(); });
        }
        const tabs=Object.entries(labels).map(([key,label])=>({key,label,panel:panels[key]}));
        if(!item&&!value.alerts.length)panels.rules.hidden=true;
        for(const tab of tabs)if(!tab.panel.children.length)tab.panel.hidden=true;
        nav=options.pages?.(page,{prefix:'relationships',label:'人物关系',initial:'view',tabs:tabs.filter(t=>!t.panel.hidden)});
    }
    function dispose() {
        if (disposed) return;
        if(!readOnly&&!signal.aborted)memory.creating=structuredClone(creating);
        else delete memory.creating;
        disposed = true;
        signal.removeEventListener('abort', dispose);
        frame?.abort();
        invalidate();
        page.remove();
    }
    signal.addEventListener('abort', dispose, { once: true });
    draw();
    if(options.focusId){
        nav?.select('view');
        if(selected)page.querySelector?.('[data-testid="relationships-current"]')?.scrollIntoView?.({block:'center'});
    } else if(revealForm)nav?.select('new');
    revealForm?.scrollIntoView?.({ block: 'nearest' });
    return dispose;
}
