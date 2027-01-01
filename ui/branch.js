export function branchAction({ view, notice, blocked }) {
    if (!view.branch) return;
    let active = false;
    return async pin => {
        if (active) return;
        if (blocked()) return notice('请先完成当前操作，保存或放弃草稿后再开分支。', true);
        active = true;
        try {
            const result = await view.branch(pin);
            notice(result || '');
        } catch (error) {
            notice(error.message, true);
        } finally { active = false; }
    };
}
