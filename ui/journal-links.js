// Keep the selection across filters. Use original indices throughout, including
// when several items have the same label or an earlier source no longer exists.
export function mountLinkChoices({ make, modal, choices, picked, ok, accept }) {
    const controls = make('div', '', 'row'), search = make('input', ''), group = make('select', '');
    search.type = 'search';
    search.placeholder = '搜索名称或编号';
    search.setAttribute('aria-label', search.placeholder);
    group.setAttribute('aria-label', '筛选关联来源');
    const rows = choices.map(({ title, text, category, checked }, index) => {
        if (checked) picked.add(index);
        return { index, title, text, category, keywords: (title + ' ' + text).toLowerCase() };
    });
    const canClear = picked.size > 0;
    for (const label of ['全部来源', '已选', ...new Set(rows.map(row => row.category))]) group.append(make('option', label));
    controls.append(group, search);
    const list = make('div', '', 'reference-list');
    list.dataset.testid = 'consent-choices';
    const count = make('span', '', 'muted'), warning = make('p', '');
    count.setAttribute('role', 'status');
    warning.setAttribute('role', 'alert');
    modal.append(controls, count, list, warning);
    const refresh = () => {
        const totals = new Map();
        for (const index of picked) {
            const category = rows[index].category;
            totals.set(category, (totals.get(category) ?? 0) + 1);
        }
        const excess = [...totals].find(([, total]) => total > 32);
        warning.hidden = !excess;
        warning.textContent = excess ? excess[0] + '最多关联 32 项，请取消 ' + (excess[1] - 32) + ' 项。' : '';
        ok.disabled = !!excess || !canClear && !picked.size;
        ok.textContent = picked.size ? accept + ' · ' + picked.size + ' 项' : canClear ? '移除全部关联' : accept;
    };
    let filtered, offset;
    function more() {
        for (const { index, title, text } of filtered.slice(offset, offset + 60)) {
            const label = make('label', '', 'reference-option'), input = make('input', '');
            input.type = 'checkbox';
            input.checked = picked.has(index);
            input.dataset.testid = 'consent-choice-' + index;
            input.onchange = () => {
                if (input.checked) picked.add(index);
                else picked.delete(index);
                refresh();
                if (group.value === '已选') filter();
            };
            const copy = make('span', '');
            copy.append(make('strong', title), make('span', text));
            label.append(input, copy);
            list.append(label);
        }
        offset += 60;
        if (offset < filtered.length) {
            const button = make('button', '查看更多', 'quiet');
            button.type = 'button';
            button.onclick = () => { button.remove(); more(); };
            list.append(button);
        }
    }
    function filter() {
        const query = search.value.trim().toLowerCase();
        filtered = rows.filter(row => (group.selectedIndex === 0 || group.value === row.category ||
            group.value === '已选' && picked.has(row.index)) && row.keywords.includes(query));
        count.textContent = filtered.length ? '找到 ' + filtered.length + ' 项，筛选不会取消勾选。' : '没有符合条件的资料。';
        list.replaceChildren();
        list.scrollTop = offset = 0;
        more();
    }
    search.oninput = group.onchange = filter;
    refresh();
    filter();
}
