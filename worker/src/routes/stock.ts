// Read-only data for the userscript: what's on every shelf now, and per-item detail
// (price estimate + restock prediction). Built from the lean recorder's data.

import type { Env } from '../env';
import { HttpError, json } from '../lib/http';
import { emptyState, parseRestocks, type CollectorState } from '../collector/feeds';
import { MARKET_ROW, marketPriceFor, type MarketState } from '../collector/market';
import { HEALTH_ROW } from '../collector/health';
import { authenticate, freePremiumUntil } from '../auth/sessions';
import {
  DEFAULT_CONFIG,
  estimatePrice,
  median,
  SUMMARY_MODELS,
  chooseModel,
  measuredConfidence,
  applyBiasShift,
  biasShiftItems,
  biasShiftMs,
  bestLandingAim,
  trackRecord,
  runsToSnapshots,
  restockCycle,
  realRestocks,
  scoredOnRealSpells,
  shelfLives,
  inStockShare,
  DEPLETION,
  type FeedRunRow,
} from '../../../prediction-engine/src/index.ts';

const STOCK_SOURCE = 'yata';
const STALE_AFTER_MS = 15 * 60_000;
const PRICE_LOOKBACK_MS = 24 * 3_600_000;
const MAX_PRICE_ROWS = 2_000;
const ACCURACY_SAMPLE = 400; // newest scored predictions for this shelf, all models
const COUNTRY_RE = /^[a-z]{3}$/;

/** The recorder's current view of every shelf, plus hourly Torn market prices (profit). One query. */
export async function loadState(env: Env): Promise<(CollectorState & { market: MarketState | null; recorderLastRunAt: number; recorderFeedFailingSince: number | null }) | null> {
  const { results } = await env.DB.prepare('SELECT provider, state_json, updated_at FROM collector_state WHERE provider IN (?, ?, ?)')
    .bind(STOCK_SOURCE, MARKET_ROW, HEALTH_ROW)
    .all<{ provider: string; state_json: string; updated_at: number }>();
  const parse = (p: string) => {
    const r = results.find((x) => x.provider === p);
    if (!r) return null;
    try {
      return JSON.parse(r.state_json);
    } catch {
      return null;
    }
  };
  const stock = parse(STOCK_SOURCE);
  if (!stock) return null;
  // When the recorder last saved: lets the admin's userscript notice a stopped cron (2026-09-24: it
  // stopped for 55 min with no alert, because the health check itself runs inside the cron).
  const recorderLastRunAt = results.find((x) => x.provider === STOCK_SOURCE)!.updated_at;
  // The recorder saves its state every run, even when YATA has nothing new, so "nothing saved" means
  // either the cron stopped or the YATA request itself failed. Only the cron needs a redeploy; a YATA
  // outage (2026-10-02 12:52–13:02, and most nights ~03:00 UTC) just has to be waited out.
  const failing = Number(parse(HEALTH_ROW)?.failingSince?.[STOCK_SOURCE]);
  return { ...emptyState(), ...stock, market: parse(MARKET_ROW), recorderLastRunAt, recorderFeedFailingSince: Number.isFinite(failing) ? failing : null };
}

/** Market price for an item (fresh Item Market average, else Torn market value), or null when we have none. */
const marketPriceOf = (market: MarketState | null, id: number, now: number) => marketPriceFor(market, id, now)?.price ?? null;

function noData(): never {
  throw new HttpError(503, 'no_data_yet', 'No stock data recorded yet. Try again in a minute.');
}

/** GET /api/stock[?country=jap] */
export async function getStock(env: Env, url: URL, now = Date.now()): Promise<Response> {
  const only = url.searchParams.get('country');
  if (only !== null && !COUNTRY_RE.test(only)) throw new HttpError(400, 'bad_country', 'country must be a 3-letter code like "jap".');
  const state = await loadState(env);
  if (!state) noData();

  const byCountry = new Map<string, { id: number; name: string; qty: number; price: number; marketPrice: number | null; category: string | null; blip?: true }[]>();
  for (const [key, [qty, price]] of Object.entries(state.shelves)) {
    const [country, idStr] = key.split(':');
    if (!country || (only && country !== only)) continue;
    const id = Number(idStr);
    // blip: a few units between restocks (see BLIP in the engine) — alerts must not call it a restock.
    const row = { id, name: state.names[id] ?? `Item ${id}`, qty, price, marketPrice: marketPriceOf(state.market, id, now), category: state.market?.categories?.[id] ?? null, ...(state.blips?.[key] ? { blip: true as const } : {}) };
    byCountry.set(country, [...(byCountry.get(country) ?? []), row]);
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
  return json(
    { source: STOCK_SOURCE, generatedAt: now, countries, marketPricesAt: state.market?.fetchedAt || null, recorderLastRunAt: state.recorderLastRunAt, recorderFeedFailingSince: state.recorderFeedFailingSince, freePremiumUntil: (() => { const t = freePremiumUntil(env); return t !== null && now < t ? t : null; })() },
    200,
    { 'Cache-Control': 'public, max-age=60' },
  );
}

/**
 * GET /api/item?country=jap&item=206[&lite=1]
 * lite=1 (used by background alerts) skips the price history read — the biggest per-call D1 read.
 */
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

  const lite = url.searchParams.get('lite') === '1';
  const [priceRows, statsRow, accRows] = await env.DB.batch([
    // Price only needs the last day (the estimator's lookback). Lite calls read nothing here.
    env.DB.prepare(
      `SELECT provider, qty, price, first_seen_at, prev_last_seen_at, kind FROM feed_runs
       WHERE country = ? AND torn_item_id = ? AND first_seen_at >= ? AND provider = ?
       ORDER BY first_seen_at LIMIT ?`,
    ).bind(country, itemId, now - PRICE_LOOKBACK_MS, STOCK_SOURCE, lite ? 0 : MAX_PRICE_ROWS),
    // Restock history: the same compact summary the recorder scores predictions from.
    env.DB.prepare('SELECT restocks_json FROM shelf_stats WHERE country = ? AND torn_item_id = ?').bind(country, itemId),
    env.DB.prepare(
      `SELECT model, error_s, earliest_at, latest_at, actual_at, made_at FROM prediction_log
       WHERE country = ? AND torn_item_id = ? AND outcome = 'scored' ORDER BY id DESC LIMIT ?`,
    ).bind(country, itemId, ACCURACY_SAMPLE),
  ]);

  const snapshots = runsToSnapshots(priceRows!.results as FeedRunRow[]);
  // Lean mode only stores changes, so the freshest sighting lives in the recorder's state.
  const seenAt = state.countries[country];
  if (seenAt && seenAt > (snapshots.at(-1)?.t ?? 0)) snapshots.push({ t: seenAt, qty: shelf[0], price: shelf[1], provider: STOCK_SOURCE });

  const restocks = parseRestocks((statsRow!.results[0] as { restocks_json?: string } | undefined)?.restocks_json ?? '[]');
  // During a blip the shelf is still in its empty spell as far as restocks go.
  const emptyNow = shelf[0] === 0 || !!state.blips?.[key];
  const summary = { emptySince: emptyNow ? state.spells[key] ?? null : null, restocks };
  const emptyMins = restocks.filter((r) => r.emptyMs !== null).map((r) => r.emptyMs! / 60_000);
  // Every model's track record on THIS shelf; the one that has actually worked best here is used.
  // Scores against an odd restock (false 0 / restock we couldn't see) are left out: see scoredOnRealSpells.
  const scored = scoredOnRealSpells((accRows!.results as { model: string; error_s: number; earliest_at: number; latest_at: number; actual_at: number; made_at: number }[]).map((r) => ({
    model: r.model, errorS: r.error_s, earliest: r.earliest_at, latest: r.latest_at, actual: r.actual_at, madeAt: r.made_at,
  })), restocks);
  const tracks = trackRecord(scored);
  const choice = chooseModel(tracks, Object.keys(SUMMARY_MODELS));
  const chosenTrack = tracks.find((t) => t.model === choice.model) ?? null;
  const accuracy = chosenTrack
    ? { scored: chosenTrack.scored, within5m: chosenTrack.within5m, windowHitRate: chosenTrack.windowHitRate, medianErrorMinutes: chosenTrack.medianAbsErrorMin }
    : null;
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
  let confidence = null;
  if (!premiumRequired) {
    prediction = SUMMARY_MODELS[choice.model]!(summary, now, DEFAULT_CONFIG);
    // Xanax (by default): move the guess by this shelf's usual miss. See BIAS_SHIFT in accuracy.ts.
    if (prediction && biasShiftItems(env.BIAS_SHIFT_ITEMS).has(itemId)) prediction = applyBiasShift(prediction, biasShiftMs(scored, choice.model), now);
    // Where to land for the best measured chance of stock (+1..+5, owner 2026-09-29). None = the +5 fallback.
    const aim = prediction ? bestLandingAim(scored, choice.model, restocks, (prediction as { biasShiftMs?: number }).biasShiftMs ?? 0) : null;
    if (prediction && aim) prediction = { ...prediction, aim };
    const c = measuredConfidence(chosenTrack, prediction);
    confidence = { label: c.confidence, reasons: c.reasons, measured: c.measured };
  }

  return json(
    {
      country,
      item: { id: itemId, name: state.names[itemId] ?? `Item ${itemId}` },
      // Torn market value (profit is worked out in the panel with the player's own carry limit).
      market: (() => {
        const m = marketPriceFor(state.market, itemId, now);
        // source: 'itemmarket' = recent Item Market average; 'market_value' = Torn's slower aggregate.
        return { price: m?.price ?? null, source: m?.source ?? null, at: (m?.source === 'itemmarket' ? state.market?.avg?.[itemId]?.at : state.market?.fetchedAt) || null };
      })(),
      current: seenAt ? { qty: shelf[0], price: shelf[1], seenAt, stale: now - seenAt > STALE_AFTER_MS, ...(state.blips?.[key] ? { blip: true } : {}) } : null,
      price: lite ? null : priceEst,
      prediction,
      // Which model made it and why, plus confidence measured from its record on this shelf.
      model: premiumRequired ? null : { name: choice.model, reason: choice.reason },
      confidence,
      premiumRequired,
      beta: true,
      stats: {
        restocksSeen: restocks.length,
        lastRestockAt: restocks.at(-1)?.at ?? null,
        medianEmptyMinutes: emptyMins.length ? Math.round(median(emptyMins)) : null,
        // Typical restock-to-restock gap: lets the panel offer a later restock when the next one is
        // already out of reach for a long flight (see nextReachableRestock).
        cycle: restockCycle(realRestocks(restocks).map((r) => r.at)),
        // Minutes the stock lasted after each recent restock, oldest first: the panel turns these into
        // "chance of stock when you land" with the player's own flight time (chanceStillStocked).
        shelfLives: shelfLives(restocks, emptyNow ? state.spells[key] ?? null : null).slice(-DEPLETION.recent),
        // Share of the time this shelf had stock ({ share, cycles } or null): flags rarely-stocked items.
        inStock: inStockShare(restocks),
        // Sell-out not seen yet for the current empty spell: we won't guess when it started.
        sellOutSeen: emptyNow ? state.spells[key] !== undefined : null,
      },
      // Measured on this shelf's past predictions; withheld from Free along with the prediction.
      accuracy: premiumRequired ? null : accuracy,
      generatedAt: now,
    },
    200,
    // Per-user answers must not be shared by a cache.
    { 'Cache-Control': env.PREDICTION_ACCESS === 'premium' ? 'private, no-store' : 'public, max-age=60' },
  );
}
