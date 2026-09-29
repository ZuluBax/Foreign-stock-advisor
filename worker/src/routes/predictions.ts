// GET /api/predictions — restock predictions for EVERY empty shelf in one call, for the panel's
// "Best trips" list (Premium). Same models and per-shelf model choice as /api/item, with one
// difference: the track record behind the choice comes from the newest TRACK_SAMPLE scored
// predictions site-wide (one indexed read) instead of 400 per shelf — reading every shelf's full
// history on each call would cost too many D1 reads on the Free plan (5M/day for the account).
//
// The answer is the same for every Premium player, so it is shared for CACHE_MS per isolate.
// Worst case ≈ 288 computes/day × ~2.1k rows ≈ 0.6M reads/day.

import type { Env } from '../env';
import { HttpError } from '../lib/http';
import { authenticate } from '../auth/sessions';
import { parseRestocks } from '../collector/feeds';
import { loadState } from './stock';
import {
  DEFAULT_CONFIG,
  SUMMARY_MODELS,
  chooseModel,
  measuredConfidence,
  applyBiasShift,
  biasShiftItems,
  biasShiftMs,
  bestLandingAim,
  trackRecord,
  scoredOnRealSpells,
} from '../../../prediction-engine/src/index.ts';

const CACHE_MS = 5 * 60_000;
const TRACK_SAMPLE = 2_000;

let cache: { at: number; body: string } | null = null;

/** Test hook: forget the shared answer. */
export const resetPredictionsCache = () => {
  cache = null;
};

export async function getAllPredictions(env: Env, req: Request, now = Date.now()): Promise<Response> {
  // Premium only (checked on the server), unless predictions are open to all (Beta).
  if (env.PREDICTION_ACCESS === 'premium') {
    const user = await authenticate(env, req, now);
    if (user.subscriptionStatus !== 'premium') throw new HttpError(403, 'premium_required', 'Best-trip restock predictions are a Premium feature.');
  }
  const headers = { 'Cache-Control': 'private, no-store' };
  if (cache && now - cache.at < CACHE_MS) return new Response(cache.body, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });

  const state = await loadState(env);
  if (!state) throw new HttpError(503, 'no_data_yet', 'No stock data recorded yet. Try again in a minute.');
  const emptyKeys = Object.entries(state.shelves).filter(([, [qty]]) => qty === 0).map(([k]) => k);

  const [statsRows, scoredRows] = await env.DB.batch([
    env.DB.prepare('SELECT country, torn_item_id, restocks_json FROM shelf_stats'),
    env.DB.prepare(
      `SELECT country, torn_item_id, model, error_s, earliest_at, latest_at, actual_at, made_at FROM prediction_log
       WHERE outcome = 'scored' ORDER BY id DESC LIMIT ?`,
    ).bind(TRACK_SAMPLE),
  ]);
  const restocksByKey = new Map(
    (statsRows!.results as { country: string; torn_item_id: number; restocks_json: string }[]).map((r) => [`${r.country}:${r.torn_item_id}`, r.restocks_json]),
  );
  const scoredByKey = new Map<string, { model: string; errorS: number; earliest: number; latest: number; actual: number; madeAt: number }[]>();
  for (const r of scoredRows!.results as { country: string; torn_item_id: number; model: string; error_s: number; earliest_at: number; latest_at: number; actual_at: number; made_at: number }[]) {
    const key = `${r.country}:${r.torn_item_id}`;
    const list = scoredByKey.get(key) ?? [];
    list.push({ model: r.model, errorS: r.error_s, earliest: r.earliest_at, latest: r.latest_at, actual: r.actual_at, madeAt: r.made_at });
    scoredByKey.set(key, list);
  }

  const shiftItems = biasShiftItems(env.BIAS_SHIFT_ITEMS);
  const shelves = [];
  for (const key of emptyKeys) {
    const [country, idStr] = key.split(':');
    const restocks = parseRestocks(restocksByKey.get(key) ?? '[]');
    const scored = scoredOnRealSpells(scoredByKey.get(key) ?? [], restocks);
    const tracks = trackRecord(scored);
    const choice = chooseModel(tracks, Object.keys(SUMMARY_MODELS));
    let prediction = SUMMARY_MODELS[choice.model]!({ emptySince: state.spells[key] ?? null, restocks }, now, DEFAULT_CONFIG);
    if (!prediction) continue;
    // Same per-shelf shift as /api/item (rows are newest first here too).
    if (shiftItems.has(Number(idStr))) prediction = applyBiasShift(prediction, biasShiftMs(scored, choice.model), now);
    // Same per-shelf landing aim as /api/item. This sample spans every shelf, so a quiet shelf may have
    // too few rows here and use the +5 fallback while its item card shows a measured aim.
    const aim = bestLandingAim(scored, choice.model, restocks, (prediction as { biasShiftMs?: number }).biasShiftMs ?? 0);
    if (aim) prediction = { ...prediction, aim };
    const c = measuredConfidence(tracks.find((t) => t.model === choice.model) ?? null, prediction);
    shelves.push({ country, itemId: Number(idStr), prediction, confidence: c.confidence });
  }

  const body = JSON.stringify({ generatedAt: now, shelves });
  cache = { at: now, body };
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
}

