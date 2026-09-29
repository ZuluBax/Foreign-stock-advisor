// Scoped inside a shadow root, so Torn's CSS can't leak in and ours can't leak out.
export const PANEL_CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.root {
  --bg: #16181d; --bg-2: #1f232b; --line: #2d323c; --text: #e7e9ee; --muted: #9aa3b2;
  --accent: #5b9dff; --ok: #3ecf8e; --warn: #f5b454; --bad: #ff6b6b;
  font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  color: var(--text);
}
/* Resizable both ways (drag the bottom-right corner). A flex column so the body fills whatever
   height the player picks; never taller than the screen. */
.panel {
  position: fixed; z-index: 2147483000; min-width: 260px; max-width: 520px;
  min-height: 90px; max-height: calc(100vh - 16px);
  display: flex; flex-direction: column;
  background: var(--bg); border: 1px solid var(--line); border-radius: 10px;
  box-shadow: 0 10px 30px rgba(0,0,0,.45); overflow: hidden; resize: both;
}
.panel.min { resize: horizontal; min-height: 0; }
.head {
  display: flex; align-items: center; gap: 6px; padding: 8px 10px;
  background: var(--bg-2); cursor: move; user-select: none; touch-action: none;
}
.title { font-weight: 700; font-size: 12px; letter-spacing: .06em; flex: 1; }
.badge { font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 999px; background: var(--warn); color: #1a1300; }
.icon-btn {
  all: unset; cursor: pointer; width: 22px; height: 22px; display: grid; place-items: center;
  border-radius: 6px; color: var(--muted);
}
.icon-btn:hover, .icon-btn:focus-visible { background: var(--line); color: var(--text); outline: none; }
.icon-btn.on { background: var(--line); color: var(--text); }
.settings-head { align-items: center; justify-content: space-between; }
/* Takes the panel's remaining height and scrolls inside, so nothing runs off the bottom. */
/* scrollbar-gutter keeps room for the scrollbar so it never pushes numbers off the right edge
   (seen in testing: a shortened panel clipped "$31,626" and grew a sideways scrollbar). */
.body {
  padding: 10px 12px 12px; display: grid; gap: 10px; align-content: start;
  flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-gutter: stable;
}
.head { flex: 0 0 auto; }
.row { display: flex; gap: 6px; }
.locked-dest { flex: 1; align-self: center; font-weight: 600; }
select, input {
  flex: 1; min-width: 0; background: var(--bg-2); color: var(--text); border: 1px solid var(--line);
  border-radius: 6px; padding: 5px 6px; font: inherit;
}
select:focus-visible, input:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.headline { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.headline .item { font-size: 16px; font-weight: 700; }
.headline .dest { color: var(--muted); }
/* minmax(0, 1fr) + wrapping (at spaces, so "−$51,976" stays whole): a long value ("Enter how many you carry") wraps instead of widening the
   column past the panel edge (seen: right-hand numbers clipped once the scrollbar took its space). */
dl { margin: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 12px; }
dt { color: var(--muted); }
dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; min-width: 0; overflow-wrap: break-word; }
.status { padding: 6px 8px; border-radius: 6px; background: var(--bg-2); font-weight: 600; }
.status.out { color: var(--bad); } .status.in { color: var(--ok); } .status.unknown { color: var(--muted); }
details { border-top: 1px solid var(--line); padding-top: 8px; }
summary { cursor: pointer; color: var(--muted); }
.premium ul { margin: 6px 0 0; padding-left: 18px; color: var(--muted); }
.btn {
  all: unset; cursor: pointer; text-align: center; padding: 6px 10px; border-radius: 6px;
  background: var(--accent); color: #fff; font-weight: 600;
}
.btn.secondary { background: var(--line); color: var(--text); }
.small { font-size: 11px; color: var(--muted); }
.error { color: var(--bad); }
table.tos { width: 100%; border-collapse: collapse; font-size: 11px; margin-top: 6px; }
table.tos td { border-top: 1px solid var(--line); padding: 3px 4px; vertical-align: top; }
table.tos td:first-child { color: var(--muted); white-space: nowrap; }
.launcher {
  position: fixed; z-index: 2147483000; right: 16px; bottom: 16px; width: 40px; height: 40px;
  border-radius: 50%; background: var(--bg); border: 1px solid var(--line); color: var(--text);
  box-shadow: 0 6px 18px rgba(0,0,0,.4); cursor: pointer; font-size: 18px;
}
.meta { font-size: 11px; color: var(--muted); }
.warn { color: var(--warn); }
.pad { padding: 6px 2px; }
.chips { display: flex; gap: 4px; margin: 6px 0; }
.chips.cats { flex-wrap: wrap; margin-top: 0; }
.chip {
  all: unset; cursor: pointer; font-size: 11px; padding: 2px 8px; border-radius: 999px;
  border: 1px solid var(--line); color: var(--muted);
}
.chip.on { background: var(--accent); border-color: var(--accent); color: #fff; }
.chip:focus-visible, .item-row:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
/* The player can drag the list's bottom-right corner to make it taller or shorter (saved in prefs). */
.list { height: 210px; min-height: 80px; resize: vertical; overflow-y: auto; border: 1px solid var(--line); border-radius: 6px; }
.item-row {
  all: unset; box-sizing: border-box; cursor: pointer; width: 100%;
  display: grid; grid-template-columns: 1fr auto auto; gap: 8px; padding: 4px 8px;
  border-bottom: 1px solid var(--line); font-variant-numeric: tabular-nums;
}
.item-row:last-child { border-bottom: 0; }
.item-row:hover { background: var(--bg-2); }
.item-row.selected { background: rgba(91,157,255,.18); }
/* 💰 the most profitable item in stock right now: a green edge that still shows when selected. */
.item-row.best-now { box-shadow: inset 3px 0 0 var(--ok); }
.item-row .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.item-row .qty { text-align: right; min-width: 64px; }
.item-row.empty .qty { color: var(--bad); font-size: 11px; }
.item-row .price { text-align: right; min-width: 80px; color: var(--muted); }
.detail { display: grid; gap: 6px; border-top: 1px solid var(--line); padding-top: 8px; }
.section-title { font-weight: 700; display: flex; gap: 6px; align-items: center; }
.badge.beta { background: var(--accent); color: #fff; }
.status.wait { color: var(--warn); } .status.go { color: var(--ok); }
.status.late { color: var(--bad); } .status.low { color: var(--muted); }
.premium-list { margin: 2px 0 0; padding-left: 18px; }
.tester { margin-top: 6px; align-items: center; }
.chip[disabled] { opacity: .5; cursor: progress; }
.flag { display: inline-block; vertical-align: -3px; }
.flag-slot { display: grid; place-items: center; width: 22px; }
.admin { display: grid; gap: 4px; margin: 6px 0; overflow-x: auto; }
.admin table.tos td { white-space: nowrap; }
.watch {
  all: unset; cursor: pointer; margin-left: auto; font-size: 11px; padding: 2px 8px; border-radius: 999px;
  border: 1px solid var(--line); color: var(--muted); white-space: nowrap;
}
.watch.on { border-color: var(--warn); color: var(--warn); }
.watch:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.star { color: var(--warn); }
.trips { margin: 6px 0; padding-left: 16px; display: grid; gap: 3px; }
.item-row .price.gain { color: var(--ok); } .item-row .price.loss { color: var(--bad); }
.chip.sort { margin-left: auto; }
.carry { align-items: center; justify-content: space-between; }
.carry .fee-pick { flex: 0 0 auto; }
.carry input { flex: 0 0 72px; text-align: right; }
.accuracy-line { color: var(--text); }
.credit { border-top: 1px solid var(--line); padding-top: 6px; }
.pay { display: grid; gap: 4px; margin-top: 8px; padding: 8px; border: 1px solid var(--line); border-radius: 6px; }
.pay a { color: var(--accent); }
.pay-price { font-weight: 700; color: var(--warn); }
.pay-deal { font-weight: 700; color: var(--accent); }
.recorder-down { font-size: 12px; font-weight: 700; color: var(--bad); border: 1px solid var(--bad); border-radius: 6px; padding: 6px 8px; }
.best { display: grid; gap: 6px; }
.best-row {
  all: unset; box-sizing: border-box; cursor: pointer; display: grid; gap: 2px; padding: 6px 8px;
  border: 1px solid var(--line); border-radius: 6px;
}
.best-row:hover { background: var(--bg-2); }
.best-row:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.best-top { display: flex; gap: 6px; align-items: center; }
.best-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rank { color: var(--muted); min-width: 16px; }
.gain { color: var(--ok); }
.best-btn { width: 100%; box-sizing: border-box; }
.later { display: grid; gap: 2px; margin-top: 6px; padding: 6px 8px; border-left: 3px solid var(--warn); background: var(--bg-2); border-radius: 4px; }
.in-air { display: grid; gap: 2px; margin-bottom: 6px; padding: 6px 8px; border-left: 3px solid var(--accent); background: var(--bg-2); border-radius: 4px; }
.in-air.ok { border-left-color: var(--ok); } .in-air.early { border-left-color: var(--warn); } .in-air.late { border-left-color: var(--bad); }
.share-trips { align-items: flex-start; gap: 6px; }
.later.open { border-left-color: var(--ok); }
.promo { margin: 4px 0; padding: 6px 8px; border-left: 3px solid var(--accent); background: var(--bg-2); border-radius: 4px; font-size: 12px; }
.rare { color: var(--bad); font-weight: 600; }
.chance { margin-top: 4px; } .chance-ok strong { color: var(--ok); } .chance-mid strong { color: var(--warn); } .chance-bad strong { color: var(--bad); }
.fly-now { color: var(--ok); }
.hidden { display: none !important; }
@media (prefers-reduced-motion: no-preference) { .panel { transition: box-shadow .15s; } }
`;
