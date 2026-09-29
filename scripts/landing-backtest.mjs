// "If players land N min after our predicted restock, how often do they get stock?"
// Scores the live, logged predictions (prediction_log) against what really happened, using each
// shelf's real time-on-shelf after that restock (shelf_stats). Read-only.
//
//   node scripts/landing-backtest.mjs            all shelves
//   node scripts/landing-backtest.mjs 206        one Torn item id (206 = Xanax)
//
// Used to pick LANDING_WINDOW.aimMin in prediction-engine/src/flight.ts (2026-09-24: +1 got stock
// 46%, +3 55%, +4 58% on 252 predictions). Re-run once there are weeks of data.

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { bestLandingAim } from '../prediction-engine/src/accuracy.ts';
import { LANDING_WINDOW } from '../prediction-engine/src/flight.ts';

const onlyItem = process.argv[2] ?? null;
const MIN_LEAD_MIN = 20; // only predictions made early enough to fly on
const MODEL = 'empty-conditional';

const require = createRequire(new URL('../worker/package.json', import.meta.url));
const WRANGLER = join(dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js');
function query(sql) {
  // cwd=worker so wrangler picks up account_id from wrangler.jsonc (two accounts share this login).
  const out = execFileSync(process.execPath, [WRANGLER, 'd1', 'execute', 'tfsfa', '--remote', '--json', '--command', sql], { cwd: 'worker', encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 }); // all-shelf answers run past the 1 MB default
  return JSON.parse(out)[0].results;
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Minutes the stock lasted after each restock = gap to the next restock minus the empty spell before it.
const stockLife = new Map();
const restocksByShelf = new Map();
for (const r of query('SELECT country, torn_item_id, restocks_json FROM shelf_stats')) {
  const list = JSON.parse(r.restocks_json); // [restockAt, emptyMsBefore | null]
  restocksByShelf.set(`${r.country}:${r.torn_item_id}`, list.map(([at, emptyMs]) => ({ at, emptyMs: emptyMs ?? null })));
  const life = new Map();
  for (let j = 0; j + 1 < list.length; j++) {
    if (list[j + 1][1] != null) life.set(Math.round(list[j][0]), (list[j + 1][0] - list[j][0] - list[j + 1][1]) / 60_000);
  }
  stockLife.set(`${r.country}:${r.torn_item_id}`, life);
}

const preds = query(
  `SELECT country, torn_item_id, made_at, optimal_at, actual_at FROM prediction_log WHERE outcome = 'scored' AND model = '${MODEL}'` +
    (onlyItem ? ` AND torn_item_id = ${Number(onlyItem)}` : ''),
);

// Per-shelf aim, walk-forward (2026-09-29): each guess gets the aim bestLandingAim would have picked
// from that shelf's guesses already scored when it was made (else the fallback), so no hindsight flatters it.
const rowsByShelf = new Map();
for (const p of [...preds].sort((a, b) => a.actual_at - b.actual_at)) {
  const k = `${p.country}:${p.torn_item_id}`;
  (rowsByShelf.get(k) ?? rowsByShelf.set(k, []).get(k)).push({
    model: MODEL, errorS: Math.round((p.actual_at - p.optimal_at) / 1000), earliest: 0, latest: 0, actual: p.actual_at, madeAt: p.made_at,
  });
}
const aimFor = (p) => {
  const k = `${p.country}:${p.torn_item_id}`;
  const known = (rowsByShelf.get(k) ?? []).filter((r) => r.actual < p.made_at);
  return bestLandingAim(known, MODEL, restocksByShelf.get(k) ?? [])?.minutes ?? LANDING_WINDOW.aimMin; // same fallback as the live app
};

const table = {};
for (const land of [1, 2, 3, 4, 5, 6, 8, 'per-shelf aim']) {
  const o = { n: 0, got: 0, waited: 0, soldOut: 0 };
  for (const p of preds) {
    const life = stockLife.get(`${p.country}:${p.torn_item_id}`)?.get(Math.round(p.actual_at));
    if (life == null || p.optimal_at - p.made_at < MIN_LEAD_MIN * 60_000) continue;
    const late = (p.actual_at - p.optimal_at) / 60_000; // + = restock came after the predicted time
    const landAt = land === 'per-shelf aim' ? aimFor(p) : land;
    o.n++;
    if (landAt < late) o.waited++;
    else if (landAt <= late + life - 1) o.got++;
    else o.soldOut++;
  }
  const pct = (x) => (o.n ? `${Math.round((100 * x) / o.n)}%` : '–');
  table[typeof land === 'number' ? `land +${land} min` : land] = { predictions: o.n, 'got stock': pct(o.got), 'waited abroad': pct(o.waited), 'sold out': pct(o.soldOut) };
}
console.log(onlyItem ? `Torn item ${onlyItem}` : 'All shelves', `· ${MODEL} · made ${MIN_LEAD_MIN}+ min ahead`);
console.table(table);
console.log('Typical time on shelf after a restock:', median([...stockLife.values()].flatMap((m) => [...m.values()])).toFixed(0), 'min');
