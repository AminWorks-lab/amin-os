// The data models currently store participant names. Resolve draft IDs only
// after all edits, independently of the order in which the model listed them.
export function bindPeople(editors, add) {
    const people = editors.filter(e => e.owner === 'amin.characters' && e.inputs.name);
    if (!people.length) return () => {};
    const name = p => p.inputs.name.value.trim();
    const aliases = new Map(people.map(p => [p,new Set([name(p)])]));
    const links = [];
    for (const e of editors) {
        const keys = e.owner === 'amin.inventory' ? ['owner'] :
            e.owner === 'amin.relationships' ? ['from','to'] : [];
        for (const key of keys) {
            const input = e.inputs[key];
            if (!input) continue;
            const line = add(e.panel,'label','','field');
            add(line,'span',({owner:'持有人',from:'关系发起人',to:'关系对象'})[key]+'对应的人物');
            const select = add(line,'select','','','bind-'+e.index+'-'+key);
            add(select,'option','按填写的姓名核对').value = '';
            const options = people.map(p => {
                const el = add(select,'option');
                el.value = p.id;
                return {p,el};
            });
            const matches = people.filter(p => name(p) && name(p) === input.value.trim());
            select.value = matches.length === 1 ? matches[0].id : '';
            links.push({e,input,select,options});
        }
    }
    function refresh() {
        for (const p of people) if (name(p)) aliases.get(p).add(name(p));
        for (const {input,select,options} of links) {
            for (const {p,el} of options) el.textContent = '第 '+(p.index+1)+' 项 · '+name(p)+(p.keep.checked?'':'（已取消）');
            const linked = people.find(p => p.id === select.value);
            input.readOnly = !!linked;
            if (linked) input.value = name(linked);
        }
    }
    for (const p of people) p.inputs.name.oninput = p.keep.onchange = refresh;
    for (const link of links) link.select.onchange = refresh;
    refresh();
    return () => {
        refresh();
        for (const {e,input,select} of links) {
            if (!e.keep.checked) continue;
            const bound = people.find(p => p.id === select.value);
            const matches = people.filter(p => aliases.get(p).has(input.value.trim()));
            if (bound ? !bound.keep.checked || !name(bound) :
                matches.length && (matches.length !== 1 || !matches[0].keep.checked || name(matches[0]) !== input.value.trim())) {
                throw Error('第 '+(e.index+1)+' 项依赖已取消、改名或同名的人物。请改绑、填写其他姓名或取消此项。');
            }
        }
        // Do not rewrite free prose. Check exact names in participant lists
        // and person dossiers, leaving the edit to the reviewer.
        for (const e of editors) {
            if (!e.keep.checked) continue;
            const names = e.owner === 'amin.scene' ? e.inputs.people?.value.split(/[、，,；;\n]/u) :
                e.owner === 'amin.information' && e.inputs.kind?.value === 'person' ? [e.inputs.name?.value] : [];
            for (const raw of names ?? []) {
                const current = raw?.trim();
                if (!current) continue;
                const matches = people.filter(p => aliases.get(p).has(current));
                if (matches.some(p => !p.keep.checked || name(p) !== current)) {
                    throw Error('第 '+(e.index+1)+' 项仍提到已取消或改名的人物 '+current+'，请核对后修改。');
                }
            }
        }
    };
}

export function sourcePicker(panel, rows, index, field, add) {
    if (!rows.length) return () => [];
    const group = add(panel,'details','','stack');
    const summary = add(group,'summary');
    const selected = rows.map(r => {
        const label = '第 '+r.floor+' 楼 · '+r.name+' · '+r.text.slice(0,64);
        const box = field(group,label,'source-'+index+'-'+r.floor,'checkbox');
        box.checked = true;
        box.onchange = update;
        return {box,row:r};
    });
    function read() {
        return selected.filter(s => s.box.checked).map(({row:{floor,candidate,revision}}) => ({floor,candidate,revision}));
    }
    function update() {
        summary.textContent = '本项聊天依据 · '+(read().map(s => s.floor).join('、') || '无');
    }
    update();
    return read;
}
