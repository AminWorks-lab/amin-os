export function showLibrary(parent, { admin, config, selected, selectedEntry, choose, useDraft,
    add, note, group, button, field, select, panel, savedOnly, locked, signal }) {
    const box = panel(parent,'本机连接库');
    note(box,'同一账号的聊天可按需复制。库中明文保存地址与参数。默认不带预设文字和应用分配，始终不带专用密钥、自动授权、停止词和聊天材料。');
    button(box,'library-refresh','刷新配置库',()=>choose(selectedEntry),'quiet');
    let library;
    try { library = admin.library(); }
    catch (error) { note(box,error.message); return; }
    const {items,token} = library;
    function toggle(node,id,title) {
        const row = add(node,'label','','check');
        const input = add(row,'input','','',id);
        input.type = 'checkbox';
        add(row,'span',title);
        return input;
    }
    function snapshot(node,item) {
        const preview = add(node,'pre',JSON.stringify({
            连接方式:admin.modes[item.profile.mode],地址:item.profile.base || undefined,
            模型:item.profile.model || undefined,酒馆配置:item.profile.connection || undefined,
            等待秒数:item.profile.timeout,输出上限:item.profile.maxTokens,并行:item.profile.parallel,
            流式:item.profile.stream,结构化输出:item.profile.structured,参数:item.profile.params,
            预设:item.preset,应用分配:item.apps,
        },null,2),'muted','library-preview');
        preview.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:18rem;overflow:auto';
    }
    const current = items.find(item=>item.id===selectedEntry) ?? items[0];
    const edit = (op,data) => locked(async () => {
        const result = await admin.editLibrary({token,op,id:current?.id,...data},signal);
        if (result) choose(result.id,'本机配置库已更新。其他聊天保持原样。');
    });
    if (current) {
        select(box,'library-select','已保存的配置（'+items.length+'/40）',items.map(item=>
            [item.id,item.profile.name+' · '+(item.profile.model || admin.modes[item.profile.mode])]),
            current.id,id=>choose(id),false);
        snapshot(box,current);
        const preset = current.preset && toggle(box,'library-use-preset','沿用预设文字与消息块');
        const apps = current.apps?.length && toggle(box,'library-use-apps','按草案重新分配所列应用（覆盖这些应用的现有选择）');
        const asDefault = toggle(box,'library-default','设为本聊天默认连接');
        button(box,'library-apply','预览并复制到本聊天',()=>locked(async()=>{
            const next = await admin.applyLibrary({id:current.id,token,preset:!!preset?.checked,
                apps:!!apps?.checked,asDefault:!!asDefault.checked},config,signal);
            if (next) useDraft(next);
        }),'primary');
        const manage = add(box,'details');
        add(manage,'summary','改名和删除');
        const rename = field(manage,'library-rename-to','新名称',current.profile.name);
        const actions = group(manage);
        button(actions,'library-rename','重命名',()=>edit('rename',{name:rename.value}));
        button(actions,'library-remove','删除所选配置',()=>edit('remove',{}),'danger-text');
    } else note(box,'还没有命名配置。请先保存本聊天的连接，再从下方添加。');

    const save = panel(parent,'把本聊天的连接存入库');
    const p = config.profiles.find(item=>item.id===selected);
    const name = field(save,'library-name','配置名称',p.name);
    const source = select(save,'library-source','来源连接',config.profiles.map(row=>[row.id,row.name]),p.id,
        id=>{name.value=config.profiles.find(row=>row.id===id).name;},false);
    const preset = toggle(save,'library-save-preset','包含此连接的静态消息预设（包括手写文字）');
    const apps = toggle(save,'library-save-apps','包含明确分配到此连接的应用清单');
    note(save,'资料块仅保存位置和角色。请检查自定义文字，避免把私人内容存入共享库。覆盖时未勾选的附加内容将移除。');
    function publish(op) {
        savedOnly();
        return edit(op,{source:source.value,name:name.value,preset:!!preset.checked,apps:!!apps.checked});
    }
    const row = group(save);
    button(row,'library-new','保存为新配置',()=>publish('new'));
    if (current) button(row,'library-update','覆盖「'+current.profile.name+'」',()=>publish('update'));
}
