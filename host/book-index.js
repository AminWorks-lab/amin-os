// Some hosts put the world-info settings on the context, others expose
// only the module's live bindings or a synchronous getWorldInfoSettings().
// Resolve again after each read. An empty array is authoritative.
function settings(source) {
    try { return source?.getWorldInfoSettings?.(); }
    catch { return undefined; }
}

const lore = value => value?.world_info?.charLore ?? value?.charLore;
const globals = value => value?.selected_world_info ?? value?.world_info?.selected_world_info ??
    value?.world_info?.globalSelect ?? value?.globalSelect;

export function characterLore(ctx, wi) {
    return lore(wi?.world_info) ?? lore(ctx.worldInfoSettings) ?? lore(ctx.world_info) ??
        lore(settings(wi)) ?? lore(settings(ctx));
}

export function enabledWorlds(ctx, wi) {
    return wi?.selected_world_info ?? ctx.worldInfoSettings?.selected_world_info ?? ctx.selected_world_info ??
        globals(wi?.world_info) ?? globals(ctx.worldInfoSettings) ?? globals(ctx.world_info) ??
        globals(settings(wi)) ?? globals(settings(ctx));
}
