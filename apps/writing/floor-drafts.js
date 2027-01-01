// The SDK already scopes scratch to this app installation in this chat.
// Never guess a match to an older [index, swipe, date] tuple.
export function floorSlot(scratch, floor, identity, editing) {
    if (!Number.isSafeInteger(floor?.index) || floor.index < 0)
        throw Error('无法确定草稿所属楼层，请重新打开。');
    const drafts = scratch.floorDrafts ??= new Map();
    const index = floor.index;
    let key, temporary = false;
    if (typeof identity?.key === 'string' && identity.key) {
        key = JSON.stringify([index, 'branch', identity.key, 1]);
    } else if (!floor.draftIdentity && floor.candidateId != null && floor.messageId != null) {
        // Older embedders provide only labels. Include visible text and any
        // revision supplied by the embedding host to distinguish rewrites.
        key = JSON.stringify([index, 'compat', floor.candidateId, floor.messageId, floor.revision, floor.text]);
    } else {
        temporary = true;
        let n = 0;
        do { key = JSON.stringify([index, 'unbound', ++n, 1]); }
        while (drafts.has(key) || editing.has(key));
    }
    if (editing.has(key)) throw Error('这个候选已有打开的写作窗口，请在原窗口继续。');
    return { drafts, key, temporary };
}

// A changed, ambiguous or removed candidate must not surface a previous
// draft in another floor. Allow intentional recovery from the desktop only.
export function recoveryPanel(parent,{add,button,replaceDraft},ctx,editing) {
    const box = add(parent,'details','stack','','floor-recovery');
    add(box,'summary','','找回本聊天未保存的楼层草稿');
    add(box,'small','muted','包括旧候选和无法确认来源的暂存。载入只复制正文，不会替换设置、移除原稿或发送消息。');
    const list = add(box,'div','stack');
    function render() {
        list.replaceChildren();
        const drafts = ctx.scratch.floorDrafts;
        if (!drafts?.size) { add(list,'small','muted','当前没有楼层暂存。'); return; }
        let i = 0;
        for (const [key,entry] of drafts) {
            let index;
            try { [index] = JSON.parse(key); } catch { /* unrecognized older key */ }
            const n = ++i;
            const row = add(list,'div','panel stack');
            const title = (Number.isSafeInteger(index) ? '第 ' + (index+1) + ' 楼' : '旧稿') + ' · 暂存 ' + n;
            add(row,'strong','',title + ' · ' + entry.text.length + ' 字符');
            if (editing.has(key)) { add(row,'small','muted','窗口仍在编辑，关闭后刷新列表。'); continue; }
            const check = () => {
                if (drafts.get(key) !== entry || editing.has(key)) throw Error('这份暂存已变化，请刷新列表。');
            };
            const actions = add(row,'div','row');
            button(actions,'查看正文','recover-preview-'+n,()=>{
                check();
                content.hidden = !content.hidden;
                content.textContent = content.hidden ? '' : entry.text || '仅有设置修改';
            });
            if (entry.text) button(actions,'载入正文','recover-load-'+n,()=>{
                check();
                replaceDraft(entry.text);
            });
            button(actions,'放弃这份暂存','recover-discard-'+n,()=>{
                check();
                if (!parent.ownerDocument.defaultView.confirm('放弃「'+title+'」的未存正文和设置？')) return;
                check();
                drafts.delete(key);
                render();
            },'quiet');
            const content = add(row,'div','muted');
            content.style.whiteSpace = 'pre-wrap';
            content.style.overflowWrap = 'anywhere';
            content.hidden = true;
        }
    }
    button(box,'刷新列表','recover-refresh',render,'quiet');
    box.ontoggle = () => { if (box.open) render(); else list.replaceChildren(); };
}
