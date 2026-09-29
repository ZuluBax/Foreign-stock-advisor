// Torn market values for foreign items, fetched hourly with the owner's Public-only API key
// (TORN_MARKET_KEY secret) from Torn API v2 GET /torn/items → items[].value.market_price.
// Stored as ONE collector_state row (provider 'market'): ~24 small writes/day.
// Without the secret this does nothing, so it's safe to deploy before the key exists.

import type { Env } from '../env';

export const MARKET_ROW = 'market';
const REFRESH_MS = 60 * 60_000;
const RETRY_AFTER_FAILURE_MS = 15 * 60_000;

export interface MarketState {
  prices: Record<string, number>; // torn item id -> market price
  fetchedAt: number;
  lastAttemptAt: number;
  error: string | null;
  /** torn item id -> Item Market average_price and when we read it (see refreshAverages). */
  avg?: Record<string, { p: number; at: number }>;
  avgAttemptAt?: number;
  avgError?: string | null;
  /** torn item id -> panel category (itemCategory). Missing on rows saved before 2026-09-28. */
  categories?: Record<string, ItemCategory>;
}

// Panel filter categories (owner's list, 2026-09-28), from Torn API v2 /torn/items type + sub_type
// (enums checked in Torn's OpenAPI spec, 2026-09-28): Weapon sub_type "Temporary" = Temporary,
// other Weapons = Weapons, Armor = Defensive, anything not listed = Other.
export type ItemCategory = 'plushie' | 'flower' | 'drug' | 'weapon' | 'temporary' | 'defensive' | 'other';
const TYPE_TO_CATEGORY: Record<string, ItemCategory> = { Plushie: 'plushie', Flower: 'flower', Drug: 'drug', Armor: 'defensive' };

export function itemCategory(type: unknown, subType: unknown): ItemCategory {
  if (type === 'Weapon') return subType === 'Temporary' ? 'temporary' : 'weapon';
  return TYPE_TO_CATEGORY[String(type)] ?? 'other';
}

/** Categories for the item ids we track abroad. */
export function parseItemCategories(body: unknown, wanted: Set<number>): Record<string, ItemCategory> {
  const out: Record<string, ItemCategory> = {};
  for (const it of (body as any)?.items ?? []) {
    if (Number.isInteger(it?.id) && wanted.has(it.id)) out[it.id] = itemCategory(it.type, it.sub_type);
  }
  return out;
}

// ---- Item Market averages (2026-09-26, idea from Torn Travel Companion) ------------------------------
// /torn/items market_price is Torn's slow aggregate; /market/{id}/itemmarket gives item.average_price
// (Torn API v2 spec, Public key, "globally cached"). One item per call, so a few per run, most profitable
// foreign items first, stalest first. Torn doesn't document how average_price is computed, so both
// numbers are kept and the admin page shows them side by side.
const AVG_EVERY_MS = 10 * 60_000;
const AVG_BATCH = 5; // calls per refresh: 30/hour, far under Torn's 100/min per key
const AVG_TOP = 30; // only the most profitable foreign items are worth a call
/** An average older than this is not used (falls back to market_price). */
export const AVG_MAX_AGE_MS = 3 * 60 * 60_000;

/** Market price to show: the fresh Item Market average when we have one, else Torn's market value. */
export function marketPriceFor(m: MarketState | null, id: number, now: number): { price: number; source: 'itemmarket' | 'market_value' } | null {
  const a = m?.avg?.[id];
  if (a && a.p > 0 && now - a.at <= AVG_MAX_AGE_MS) return { price: a.p, source: 'itemmarket' };
  const v = m?.prices?.[id];
  return v ? { price: v, source: 'market_value' } : null;
}

/** Which items to ask about next: profitable abroad (by market value), missing or stalest average first. */
export function pickAverageBatch(m: MarketState, buyPrices: Record<string, number>): number[] {
  return Object.entries(buyPrices)
    .map(([id, buy]) => ({ id: Number(id), profit: (m.prices[id] ?? 0) - buy }))
    .filter((x) => x.profit > 0)
    .sort((a, b) => b.profit - a.profit)
    .slice(0, AVG_TOP)
    .sort((a, b) => (m.avg?.[a.id]?.at ?? 0) - (m.avg?.[b.id]?.at ?? 0))
    .slice(0, AVG_BATCH)
    .map((x) => x.id);
}

export function parseItemMarketAverage(body: unknown): number {
  const p = (body as any)?.itemmarket?.item?.average_price;
  if (!Number.isInteger(p) || p <= 0) throw new Error('Torn /market/{id}/itemmarket: no average_price');
  return p;
}

export async function loadMarket(db: D1Database): Promise<MarketState | null> {
  const row = await db.prepare('SELECT state_json FROM collector_state WHERE provider = ?').bind(MARKET_ROW).first<{ state_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.state_json);
  } catch {
    return null;
  }
}

/** Keep only positive integer prices for the item ids we actually track abroad. */
export function parseMarketPrices(body: unknown, wanted: Set<number>): Record<string, number> {
  const items = (body as any)?.items;
  if (!Array.isArray(items)) throw new Error('Torn /torn/items: missing "items"');
  const out: Record<string, number> = {};
  for (const it of items) {
    const id = it?.id;
    const price = it?.value?.market_price;
    if (Number.isInteger(id) && wanted.has(id) && Number.isInteger(price) && price > 0) out[id] = price;
  }
  return out;
}

/**
 * Refreshes market prices when due. `wanted` = foreign item ids from the recorder's state.
 * Returns what happened, for health/logging; never throws (the stock recorder must keep running).
 */
export async function refreshMarketIfDue(env: Env, wanted: Set<number>, now = Date.now(), fetcher: typeof fetch = fetch, buyPrices: Record<string, number> = {}) {
  if (!env.TORN_MARKET_KEY || wanted.size === 0) return { skipped: 'no key or no items' };
  const prev = await loadMarket(env.DB);
  // No categories yet (row saved before they existed): fetch now rather than wait up to an hour.
  // After a failure the 15-min retry rule wins, so a broken key never means a Torn call every minute.
  const due = !prev || (prev.error ? now - prev.lastAttemptAt >= RETRY_AFTER_FAILURE_MS : !prev.categories || now - prev.fetchedAt >= REFRESH_MS);
  const avgDue = !!prev && prev.fetchedAt > 0 && now - (prev.avgAttemptAt ?? 0) >= AVG_EVERY_MS && Object.keys(buyPrices).length > 0;
  if (!due && !avgDue) return { skipped: 'not due' };
  // One run does one kind of refresh; both write this same row, so never two at once.
  if (!due) return refreshAverages(env, prev!, buyPrices, now, fetcher);

  const next: MarketState = { ...prev, prices: prev?.prices ?? {}, fetchedAt: prev?.fetchedAt ?? 0, lastAttemptAt: now, error: null };
  try {
    const res = await fetcher(`${env.TORN_API_BASE.replace(/\/$/, '')}/torn/items`, {
      // Key in a header, not the URL, so it can't end up in logs.
      headers: { Authorization: `ApiKey ${env.TORN_MARKET_KEY}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    const body: any = await res.json();
    if (body?.error) throw new Error(`Torn API error ${body.error.code}: ${body.error.error}`);
    next.prices = parseMarketPrices(body, wanted);
    next.categories = parseItemCategories(body, wanted);
    next.fetchedAt = now;
  } catch (err) {
    // Keep the last good prices; mark the error so the admin page shows it and we retry in 15 min.
    next.error = err instanceof Error ? err.message.slice(0, 200) : String(err);
  }
  await saveMarket(env, next, now);
  return { refreshed: !next.error, items: Object.keys(next.prices).length, error: next.error };
}

const saveMarket = (env: Env, m: MarketState, now: number) =>
  env.DB.prepare(
    `INSERT INTO collector_state (provider, state_json, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (provider) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
  ).bind(MARKET_ROW, JSON.stringify(m), now).run();

/** Reads Item Market averages for the next AVG_BATCH items. Stops at the first failure (key or limit). */
async function refreshAverages(env: Env, prev: MarketState, buyPrices: Record<string, number>, now: number, fetcher: typeof fetch) {
  const next: MarketState = { ...prev, avg: { ...(prev.avg ?? {}) }, avgAttemptAt: now, avgError: null };
  let got = 0;
  for (const id of pickAverageBatch(prev, buyPrices)) {
    try {
      const res = await fetcher(`${env.TORN_API_BASE.replace(/\/$/, '')}/market/${id}/itemmarket`, {
        headers: { Authorization: `ApiKey ${env.TORN_MARKET_KEY}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      const body: any = await res.json();
      if (body?.error) throw new Error(`Torn API error ${body.error.code}: ${body.error.error}`);
      next.avg![id] = { p: parseItemMarketAverage(body), at: now };
      got++;
    } catch (err) {
      next.avgError = err instanceof Error ? err.message.slice(0, 200) : String(err);
      break;
    }
  }
  await saveMarket(env, next, now);
  return { averages: got, error: next.avgError };
}
