export const style = `
.am-map {container-type:inline-size; --mpaccent:var(--brand); display:grid;gap:10px;min-width:0}
.am-map .mp-row {display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.am-map .mp-row > .mp-flex {flex:1 1 112px;min-width:0}
.am-map .mp-col {display:grid;gap:9px;align-content:start;min-width:0}
.am-map .mp-pane {padding:12px;border-radius:16px;border:1px solid var(--line);background:var(--card)}
.am-map button {padding:7px 11px;min-height:36px;font-size:13px}
.am-map button[aria-pressed=true] {background:var(--mint);color:var(--brand);border-color:var(--brand)}
.am-map .mp-head {padding:9px 12px;background:var(--mint);border-radius:14px}
.am-map .mp-head strong {display:block;overflow-wrap:anywhere;color:var(--brand)}
.am-map .mp-head small,.am-map .mp-muted {font-size:12px;line-height:1.55;color:var(--sub);overflow-wrap:anywhere}
.am-map .mp-band {padding:4px;border-radius:14px;background:var(--paper);border:1px solid var(--line);gap:3px}
.am-map .mp-band button {flex:auto;border-color:transparent;background:transparent;padding-inline:8px}
.am-map .mp-band button[aria-pressed=true] {background:var(--brand);color:var(--paper)}
.am-map .mp-toggle {display:flex;align-items:center;gap:6px;padding-block:4px;cursor:pointer}
.am-map .mp-field {display:grid;gap:4px;font-size:12px;color:var(--sub);min-width:0}
.am-map .mp-field input,.am-map .mp-field select,.am-map .mp-field textarea {font-size:14px;color:var(--ink);padding:7px 9px;min-height:37px}
.am-map .mp-field textarea {min-height:74px}
.am-map input[type=color] {width:60px;border:1px solid var(--line);border-radius:7px;background:var(--card)}
.am-map .mp-surface {position:relative;min-width:0;border-radius:17px;overflow:hidden;border:1px solid var(--line)}
.am-map canvas {display:block;width:100%;height:clamp(260px,44vh,490px);touch-action:none;cursor:grab}
.am-map canvas:active {cursor:grabbing}
.am-map canvas:focus-visible {outline-offset:-3px}
.am-map .mp-zoom {position:absolute;right:8px;bottom:8px;display:flex;gap:4px}
.am-map .mp-zoom button {box-shadow:0 2px 7px #14251e22;min-width:35px}
.am-map .mp-scale {position:absolute;left:8px;bottom:10px;font-size:11px;background:#fffef4ed;color:#32493e;border-radius:10px;padding:4px 8px;pointer-events:none}
.am-map .mp-results {display:grid;gap:4px;max-height:225px;overflow:auto}
.am-map .mp-results button {justify-content:flex-start;text-align:left}
.am-map .mp-two {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.am-map .mp-intro {padding:22px;border-radius:17px;background:linear-gradient(140deg,var(--mint),var(--card));border:1px solid var(--line)}
.am-map .mp-info {overflow-wrap:anywhere;white-space:pre-line;font-size:13px}
.am-map .mp-pair {display:grid;min-width:0;gap:12px;align-items:start;grid-template-columns:minmax(0,1fr)}
.am-map .mp-sticky {min-width:0;display:grid;gap:8px}
@container (min-width:760px) {
 .am-map .mp-pair {grid-template-columns:minmax(0,1fr) minmax(260px,32%)}
 .am-map .mp-sticky {position:sticky;top:0}
 .am-map canvas {height:clamp(360px,50vh,610px)}
}
`;
