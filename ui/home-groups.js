import { maxCollections } from './home-layout.js';

export function editCollections(ui, draft, items, section) {
    const { box, button, element, label } = ui;
    const area = section('应用分组'), groups = box('stack');
    const add = button('collection-add','新建分组',() => {
        const ids = [];
        draft.collections.push({ name:'', ids });
        draw(ids);
        groups.lastElementChild?.querySelector('input[type=text]')?.focus();
    }, 'quiet','add');
    area.append(element('p','muted','把常一起用的应用放到同一组。一个应用可加入多组。'), groups,add);
    function draw(show) {
        groups.replaceChildren();
        draft.collections.forEach(({ids,name},index) => {
            const card = element('details','desk-collection');
            card.open = show === ids;
            const title = element('summary');
            const field = element('label','field'), input = element('input');
            input.type = 'text';
            input.maxLength = 18;
            input.dataset.testid = 'collection-name-' + index;
            input.placeholder = '分组 ' + (index + 1);
            input.value = name;
            const members = box('desk-options');
            const refresh = () => {
                draft.collections[index].name = input.value;
                const count = items.filter(item => ids.includes(item.id)).length;
                title.textContent = (input.value.trim() || input.placeholder) + ' · ' + count + ' 个可用';
            };
            input.oninput = refresh;
            refresh();
            field.append(label('名称'), input);
            for (const app of items) {
                const line = element('label','check'), check = element('input');
                check.type = 'checkbox';
                check.checked = ids.includes(app.id);
                check.dataset.testid = 'collection-member-' + index + '-' + app.id;
                check.onchange = () => {
                    if (check.checked) ids.push(app.id);
                    else ids.splice(ids.indexOf(app.id),1);
                    refresh();
                };
                line.append(check,label(app.name));
                members.append(line);
            }
            card.append(title,field,members,button('collection-remove-' + index, '删除分组', () => {
                draft.collections.splice(index,1);
                draw();
            },'danger-text'));
            groups.append(card);
        });
        add.disabled = draft.collections.length >= maxCollections;
    }
    draw();
}

// The directory picker controls package discovery. User groups only arrange
// available apps and cannot trigger installation or execute commands.
export function collectionStrip(ui, prefs, apps, filter, select, update) {
    const { box, button } = ui;
    const area = box('desk-group-strip');
    area.setAttribute('aria-label','我的分组');
    const visible = prefs.collections.map((item,index) => ({...item,index,
        count:apps.filter(app => item.ids.includes(app.id)).length})).filter(item=>item.count);
    if (!visible.some(item=>item.index===filter.collection)) delete filter.collection;
    const tabs = new Map();
    for (const {index,name,count} of visible) {
        const tab = button('collection-' + index, name + ' · ' + count, () => {
            if (filter.collection === index) delete filter.collection;
            else filter.collection = index;
            select.value = '';
            update();
        },'quiet');
        tabs.set(index,tab);
        area.append(tab);
    }
    area.hidden = !visible.length;
    return { area, subset() {
        for (const [index,tab] of tabs) tab.setAttribute('aria-pressed',String(filter.collection===index));
        const selected = visible.find(item=>item.index===filter.collection);
        return selected ? apps.filter(item => selected.ids.includes(item.id)) : apps;
    } };
}
