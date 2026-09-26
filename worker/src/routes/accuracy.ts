// Public, whole-site accuracy: how every prediction model has actually done, checked against real
// restocks. Shown to everyone (Free included) because proof is the product's selling point; the
// per-item track record stays with the Premium prediction.

import type { Env } from '../env';
import { json } from '../lib/http';
import { parseRestocks } from '../collector/feeds';
import { oddRestockTimes, trackRecord } from '../../../prediction-engine/src/index.ts';

const SAMPLE = 5_000; // newest scored predictions
const CACHE_MS = 5 * 60_000;
let cache: { at: number; body: string } | null = null; // per isolate; keeps D1 reads flat however many panels ask

export async function getAccuracy(env: Env, now = Date.now()): Promise<Response> {
  if (cache && now - cache.at < CACHE_MS) {
    return new Response(cache.body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
  }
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
  const body = JSON.stringify({ models, baseline: 'interval-median', generatedAt: now });
  cache = { at: now, body };
  return json(JSON.parse(body), 200, { 'Cache-Control': 'public, max-age=300' });
}

/** Tests only. */
export function _resetAccuracyCache() {
  cache = null;
}
