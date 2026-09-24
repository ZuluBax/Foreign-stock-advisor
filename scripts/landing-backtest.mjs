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

const onlyItem = process.argv[2] ?? null;
const MIN_LEAD_MIN = 20; // only predictions made early enough to fly on
const MODEL = 'empty-conditional';

const require = createRequire(new URL('../worker/package.json', import.meta.url));
const WRANGLER = join(dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js');
function query(sql) {
  // cwd=worker so wrangler picks up account_id from wrangler.jsonc (two accounts share this login).
  const out = execFileSync(process.execPath, [WRANGLER, 'd1', 'execute', 'tfsfa', '--remote', '--json', '--command', sql], { cwd: 'worker', encoding: 'utf8' });
  return JSON.parse(out)[0].results;
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Minutes the stock lasted after each restock = gap to the next restock minus the empty spell before it.
const stockLife = new Map();
for (const r of query('SELECT country, torn_item_id, restocks_json FROM shelf_stats')) {
  const list = JSON.parse(r.restocks_json); // [restockAt, emptyMsBefore | null]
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

const table = {};
for (const land of [1, 2, 3, 4, 6, 8]) {
  const o = { n: 0, got: 0, waited: 0, soldOut: 0 };
  for (const p of preds) {
    const life = stockLife.get(`${p.country}:${p.torn_item_id}`)?.get(Math.round(p.actual_at));
    if (life == null || p.optimal_at - p.made_at < MIN_LEAD_MIN * 60_000) continue;
    const late = (p.actual_at - p.optimal_at) / 60_000; // + = restock came after the predicted time
    o.n++;
    if (land < late) o.waited++;
    else if (land <= late + life - 1) o.got++;
    else o.soldOut++;
  }
  const pct = (x) => (o.n ? `${Math.round((100 * x) / o.n)}%` : '–');
  table[`land +${land} min`] = { predictions: o.n, 'got stock': pct(o.got), 'waited abroad': pct(o.waited), 'sold out': pct(o.soldOut) };
}
console.log(onlyItem ? `Torn item ${onlyItem}` : 'All shelves', `· ${MODEL} · made ${MIN_LEAD_MIN}+ min ahead`);
console.table(table);
console.log('Typical time on shelf after a restock:', median([...stockLife.values()].flatMap((m) => [...m.values()])).toFixed(0), 'min');
