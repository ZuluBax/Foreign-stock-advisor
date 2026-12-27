// Cron-driven recorder for public foreign-stock feeds. See database/migrations/0003 and 0004.
//
// Two modes (COLLECTOR_MODE):
//   lean (default) – fits the Workers Free plan. Polls every minute but only WRITES when a shelf
//                    goes empty or gets restocked (what restock prediction needs), plus a full
//                    snapshot of every shelf every 30 min (price + sell-rate history).
//   full           – writes every qty/price change (~290k rows/day). Workers Paid only.
//
// On top of recording (YATA only), it keeps live prediction scoring going:
//   - each restock is appended to shelf_stats (how long the shelf was empty),
//   - every 15 min, predictions for empty shelves are logged to prediction_log when they move 5+ min,
//   - when a shelf restocks, its open predictions are scored against when it actually happened.
//
// Safety cap (DAILY_WRITE_BUDGET, default 60k): once reached, data writes stop until 00:00 UTC.
// The account's other D1 apps share the Free plan's 100k/day, and exceeding it blocks all of them.

import type { Env } from '../env';
import {
  DEFAULT_CONFIG,
  classifyRestockGap,
  isBlip,
  rememberRestockQty,
  SUMMARY_MODELS,
  type Prediction,
  type ShelfSummary,
} from '../../../prediction-engine/src/index.ts';
import { checkHealth } from './health';
import { refreshMarketIfDue } from './market';
import { deleteExpiredSessions, deleteInactiveUsers, deleteOldFeedRuns, deleteOldTripReports, retentionDue } from './retention';
import { loadRecentSightings, matchSighting, sightingRestockAt, type RecentSighting } from './sightings';

export interface FeedSighting {
  country: string;
  tornItemId: number;
  name: string;
  qty: number;
  price: number;
  t: number;
  nextRestock: number | null;
}

export const FEEDS = [
  // YATA is the stock history source; Prometheus is recorded for its published predictions
  // (and, in full mode, its stock too).
  { provider: 'yata', url: 'https://yata.yt/api/v1/travel/export/', stockHistory: 'always' },
  { provider: 'prometheus', url: 'https://api.prombot.co.uk/api/travel', stockHistory: 'full-only' },
] as const;

// In lean mode Prometheus is only used for its published predictions (research: grading them against
// real restocks), not for anything players see. Every 15 min since 2026-09-24: its runs cost ~11 ms CPU
// even on a minute of their own (Free limit 10 ms), and every 5 min made 12 such runs an hour.
// Their owner approved our polling rate (2026-09-23); polling less is within that.
export const LEAN_SECONDARY_EVERY_MIN = 15;

const UA = 'tfsfa-collector/0.1 (Torn Foreign Stock Flight Advisor; restock research)';
const SNAPSHOT_EVERY_MS = 30 * 60_000;
const PREDICT_EVERY_MS = 15 * 60_000;
// Heavy jobs get minutes of their own. Measured 2026-09-24 (Cloudflare cron CPU, Free limit 10 ms):
// minutes doing prediction logging + Prometheus (+ snapshot at :00/:30) had a median of 21 ms,
// Prometheus alone 11 ms, YATA alone 7 ms. Slots are shifted so they never share a run:
//   Prometheus :00/:15/:30/:45 (minute % 15 === 0)     (minute % 5 === 2 is free since payments were removed)
//   snapshots  :04/:34    (minute % 5 === 4)     predictions :08/:23/:38/:53 (minute % 5 === 3)
//   trip-report clean-up once a day at 03:11 UTC (minute % 5 === 1; retention.ts)
export const SNAPSHOT_OFFSET_MS = 4 * 60_000;
export const PREDICT_OFFSET_MS = 8 * 60_000;
const RELOG_IF_MOVED_MS = 5 * 60_000;
const MAX_RESTOCKS_KEPT = 50;
const DEFAULT_DAILY_WRITE_BUDGET = 60_000;
// D1 bills an indexed insert/update as two rows (table + index); the state row's TEXT key is indexed too.
const ROWS_PER_WRITE = 2;

// Drugs, flowers and plushies sold abroad (ids from the YATA feed, 2026-09-23).
// Every item is recorded by default; RECORD_ALL_ITEMS=false limits recording to this list.
export const TRACKED_ITEM_IDS = new Set([
  196, 197, 198, 199, 200, 201, 203, 204, 205, 206, // drugs
  260, 263, 264, 267, 271, 272, 276, 277, 385, 435, 617, // flowers
  258, 261, 266, 268, 269, 273, 274, 281, 384, 618, // plushies
]);

interface CollectorState {
  countries: Record<string, number>; // country -> last report time
  shelves: Record<string, [number, number]>; // "country:item" -> [qty, price] last seen
  published: Record<string, number>; // "country:item" -> last published restock time
  snapshotSlot: number;
  day: string; // UTC date the write counter belongs to
  writes: number;
  capped: boolean;
  names: Record<string, string>; // item id -> display name, for the API
  /** "country:item" -> first empty sighting, only for empty spells we SAW start (sell-out observed). */
  spells: Record<string, number>;
  /** "country:item" -> model -> optimal time last logged, to log only real changes. */
  lastLogged: Record<string, Record<string, number>>;
  predictSlot: number;
  /** "country:item" -> first-sighting qty of its last few real restocks (to spot blips). */
  restockQtys: Record<string, number[]>;
  /** "country:item" -> 1 while the shelf shows a blip; its empty spell stays open underneath. */
  blips: Record<string, 1>;
}

export type { CollectorState };

export const emptyState = (): CollectorState => ({
  countries: {}, shelves: {}, published: {}, snapshotSlot: -1, day: '', writes: 0, capped: false,
  names: {}, spells: {}, lastLogged: {}, predictSlot: -1, restockQtys: {}, blips: {},
});

/** Validates and flattens both feeds' shared shape: { stocks: { country: { update, stocks: [...] } } }. */
export function parseFeed(body: unknown, now: number): { country: string; update: number; items: FeedSighting[] }[] {
  const stocks = (body as any)?.stocks;
  if (!stocks || typeof stocks !== 'object') throw new Error('feed missing "stocks"');
  const out = [];
  for (const [country, block] of Object.entries<any>(stocks)) {
    if (!/^[a-z]{3}$/.test(country)) continue;
    const update = Number(block?.update) * 1000;
    // Skip reports with no time, or a time in the future, rather than invent one.
    if (!Number.isFinite(update) || update <= 0 || update > now + 120_000) continue;
    const items: FeedSighting[] = [];
    for (const s of Array.isArray(block.stocks) ? block.stocks : []) {
      if (!Number.isInteger(s?.id) || !Number.isInteger(s?.quantity) || s.quantity < 0) continue;
      const next = s.nextRestock ? Date.parse(s.nextRestock) : NaN;
      items.push({
        country,
        tornItemId: s.id,
        // Third-party text: trimmed and capped; the UI only ever renders it as text.
        name: typeof s.name === 'string' ? s.name.trim().slice(0, 60) : '',
        qty: s.quantity,
        price: Math.max(0, Math.round(Number(s.cost) || 0)),
        t: update,
        nextRestock: Number.isFinite(next) ? next : null,
      });
    }
    out.push({ country, update, items });
  }
  return out;
}

export interface FeedResult {
  countries: number;
  rows: number;
  capped?: boolean;
  error?: string;
  /** When this feed's state was last saved before this run (detects missed runs). */
  prevRunAt?: number | null;
  /** Newest country report in state after this run (detects a stale feed). */
  newestReportAt?: number | null;
  /** Torn item ids seen abroad (for the hourly market-price refresh). */
  itemIds?: number[];
  /** Cheapest price abroad per Torn item id (picks which Item Market averages are worth reading). */
  buyPrices?: Record<string, number>;
  /** Another run saved this feed's state first; this run's writes were rolled back (not an error). */
  raced?: boolean;
}

export async function collectFeeds(env: Env, now = Date.now(), fetcher: typeof fetch = fetch) {
  const summary: Record<string, FeedResult> = {};
  const minute = Math.floor(now / 60_000);
  for (const feed of FEEDS) {
    if (feed.stockHistory === 'full-only' && env.COLLECTOR_MODE !== 'full' && minute % LEAN_SECONDARY_EVERY_MIN !== 0) continue;
    try {
      const res = await fetcher(feed.url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const countries = parseFeed(await res.json(), now);
      summary[feed.provider] = await store(env, feed.provider, feed.stockHistory, countries, now);
    } catch (err) {
      // One feed failing must not stop the other; the next minute retries.
      summary[feed.provider] = { countries: 0, rows: 0, error: err instanceof Error ? err.message : String(err) };
    }
  }
  // Hourly market prices for profit. Off the Prometheus beat (minute % 5 !== 0) so no run does both.
  const ids = summary.yata?.itemIds;
  if (ids?.length && Math.floor(now / 60_000) % 5 !== 0) {
    try {
      await refreshMarketIfDue(env, new Set(ids), now, fetcher, summary.yata?.buyPrices ?? {});
    } catch (err) {
      console.error('market refresh failed', err instanceof Error ? err.message : String(err));
    }
  }
  // Trip reports older than 28 days are deleted (owner decision 2026-09-25), once a day.
  if (retentionDue(now)) {
    try {
      const n = await deleteOldTripReports(env, now);
      if (n) console.log(`retention: deleted ${n} trip reports`);
      const s = await deleteExpiredSessions(env, now);
      if (s) console.log(`retention: deleted ${s} expired sessions`);
      const u = await deleteInactiveUsers(env, now);
      if (u) console.log(`retention: deleted ${u} inactive players`);
      const f = await deleteOldFeedRuns(env, now);
      if (f) console.log(`retention: deleted ${f} old feed history rows`);
    } catch (err) {
      console.error('trip report clean-up failed', err instanceof Error ? err.message : String(err));
    }
  }
  try {
    await checkHealth(env, summary, now, fetcher);
  } catch (err) {
    console.error('health check failed', err instanceof Error ? err.message : String(err));
  }
  return summary;
}

async function store(env: Env, provider: string, stockHistory: 'always' | 'full-only', countries: ReturnType<typeof parseFeed>, now: number): Promise<FeedResult> {
  const db = env.DB;
  const full = env.COLLECTOR_MODE === 'full';
  const recordAll = env.RECORD_ALL_ITEMS !== 'false';
  const recordStock = stockHistory === 'always' || full;
  const scoring = stockHistory === 'always'; // predictions are made from the YATA history only
  const budget = Number(env.DAILY_WRITE_BUDGET) || DEFAULT_DAILY_WRITE_BUDGET;

  // The budget is one shared daily total, so we need the other feeds' write counts too — but only
  // those two fields, extracted in SQL: parsing every state in full every minute costs CPU the
  // Free plan (10 ms per run) doesn't have.
  const today = new Date(now).toISOString().slice(0, 10);
  const all = await db.prepare(
    `SELECT provider, updated_at, CASE WHEN provider = ?1 THEN state_json END AS state_json,
            CASE WHEN json_valid(state_json) THEN json_extract(state_json, '$.day') END AS day,
            CASE WHEN json_valid(state_json) THEN json_extract(state_json, '$.writes') END AS writes
     FROM collector_state WHERE provider NOT IN ('health', 'market', 'accuracy')`,
  ).bind(provider).all<{ provider: string; updated_at: number; state_json: string | null; day: string | null; writes: number | null }>();
  let state = emptyState();
  let prevRunAt: number | null = null;
  let othersToday = 0;
  for (const r of all.results) {
    if (r.provider === provider) {
      try {
        state = { ...emptyState(), ...JSON.parse(r.state_json ?? '{}') };
      } catch {
        state = emptyState(); // corrupt state: start fresh rather than fail every minute
      }
      prevRunAt = r.updated_at;
    } else if (r.day === today) othersToday += r.writes ?? 0;
  }
  if (state.day !== today) Object.assign(state, { day: today, writes: 0, capped: false });

  const slot = Math.floor((now - SNAPSHOT_OFFSET_MS) / SNAPSHOT_EVERY_MS);
  const snapshotDue = !full && slot !== state.snapshotSlot;
  const writes: D1PreparedStatement[] = [];
  let seen = 0;
  // Players' restock sightings, read only in a run that has a restock (most runs have none).
  let sightings: RecentSighting[] | undefined;

  for (const c of countries) {
    const prevUpdate = state.countries[c.country];
    if (prevUpdate !== undefined && c.update <= prevUpdate) continue; // no new report for this country
    seen++;
    state.countries[c.country] = c.update;
    for (const s of c.items) {
      if (!recordAll && !TRACKED_ITEM_IDS.has(s.tornItemId)) continue;
      const key = `${s.country}:${s.tornItemId}`;
      const prev = recordStock || scoring ? state.shelves[key] : undefined;
      // A real restock can arrive while a blip is still on the shelf (1 -> 2,500 without passing 0).
      const blipGrew = scoring && !!prev && !!state.blips[key] && s.qty > prev[0];
      const emptinessChanged = !prev || (prev[0] === 0) !== (s.qty === 0) || blipGrew;

      if (recordStock) {
        const anyChange = !prev || prev[0] !== s.qty || prev[1] !== s.price;
        const kind = (full ? anyChange : emptinessChanged) ? 'change' : snapshotDue ? 'snapshot' : null;
        if (kind) {
          writes.push(
            db.prepare(
              `INSERT INTO feed_runs (provider, country, torn_item_id, qty, price, first_seen_at, prev_last_seen_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            ).bind(provider, s.country, s.tornItemId, s.qty, s.price, s.t, kind === 'change' && prev ? (prevUpdate ?? null) : null, kind),
          );
        }
      }
      if (scoring && prev && emptinessChanged && prevUpdate !== undefined) {
        // A failed read only means no sharpening this time; the restock is still recorded from the feed.
        if (s.qty > 0 && sightings === undefined) sightings = await loadRecentSightings(db, now).catch(() => []);
        writes.push(...onTransition(db, state, key, s, prev[0], prevUpdate, now, sightings ?? []));
      }
      // A feed used only for its published predictions doesn't need shelf memory (saves CPU/JSON).
      if (recordStock || scoring) {
        state.shelves[key] = [s.qty, s.price];
        if (s.name) state.names[s.tornItemId] = s.name;
      }

      if (s.nextRestock !== null && state.published[key] !== s.nextRestock) {
        state.published[key] = s.nextRestock;
        writes.push(
          db.prepare(`INSERT INTO published_predictions (source, country, torn_item_id, as_of, predicted_at) VALUES (?, ?, ?, ?, ?)`).bind(
            provider, s.country, s.tornItemId, s.t, s.nextRestock,
          ),
        );
      }
    }
  }
  if (snapshotDue && seen > 0) state.snapshotSlot = slot;

  const predictSlot = Math.floor((now - PREDICT_OFFSET_MS) / PREDICT_EVERY_MS);
  if (scoring && predictSlot !== state.predictSlot && Object.keys(state.spells).length) {
    state.predictSlot = predictSlot;
    writes.push(...(await logPredictions(db, state, now)));
  }

  const cost = (writes.length + 1) * ROWS_PER_WRITE; // + the state row
  if (othersToday + state.writes + cost > budget) {
    // Over budget: keep the state moving so timing stays right tomorrow, but write no history.
    // Losing some history is far better than blocking every D1 app on the account.
    if (!state.capped) console.warn(`collector ${provider}: daily write budget ${budget} reached; recording paused until 00:00 UTC`);
    state.capped = true;
    writes.length = 0;
  }
  const dataRows = writes.length;
  state.writes += (dataRows + 1) * ROWS_PER_WRITE;
  // Two runs sometimes process the same report (seen 2026-09-24: whole YATA batches written twice,
  // plus doubled prediction_log rows). Each run reads the state, then saves it LAST in one batch; the
  // save only succeeds if nobody saved since we read it (else updated_at -> NULL breaks NOT NULL, or
  // the plain INSERT hits the primary key). D1 rolls back the whole batch on any failure, so the
  // slower run's rows disappear with it.
  writes.push(
    prevRunAt === null
      ? db.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES (?1, ?2, ?3)`).bind(provider, JSON.stringify(state), now)
      : db.prepare(
          `UPDATE collector_state SET state_json = ?2, updated_at = CASE WHEN updated_at = ?4 THEN ?3 ELSE NULL END WHERE provider = ?1`,
        ).bind(provider, JSON.stringify(state), now, prevRunAt),
  );
  try {
    await db.batch(writes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/NOT NULL constraint failed: collector_state|UNIQUE constraint failed: collector_state/i.test(msg)) throw err;
    console.warn(`collector ${provider}: another run saved first; this run's writes were discarded`);
    return { countries: 0, rows: 0, raced: true, prevRunAt };
  }
  const reports = Object.values(state.countries);
  return {
    countries: seen,
    rows: dataRows,
    capped: state.capped,
    prevRunAt,
    newestReportAt: reports.length ? Math.max(...reports) : null,
    itemIds: scoring ? Object.keys(state.names).map(Number) : undefined,
    buyPrices: scoring ? cheapestAbroad(state.shelves) : undefined,
  };
}

function cheapestAbroad(shelves: CollectorState['shelves']): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, [, price]] of Object.entries(shelves)) {
    const id = key.slice(key.indexOf(':') + 1);
    if (price > 0 && (out[id] === undefined || price < out[id]!)) out[id] = price;
  }
  return out;
}

/** A shelf just went empty or got restocked: track the spell, record the restock, score predictions. */
function onTransition(db: D1Database, state: CollectorState, key: string, s: FeedSighting, prevQty: number, prevUpdate: number, now: number, sightings: RecentSighting[] = []): D1PreparedStatement[] {
  if (prevQty > 0 && s.qty === 0) {
    // Emptying again after a blip: the spell the blip interrupted carries on (keeps its start and logs).
    if (state.blips[key]) {
      delete state.blips[key];
      if (state.spells[key] !== undefined) return [];
    }
    state.spells[key] = s.t; // sell-out seen: this empty spell is predictable
    delete state.lastLogged[key];
    return [];
  }
  // Empty -> stocked. Same timing rules as the engine's detectEvents (no tick grid assumed).
  const gap = s.t - prevUpdate;
  const status = classifyRestockGap(gap, DEFAULT_CONFIG);
  // A few units is not a restock (see BLIP in the engine): record nothing, score nothing. Not judged
  // after a data gap, where a real restock may have sold down to a few units before we saw it.
  if (status !== 'UNCONFIRMED' && isBlip(s.qty, state.restockQtys[key] ?? [])) {
    state.blips[key] = 1;
    return [];
  }
  delete state.blips[key];
  // A player saw this restock on the shop page (and the feed agrees): their tighter time wins.
  const seen = status === 'UNCONFIRMED' ? null : matchSighting(sightings, s.country, s.tornItemId, prevUpdate, s.t);
  const at = seen ? sightingRestockAt(seen) : prevUpdate + Math.round(gap / 2);
  const emptySince = state.spells[key] ?? null;
  delete state.spells[key];
  delete state.lastLogged[key];
  // Sizes from a data gap are still real restock sizes (a gap only hides WHEN it happened).
  state.restockQtys[key] = rememberRestockQty(state.restockQtys[key], s.qty);
  const out: D1PreparedStatement[] = [];
  if (status === 'UNCONFIRMED') {
    // Restocked during a data gap: we can't say when, so open predictions are neither right nor wrong.
    out.push(
      db.prepare(`UPDATE prediction_log SET outcome = 'unverifiable', resolved_at = ? WHERE country = ? AND torn_item_id = ? AND outcome = 'open'`)
        .bind(now, s.country, s.tornItemId),
    );
    return out;
  }
  if (seen) out.push(db.prepare('UPDATE restock_sightings SET used = 1 WHERE id = ?').bind(seen.id));
  out.push(
    db.prepare(
      `UPDATE prediction_log SET outcome = 'scored', actual_at = ?1, error_s = CAST((?1 - optimal_at) / 1000 AS INTEGER), resolved_at = ?2
       WHERE country = ?3 AND torn_item_id = ?4 AND outcome = 'open'`,
    ).bind(at, now, s.country, s.tornItemId),
    // Append [at, emptyMs] and keep only the newest MAX_RESTOCKS_KEPT, without reading the row first.
    db.prepare(
      `INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES (?1, ?2, json_array(json_array(?3, ?4)), ?5)
       ON CONFLICT (country, torn_item_id) DO UPDATE SET
         restocks_json = (
           SELECT json_group_array(json(value)) FROM (
             SELECT value FROM json_each(json_insert(shelf_stats.restocks_json, '$[#]', json_array(?3, ?4)))
             WHERE key >= json_array_length(shelf_stats.restocks_json) + 1 - ${MAX_RESTOCKS_KEPT}
             ORDER BY key)),
         updated_at = ?5`,
    ).bind(s.country, s.tornItemId, at, emptySince === null ? null : at - emptySince, now),
  );
  return out;
}

export function parseRestocks(json: string): ShelfSummary['restocks'] {
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr)
      ? arr.filter((x) => Array.isArray(x) && Number.isFinite(x[0])).map(([at, emptyMs]) => ({ at, emptyMs: Number.isFinite(emptyMs) ? emptyMs : null }))
      : [];
  } catch {
    return [];
  }
}

/** Every 15 min: log predictions for empty shelves whose predicted time is new or moved 5+ min. */
async function logPredictions(db: D1Database, state: CollectorState, now: number): Promise<D1PreparedStatement[]> {
  const { results } = await db.prepare('SELECT country, torn_item_id, restocks_json FROM shelf_stats').all<{ country: string; torn_item_id: number; restocks_json: string }>();
  const history = new Map(results.map((r) => [`${r.country}:${r.torn_item_id}`, parseRestocks(r.restocks_json)]));
  const out: D1PreparedStatement[] = [];
  for (const [key, emptySince] of Object.entries(state.spells)) {
    // A spell whose shelf is stocked again is stale (e.g. seeded by a backfill just before a restock).
    if ((state.shelves[key]?.[0] ?? 0) > 0 && !state.blips[key]) {
      delete state.spells[key];
      continue;
    }
    const restocks = history.get(key);
    if (!restocks?.length) continue;
    const summary: ShelfSummary = { emptySince, restocks };
    // Every live model is logged and scored, so each can prove itself per shelf (see chooseModel).
    const preds: (Prediction | null)[] = Object.values(SUMMARY_MODELS).map((m) => m(summary, now, DEFAULT_CONFIG));
    const [country, item] = key.split(':');
    for (const p of preds) {
      // Overdue / missed-restock guesses (MISSED_RESTOCK in the engine) are shown, not scored: a spell that
      // turns out only a bit long would score them a whole restock out and skew accuracy and landing aims.
      if (!p || p.overdue || p.missedRestocks) continue;
      const last = state.lastLogged[key]?.[p.model];
      if (last !== undefined && Math.abs(p.optimal - last) < RELOG_IF_MOVED_MS) continue;
      (state.lastLogged[key] ??= {})[p.model] = p.optimal;
      out.push(
        db.prepare(
          `INSERT INTO prediction_log (country, torn_item_id, model, made_at, empty_since, optimal_at, earliest_at, latest_at, sample_size)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(country, Number(item), p.model, now, emptySince, p.optimal, p.earliest, p.latest, p.sampleSize),
      );
    }
  }
  return out;
}
