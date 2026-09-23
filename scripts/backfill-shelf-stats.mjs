// ONE-OFF: seeds shelf_stats (and the recorder's open empty spells) from history recorded before
// migration 0004, so live scoring doesn't start from zero. Safe to re-run: existing shelf_stats
// rows are left alone (ON CONFLICT DO NOTHING), and spells are only added, never overwritten.
//
//   node scripts/export-d1.mjs              # fresh copy of history into data/d1/
//   node scripts/backfill-shelf-stats.mjs   # writes data/d1/backfill.sql
//   (cd worker && npx wrangler d1 execute tfsfa --remote --file ../data/d1/backfill.sql)

import { readFileSync, writeFileSync } from 'node:fs';
import { DEFAULT_CONFIG, summarize } from '../prediction-engine/src/index.ts';

const MAX_RESTOCKS_KEPT = 50; // must match worker/src/collector/feeds.ts
const rows = readFileSync('data/d1/snapshots-d1.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.provider === 'yata');
const now = Date.now();

const byShelf = new Map();
for (const r of rows) byShelf.set(`${r.country}:${r.itemId}`, [...(byShelf.get(`${r.country}:${r.itemId}`) ?? []), { t: r.t, qty: r.qty }]);

const sqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;
const stmts = [];
const spells = {};
let shelvesWithHistory = 0;
for (const [key, snaps] of byShelf) {
  const [country, item] = key.split(':');
  if (!/^[a-z]{3}$/.test(country) || !/^\d+$/.test(item)) continue;
  const s = summarize(snaps, now, DEFAULT_CONFIG);
  if (s.emptySince !== null) spells[key] = s.emptySince;
  if (!s.restocks.length) continue;
  shelvesWithHistory++;
  const list = s.restocks.slice(-MAX_RESTOCKS_KEPT).map((r) => [r.at, r.emptyMs]);
  stmts.push(
    `INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES (${sqlStr(country)}, ${Number(item)}, ${sqlStr(JSON.stringify(list))}, ${now}) ON CONFLICT (country, torn_item_id) DO NOTHING;`,
  );
}
// Add open spells the live recorder doesn't already know. json_patch(ours, live) applies the live
// values on top, so anything the recorder already tracks wins over the backfill.
stmts.push(
  `UPDATE collector_state SET state_json = json_set(state_json, '$.spells', json_patch(${sqlStr(JSON.stringify(spells))}, COALESCE(json_extract(state_json, '$.spells'), '{}'))) WHERE provider = 'yata';`,
);
writeFileSync('data/d1/backfill.sql', stmts.join('\n') + '\n');
console.log(`Backfill: ${shelvesWithHistory} shelves with restock history, ${Object.keys(spells).length} open empty spells -> data/d1/backfill.sql`);
