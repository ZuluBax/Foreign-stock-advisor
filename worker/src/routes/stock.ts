// Read-only data for the userscript: what's on every shelf now, and per-item detail
// (price estimate + restock prediction). Built from the lean recorder's data.

import type { Env } from '../env';
import { HttpError, json } from '../lib/http';
import { emptyState, type CollectorState } from '../collector/feeds';
import { authenticate } from '../auth/sessions';
import {
  DEFAULT_CONFIG,
  describe as describeStats,
  detectEvents,
  emptyConditional,
  estimatePrice,
  runsToSnapshots,
  type FeedRunRow,
} from '../../../prediction-engine/src/index.ts';

const STOCK_SOURCE = 'yata';
const STALE_AFTER_MS = 15 * 60_000;
const HISTORY_DAYS = 30;
const MAX_HISTORY_ROWS = 10_000;
const COUNTRY_RE = /^[a-z]{3}$/;

async function loadState(env: Env): Promise<CollectorState | null> {
  const row = await env.DB.prepare('SELECT state_json FROM collector_state WHERE provider = ?').bind(STOCK_SOURCE).first<{ state_json: string }>();
  if (!row) return null;
  try {
    return { ...emptyState(), ...JSON.parse(row.state_json) };
  } catch {
    return null;
  }
}

function noData(): never {
  throw new HttpError(503, 'no_data_yet', 'No stock data recorded yet. Try again in a minute.');
}

/** GET /api/stock[?country=jap] */
export async function getStock(env: Env, url: URL, now = Date.now()): Promise<Response> {
  const only = url.searchParams.get('country');
  if (only !== null && !COUNTRY_RE.test(only)) throw new HttpError(400, 'bad_country', 'country must be a 3-letter code like "jap".');
  const state = await loadState(env);
  if (!state) noData();

  const byCountry = new Map<string, { id: number; name: string; qty: number; price: number }[]>();
  for (const [key, [qty, price]] of Object.entries(state.shelves)) {
    const [country, idStr] = key.split(':');
    if (!country || (only && country !== only)) continue;
    const id = Number(idStr);
    byCountry.set(country, [...(byCountry.get(country) ?? []), { id, name: state.names[id] ?? `Item ${id}`, qty, price }]);
  }
  const countries = [...byCountry].map(([id, items]) => {
    const updatedAt = state.countries[id] ?? null;
    return {
      id,
      updatedAt,
      stale: updatedAt === null || now - updatedAt > STALE_AFTER_MS,
      items: items.sort((a, b) => a.name.localeCompare(b.name)),
    };
  });
  if (only && countries.length === 0) throw new HttpError(404, 'unknown_country', 'No data for that country.');
  return json({ source: STOCK_SOURCE, generatedAt: now, countries }, 200, { 'Cache-Control': 'public, max-age=60' });
}

/** GET /api/item?country=jap&item=206 */
export async function getItem(env: Env, req: Request, url: URL, now = Date.now()): Promise<Response> {
  const country = url.searchParams.get('country') ?? '';
  const itemId = Number(url.searchParams.get('item'));
  if (!COUNTRY_RE.test(country)) throw new HttpError(400, 'bad_country', 'country must be a 3-letter code like "jap".');
  if (!Number.isInteger(itemId) || itemId <= 0) throw new HttpError(400, 'bad_item', 'item must be a Torn item id.');

  const state = await loadState(env);
  if (!state) noData();
  const key = `${country}:${itemId}`;
  const shelf = state.shelves[key];
  if (!shelf) throw new HttpError(404, 'unknown_item', 'That item is not sold in that country (or has not been seen yet).');

  const { results } = await env.DB.prepare(
    `SELECT provider, qty, price, first_seen_at, prev_last_seen_at, kind FROM feed_runs
     WHERE country = ? AND torn_item_id = ? AND first_seen_at >= ? AND provider = ?
     ORDER BY first_seen_at LIMIT ?`,
  )
    .bind(country, itemId, now - HISTORY_DAYS * 86_400_000, STOCK_SOURCE, MAX_HISTORY_ROWS)
    .all<FeedRunRow>();

  const snapshots = runsToSnapshots(results);
  // Lean mode only stores changes, so the freshest sighting lives in the recorder's state.
  const seenAt = state.countries[country];
  if (seenAt && seenAt > (snapshots.at(-1)?.t ?? 0)) snapshots.push({ t: seenAt, qty: shelf[0], price: shelf[1], provider: STOCK_SOURCE });

  const events = detectEvents(snapshots, DEFAULT_CONFIG).restocks.filter((r) => r.status !== 'UNCONFIRMED');
  const emptyMins = events.filter((r) => Number.isFinite(r.soldOutAt)).map((r) => (r.at - r.soldOutAt) / 60_000);
  const stats = describeStats(emptyMins);
  const priceEst = estimatePrice(
    snapshots.filter((s) => s.price !== undefined && !('derived' in s && s.derived)).map((s) => ({ t: s.t, price: s.price! })),
    now,
  );

  // Predictions are Beta and open to everyone until PREDICTION_ACCESS=premium.
  let prediction = null;
  let premiumRequired = false;
  if (env.PREDICTION_ACCESS === 'premium') {
    const user = req.headers.has('Authorization') ? await authenticate(env, req, now).catch(() => null) : null;
    premiumRequired = user?.subscriptionStatus !== 'premium';
  }
  if (!premiumRequired) prediction = emptyConditional({ snapshots, asOf: now, cfg: DEFAULT_CONFIG });

  return json(
    {
      country,
      item: { id: itemId, name: state.names[itemId] ?? `Item ${itemId}` },
      current: seenAt ? { qty: shelf[0], price: shelf[1], seenAt, stale: now - seenAt > STALE_AFTER_MS } : null,
      price: priceEst,
      prediction,
      premiumRequired,
      beta: true,
      stats: {
        restocksSeen: events.length,
        lastRestockAt: events.at(-1)?.at ?? null,
        medianEmptyMinutes: Number.isFinite(stats.median) ? Math.round(stats.median) : null,
        historyDays: HISTORY_DAYS,
      },
      generatedAt: now,
    },
    200,
    // Per-user answers must not be shared by a cache.
    { 'Cache-Control': env.PREDICTION_ACCESS === 'premium' ? 'private, no-store' : 'public, max-age=60' },
  );
}
