// Cron-driven recorder for public foreign-stock feeds. See database/migrations/0003.
//
// Two modes (COLLECTOR_MODE):
//   lean (default) – fits the Workers Free plan. Polls every minute but only WRITES when a shelf
//                    goes empty or gets restocked (what restock prediction needs), plus a full
//                    snapshot of every shelf every 30 min (price + sell-rate history).
//                    Estimated ~33k D1 rows/day from rates measured on 2026-09-23.
//   full           – writes every qty/price change (~290k rows/day). Workers Paid only.
//
// Safety cap (DAILY_WRITE_BUDGET, default 60k): once reached, data writes stop until 00:00 UTC.
// The account's other D1 apps share the Free plan's 100k/day, and exceeding it blocks all of them.

import type { Env } from '../env';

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

const UA = 'tfsfa-collector/0.1 (Torn Foreign Stock Flight Advisor; restock research)';
const SNAPSHOT_EVERY_MS = 30 * 60_000;
const DEFAULT_DAILY_WRITE_BUDGET = 60_000;
// D1 bills an indexed insert as two rows (table + index); the state row's TEXT key is indexed too.
const ROWS_PER_INSERT = 2;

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
}

export type { CollectorState };

export const emptyState = (): CollectorState => ({ countries: {}, shelves: {}, published: {}, snapshotSlot: -1, day: '', writes: 0, capped: false, names: {} });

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

export async function collectFeeds(env: Env, now = Date.now(), fetcher: typeof fetch = fetch) {
  const summary: Record<string, { countries: number; rows: number; capped?: boolean; error?: string }> = {};
  for (const feed of FEEDS) {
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
  return summary;
}

async function store(env: Env, provider: string, stockHistory: 'always' | 'full-only', countries: ReturnType<typeof parseFeed>, now: number) {
  const db = env.DB;
  const full = env.COLLECTOR_MODE === 'full';
  const recordAll = env.RECORD_ALL_ITEMS !== 'false';
  const recordStock = stockHistory === 'always' || full;
  const budget = Number(env.DAILY_WRITE_BUDGET) || DEFAULT_DAILY_WRITE_BUDGET;

  // Read every provider's state: the budget is one shared daily total, not per feed.
  const all = await db.prepare('SELECT provider, state_json FROM collector_state').all<{ provider: string; state_json: string }>();
  const today = new Date(now).toISOString().slice(0, 10);
  let state = emptyState();
  let othersToday = 0;
  for (const r of all.results) {
    let parsed: CollectorState;
    try {
      parsed = { ...emptyState(), ...JSON.parse(r.state_json) };
    } catch {
      parsed = emptyState(); // corrupt state: start fresh rather than fail every minute
    }
    if (r.provider === provider) state = parsed;
    else if (parsed.day === today) othersToday += parsed.writes;
  }
  if (state.day !== today) Object.assign(state, { day: today, writes: 0, capped: false });

  const slot = Math.floor(now / SNAPSHOT_EVERY_MS);
  const snapshotDue = !full && slot !== state.snapshotSlot;
  const writes: D1PreparedStatement[] = [];
  let seen = 0;

  for (const c of countries) {
    const prevUpdate = state.countries[c.country];
    if (prevUpdate !== undefined && c.update <= prevUpdate) continue; // no new report for this country
    seen++;
    state.countries[c.country] = c.update;
    for (const s of c.items) {
      if (!recordAll && !TRACKED_ITEM_IDS.has(s.tornItemId)) continue;
      const key = `${s.country}:${s.tornItemId}`;
      const prev = state.shelves[key];

      if (recordStock) {
        const emptinessChanged = !prev || (prev[0] === 0) !== (s.qty === 0);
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
      state.shelves[key] = [s.qty, s.price];
      if (s.name) state.names[s.tornItemId] = s.name;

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

  const cost = (writes.length + 1) * ROWS_PER_INSERT; // + the state row
  if (othersToday + state.writes + cost > budget) {
    // Over budget: keep the state moving so timing stays right tomorrow, but write no history.
    // Losing some history is far better than blocking every D1 app on the account.
    if (!state.capped) console.warn(`collector ${provider}: daily write budget ${budget} reached; recording paused until 00:00 UTC`);
    state.capped = true;
    writes.length = 0;
  }
  const dataRows = writes.length;
  state.writes += (dataRows + 1) * ROWS_PER_INSERT;
  writes.push(
    db.prepare(
      `INSERT INTO collector_state (provider, state_json, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (provider) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
    ).bind(provider, JSON.stringify(state), now),
  );
  await db.batch(writes);
  return { countries: seen, rows: dataRows, capped: state.capped };
}
