// Pulls the Worker's recorded feed history out of D1 into JSONL for scripts/benchmark.ts.
//
//   node scripts/export-d1.mjs            (from the deployed database; needs `wrangler login`)
//   node scripts/export-d1.mjs --local    (from the local wrangler dev database)
//   node scripts/benchmark.ts --data data/d1
//
// feed_runs stores one row per change plus the previous value's last sighting; this turns
// that back into sightings (first + last sighting of every value) — the benchmark's input.

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// Run wrangler's JS entry with node directly. Going through a shell (npx on Windows needs
// one) splits the SQL on spaces and treats ">" as a file redirect.
const require = createRequire(new URL('../worker/package.json', import.meta.url));
const WRANGLER = join(dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js');

const where = process.argv.includes('--local') ? '--local' : '--remote';
const PAGE = 20_000;

function query(sql) {
  const out = execFileSync(process.execPath, [WRANGLER, 'd1', 'execute', 'tfsfa', where, '--json', '--command', sql], {
    cwd: 'worker',
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
  });
  return JSON.parse(out)[0].results;
}

function pageAll(table, cols) {
  const rows = [];
  for (let last = 0; ; ) {
    const page = query(`SELECT ${cols} FROM ${table} WHERE id > ${last} ORDER BY id LIMIT ${PAGE}`);
    rows.push(...page);
    if (page.length < PAGE) return rows;
    last = page.at(-1).id;
  }
}

mkdirSync('data/d1', { recursive: true });

const runs = pageAll('feed_runs', 'id, provider, country, torn_item_id, qty, price, first_seen_at, prev_last_seen_at, kind');
const prev = new Map();
const snaps = [];
for (const r of runs) {
  const key = `${r.provider}:${r.country}:${r.torn_item_id}`;
  const before = prev.get(key);
  // Rebuilt "last seen" sighting: its empty/stocked status is exact, but in lean mode qty and
  // price are copied from the previous stored row, so price analysis must skip it (derived).
  if (before && r.prev_last_seen_at && r.prev_last_seen_at > before.t) snaps.push({ ...before, t: r.prev_last_seen_at, derived: true });
  const row = { provider: r.provider, country: r.country, itemId: r.torn_item_id, qty: r.qty, price: r.price, t: r.first_seen_at, kind: r.kind };
  snaps.push(row);
  prev.set(key, row);
}
writeFileSync('data/d1/snapshots-d1.jsonl', snaps.map((s) => JSON.stringify(s)).join('\n') + '\n');

const pubs = pageAll('published_predictions', 'id, source, country, torn_item_id, as_of, predicted_at');
writeFileSync(
  'data/d1/published-d1.jsonl',
  pubs.map((p) => JSON.stringify({ source: p.source, country: p.country, itemId: p.torn_item_id, asOf: p.as_of, predicted: p.predicted_at })).join('\n') + '\n',
);
console.log(`Exported ${runs.length} runs -> ${snaps.length} sightings, ${pubs.length} published predictions to data/d1/`);
