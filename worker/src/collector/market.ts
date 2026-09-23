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
export async function refreshMarketIfDue(env: Env, wanted: Set<number>, now = Date.now(), fetcher: typeof fetch = fetch) {
  if (!env.TORN_MARKET_KEY || wanted.size === 0) return { skipped: 'no key or no items' };
  const prev = await loadMarket(env.DB);
  const due = !prev || (prev.error ? now - prev.lastAttemptAt >= RETRY_AFTER_FAILURE_MS : now - prev.fetchedAt >= REFRESH_MS);
  if (!due) return { skipped: 'not due' };

  const next: MarketState = { prices: prev?.prices ?? {}, fetchedAt: prev?.fetchedAt ?? 0, lastAttemptAt: now, error: null };
  try {
    const res = await fetcher(`${env.TORN_API_BASE.replace(/\/$/, '')}/torn/items`, {
      // Key in a header, not the URL, so it can't end up in logs.
      headers: { Authorization: `ApiKey ${env.TORN_MARKET_KEY}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    const body: any = await res.json();
    if (body?.error) throw new Error(`Torn API error ${body.error.code}: ${body.error.error}`);
    next.prices = parseMarketPrices(body, wanted);
    next.fetchedAt = now;
  } catch (err) {
    // Keep the last good prices; mark the error so the admin page shows it and we retry in 15 min.
    next.error = err instanceof Error ? err.message.slice(0, 200) : String(err);
  }
  await env.DB.prepare(
    `INSERT INTO collector_state (provider, state_json, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (provider) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
  ).bind(MARKET_ROW, JSON.stringify(next), now).run();
  return { refreshed: !next.error, items: Object.keys(next.prices).length, error: next.error };
}
