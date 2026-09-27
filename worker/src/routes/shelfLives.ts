// GET /api/shelf-lives — for every shelf, how long stock lasted after its recent restocks, plus when
// the newest restock was. The panel's Best trips list turns this into "chance there's still stock
// when you land if you leave now" with the player's own flight time (chanceStillStocked).
//
// Free for everyone (owner decision 2026-09-27): only restock *predictions* are Premium
// (/api/predictions). The answer is the same for every player, so it is shared for CACHE_MS per
// isolate. Worst case ≈ 288 computes/day × ~210 rows ≈ 60k reads/day.

import type { Env } from '../env';
import { HttpError } from '../lib/http';
import { parseRestocks } from '../collector/feeds';
import { loadState } from './stock';
import { shelfLives, DEPLETION } from '../../../prediction-engine/src/index.ts';

const CACHE_MS = 5 * 60_000;

let cache: { at: number; body: string } | null = null;

/** Test hook: forget the shared answer. */
export const resetShelfLivesCache = () => {
  cache = null;
};

export async function getShelfLives(env: Env, now = Date.now()): Promise<Response> {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=60' };
  if (cache && now - cache.at < CACHE_MS) return new Response(cache.body, { status: 200, headers });

  const state = await loadState(env);
  if (!state) throw new HttpError(503, 'no_data_yet', 'No stock data recorded yet. Try again in a minute.');
  const { results } = await env.DB.prepare('SELECT country, torn_item_id, restocks_json FROM shelf_stats')
    .all<{ country: string; torn_item_id: number; restocks_json: string }>();

  const shelves = [];
  for (const r of results) {
    const key = `${r.country}:${r.torn_item_id}`;
    const restocks = parseRestocks(r.restocks_json);
    if (!restocks.length) continue;
    const qty = state.shelves[key]?.[0];
    // Same rules as /api/item's stats, so Best trips and the item card agree.
    const emptyNow = qty === 0 || !!state.blips?.[key];
    shelves.push({
      country: r.country,
      itemId: r.torn_item_id,
      lives: shelfLives(restocks, emptyNow ? state.spells[key] ?? null : null).slice(-DEPLETION.recent),
      lastRestockAt: restocks.at(-1)!.at,
    });
  }

  const body = JSON.stringify({ generatedAt: now, shelves });
  cache = { at: now, body };
  return new Response(body, { status: 200, headers });
}
