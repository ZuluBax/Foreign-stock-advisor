// Public, whole-site accuracy: how every prediction model has actually done, checked against real
// restocks. Shown to everyone because proof is the product's selling point; each shelf's own
// track record comes with its prediction (/api/item).

import type { Env } from '../env';
import { parseRestocks } from '../collector/feeds';
import { oddRestockTimes, trackRecord } from '../../../prediction-engine/src/index.ts';

const SAMPLE = 5_000; // newest scored predictions
const CACHE_MS = 5 * 60_000;
let cache: { at: number; body: string } | null = null; // per isolate; keeps D1 reads flat however many panels ask

// D1 reads (2026-10-16): working this out reads ~5,000 rows, and the per-isolate cache above is per
// Cloudflare server, so with many players it ran 300+ times a day (1.8M of the 5M free reads). Now a
// cron works it out every REFRESH_EVERY_MIN minutes into ONE collector_state row and the route reads that.
export const ACCURACY_ROW = 'accuracy';
export const REFRESH_EVERY_MIN = 15;
// Older than this (cron stopped, or the row was never written) = work it out live, as before.
const STALE_MS = 60 * 60_000;

export async function getAccuracy(env: Env, now = Date.now()): Promise<Response> {
  if (!cache || now - cache.at >= CACHE_MS) {
    const saved = await env.DB.prepare('SELECT state_json, updated_at FROM collector_state WHERE provider = ?')
      .bind(ACCURACY_ROW)
      .first<{ state_json: string; updated_at: number }>();
    const body = saved && now - saved.updated_at < STALE_MS ? saved.state_json : await computeAccuracy(env, now);
    cache = { at: now, body };
  }
  return new Response(cache.body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
}

/** Cron: works the accuracy out and saves it for getAccuracy. */
export async function refreshAccuracy(env: Env, now = Date.now()): Promise<void> {
  const body = await computeAccuracy(env, now);
  await env.DB.prepare(
    `INSERT INTO collector_state (provider, state_json, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (provider) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
  ).bind(ACCURACY_ROW, body, now).run();
}

async function computeAccuracy(env: Env, now: number): Promise<string> {
  type Row = { country: string; torn_item_id: number; model: string; error_s: number; earliest_at: number; latest_at: number; actual_at: number };
  const [scoredRows, statsRows] = await env.DB.batch([
    env.DB.prepare(
      `SELECT country, torn_item_id, model, error_s, earliest_at, latest_at, actual_at FROM prediction_log WHERE outcome = 'scored' ORDER BY id DESC LIMIT ?`,
    ).bind(SAMPLE),
    env.DB.prepare('SELECT country, torn_item_id, restocks_json FROM shelf_stats'),
  ]);
  // Same rule as each shelf's own record: scores against an odd restock are left out (scoredOnRealSpells).
  const odd = new Map(
    (statsRows!.results as { country: string; torn_item_id: number; restocks_json: string }[])
      .map((r) => [`${r.country}:${r.torn_item_id}`, oddRestockTimes(parseRestocks(r.restocks_json))]),
  );
  const results = (scoredRows!.results as Row[]).filter((r) => !odd.get(`${r.country}:${r.torn_item_id}`)?.has(r.actual_at));
  const models = trackRecord(results.map((r) => ({ model: r.model, errorS: r.error_s, earliest: r.earliest_at, latest: r.latest_at, actual: r.actual_at })))
    .sort((a, b) => b.within5m - a.within5m);
  return JSON.stringify({ models, baseline: 'interval-median', generatedAt: now });
}

/** Tests only. */
export function _resetAccuracyCache() {
  cache = null;
}
