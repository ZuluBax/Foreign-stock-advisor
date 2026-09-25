// ONE-OFF (2026-09-25): removes "blips" the recorder saved as restocks before it learned to ignore
// them (see BLIP in prediction-engine/src/events.ts), and seeds the recorder's memory of each
// shelf's usual restock size so the new rule works straight away instead of after 3 restocks.
//
//   node scripts/cleanup-blips.mjs            # dry run: prints what it would change
//   node scripts/cleanup-blips.mjs --write    # also writes data/blip-cleanup-<date>/cleanup.sql + backups
//   node scripts/d1-run-sql.mjs data/blip-cleanup-<date>/cleanup.sql
//
// For every blip found in shelf_stats:
//   - the entry is removed, and the next real restock's empty time is measured from the spell the
//     blip interrupted (null if that start is unknown);
//   - predictions scored against the blip are re-scored against that next real restock, or reopened
//     (the live recorder scores them) if the shelf hasn't restocked since;
//   - if the shelf is still in the spell the blip interrupted, the recorder's spell start is restored.
// The state update bumps updated_at, so a cron run that read the state before it can't save over it.

import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { BLIP, DEFAULT_CONFIG, isBlip, rememberRestockQty } from '../prediction-engine/src/index.ts';

const require = createRequire(new URL('../worker/package.json', import.meta.url));
const WRANGLER = join(dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js');
const query = (sql) =>
  JSON.parse(execFileSync(process.execPath, [WRANGLER, 'd1', 'execute', 'tfsfa', '--remote', '--json', '--command', sql], { cwd: 'worker', maxBuffer: 1 << 28 }).toString())[0].results;

const write = process.argv.includes('--write');
const runs = query(`SELECT country, torn_item_id AS item, qty, first_seen_at AS t, prev_last_seen_at AS prev FROM feed_runs WHERE provider = 'yata' AND kind = 'change' ORDER BY country, torn_item_id, first_seen_at`);
const stats = query('SELECT country, torn_item_id AS item, restocks_json FROM shelf_stats');
const [stateRow] = query(`SELECT state_json, updated_at FROM collector_state WHERE provider = 'yata'`);
const state = JSON.parse(stateRow.state_json);

// Same rules as the live recorder: judge each empty->stocked change against earlier real restocks.
const byShelf = new Map();
for (const r of runs) {
  const key = `${r.country}:${r.item}`;
  if (!byShelf.has(key)) byShelf.set(key, []);
  byShelf.get(key).push(r);
}
const blipAts = new Map(); // key -> Set of restock `at` values that were blips
const restockQtys = {};
for (const [key, list] of byShelf) {
  let qtys = [];
  for (const r of list) {
    if (r.qty === 0 || r.prev === null) continue;
    const gap = r.t - r.prev;
    const at = r.prev + Math.round(gap / 2);
    if (gap <= DEFAULT_CONFIG.maxGapMs && isBlip(r.qty, qtys)) {
      if (!blipAts.has(key)) blipAts.set(key, new Set());
      blipAts.get(key).add(at);
    } else qtys = rememberRestockQty(qtys, r.qty);
  }
  if (qtys.length) restockQtys[key] = qtys;
}

const sql = [];
const scoreFixes = [];
const spellFixes = {};
let removed = 0;
for (const s of stats) {
  const key = `${s.country}:${s.item}`;
  const blips = blipAts.get(key);
  const list = JSON.parse(s.restocks_json);
  if (!blips || !list.some(([at]) => blips.has(at))) continue;
  const out = [];
  let carriedStart; // spell start carried over a blip (null = unknown, undefined = no blip pending)
  const pendingBlips = [];
  for (const [at, emptyMs] of list) {
    const start = emptyMs === null ? null : at - emptyMs;
    if (blips.has(at)) {
      removed++;
      if (carriedStart === undefined) carriedStart = start;
      pendingBlips.push(at);
      continue;
    }
    if (carriedStart !== undefined) {
      const fixedEmpty = carriedStart === null ? null : at - carriedStart;
      out.push([at, fixedEmpty]);
      for (const b of pendingBlips) scoreFixes.push({ s, blipAt: b, realAt: at });
      carriedStart = undefined;
      pendingBlips.length = 0;
    } else out.push([at, emptyMs]);
  }
  // Blips after the last real restock: the spell they interrupted may still be open.
  for (const b of pendingBlips) scoreFixes.push({ s, blipAt: b, realAt: null });
  if (pendingBlips.length && carriedStart != null && state.shelves[key]?.[0] === 0 && state.spells?.[key] !== undefined) {
    spellFixes[key] = carriedStart;
  }
  console.log(`${key}: ${list.length - out.length} blip(s) removed`);
  sql.push(`UPDATE shelf_stats SET restocks_json = '${JSON.stringify(out)}' WHERE country = '${s.country}' AND torn_item_id = ${Number(s.item)};`);
}
for (const f of scoreFixes) {
  const where = `country = '${f.s.country}' AND torn_item_id = ${Number(f.s.item)} AND outcome = 'scored' AND actual_at = ${f.blipAt}`;
  sql.push(
    f.realAt === null
      ? `UPDATE prediction_log SET outcome = 'open', actual_at = NULL, error_s = NULL, resolved_at = NULL WHERE ${where};`
      : `UPDATE prediction_log SET actual_at = ${f.realAt}, error_s = CAST((${f.realAt} - optimal_at) / 1000 AS INTEGER) WHERE ${where};`,
  );
}
// Seed the recorder's memory; restore interrupted spell starts. Bumping updated_at makes a racing
// cron run's save fail (it checks updated_at is unchanged), so this edit can't be overwritten.
let patch = `json_set(state_json, '$.restockQtys', json('${JSON.stringify(restockQtys)}'), '$.blips', json('{}'))`;
for (const [key, start] of Object.entries(spellFixes)) patch = `json_set(${patch}, '$.spells."${key}"', ${start})`;
sql.push(`UPDATE collector_state SET state_json = ${patch}, updated_at = updated_at + 1 WHERE provider = 'yata';`);

const affectedPreds = scoreFixes.length
  ? query(`SELECT COUNT(*) AS n FROM prediction_log WHERE outcome = 'scored' AND (${scoreFixes.map((f) => `(country = '${f.s.country}' AND torn_item_id = ${Number(f.s.item)} AND actual_at = ${f.blipAt})`).join(' OR ')})`)[0].n
  : 0;
console.log(`\nBlips judged in history: ${[...blipAts.values()].reduce((n, s) => n + s.size, 0)} (rule: < ${BLIP.fraction * 100}% of the shelf's usual size, after ${BLIP.minSamples} restocks)`);
console.log(`shelf_stats entries removed: ${removed} on ${sql.length - scoreFixes.length - 1} shelves`);
console.log(`predictions re-scored or reopened: ${affectedPreds}`);
console.log(`open spells restored: ${JSON.stringify(Object.fromEntries(Object.entries(spellFixes).map(([k, v]) => [k, new Date(v).toISOString()])))}`);
console.log(`shelves with a known restock size: ${Object.keys(restockQtys).length}`);

if (write) {
  const dir = `data/blip-cleanup-${new Date().toISOString().slice(0, 10)}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/shelf_stats_before.json`, JSON.stringify(stats));
  writeFileSync(`${dir}/collector_state_before.json`, JSON.stringify(stateRow));
  if (scoreFixes.length) {
    const rows = query(`SELECT * FROM prediction_log WHERE outcome = 'scored' AND (${scoreFixes.map((f) => `(country = '${f.s.country}' AND torn_item_id = ${Number(f.s.item)} AND actual_at = ${f.blipAt})`).join(' OR ')})`);
    writeFileSync(`${dir}/prediction_log_before.json`, JSON.stringify(rows));
  }
  writeFileSync(`${dir}/cleanup.sql`, sql.join('\n') + '\n');
  console.log(`\nWrote ${dir}/cleanup.sql (${sql.length} statements) and backups.`);
}
