// Cron-driven recorder for public foreign-stock feeds. See database/migrations/0003.

import type { Env } from '../env';

export interface FeedSighting {
  country: string;
  tornItemId: number;
  qty: number;
  price: number;
  t: number;
  nextRestock: number | null;
}

export const FEEDS = [
  { provider: 'yata', url: 'https://yata.yt/api/v1/travel/export/' },
  { provider: 'prometheus', url: 'https://api.prombot.co.uk/api/travel' },
] as const;

const UA = 'tfsfa-collector/0.1 (Torn Foreign Stock Flight Advisor; restock research)';

// Drugs, flowers and plushies sold abroad (ids from the YATA feed, 2026-09-23).
// Every item is recorded by default (~290k D1 rows/day, Workers Paid). RECORD_ALL_ITEMS=false
// limits recording to this list if write volume ever needs cutting.
export const TRACKED_ITEM_IDS = new Set([
  196, 197, 198, 199, 200, 201, 203, 204, 205, 206, // drugs
  260, 263, 264, 267, 271, 272, 276, 277, 385, 435, 617, // flowers
  258, 261, 266, 268, 269, 273, 274, 281, 384, 618, // plushies
]);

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
  const recordAll = env.RECORD_ALL_ITEMS !== 'false';
  const summary: Record<string, { countries: number; changes: number; error?: string }> = {};

  for (const feed of FEEDS) {
    try {
      const res = await fetcher(feed.url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const countries = parseFeed(await res.json(), now);
      summary[feed.provider] = await store(env.DB, feed.provider, countries, recordAll);
    } catch (err) {
      // One feed failing must not stop the other; the next minute retries.
      summary[feed.provider] = { countries: 0, changes: 0, error: err instanceof Error ? err.message : String(err) };
    }
  }
  return summary;
}

async function store(db: D1Database, provider: string, countries: ReturnType<typeof parseFeed>, recordAll: boolean) {
  const [prevCountries, latest] = await db.batch([
    db.prepare('SELECT country, last_update_at FROM feed_countries WHERE provider = ?').bind(provider),
    db.prepare('SELECT country, torn_item_id, qty, price, last_published_restock FROM feed_latest WHERE provider = ?').bind(provider),
  ]);
  const lastUpdate = new Map((prevCountries!.results as any[]).map((r) => [r.country, r.last_update_at as number]));
  const current = new Map((latest!.results as any[]).map((r) => [`${r.country}:${r.torn_item_id}`, r]));

  const writes: D1PreparedStatement[] = [];
  let seen = 0;
  for (const c of countries) {
    const prevUpdate = lastUpdate.get(c.country);
    if (prevUpdate !== undefined && c.update <= prevUpdate) continue; // no new report for this country
    seen++;
    writes.push(
      db.prepare(
        `INSERT INTO feed_countries (provider, country, last_update_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (provider, country) DO UPDATE SET last_update_at = excluded.last_update_at`,
      ).bind(provider, c.country, c.update),
    );
    for (const s of c.items) {
      if (!recordAll && !TRACKED_ITEM_IDS.has(s.tornItemId)) continue;
      const cur = current.get(`${s.country}:${s.tornItemId}`);
      const changed = !cur || cur.qty !== s.qty || cur.price !== s.price;
      const newPublished = s.nextRestock !== null && cur?.last_published_restock !== s.nextRestock;
      if (changed) {
        writes.push(
          db.prepare(
            `INSERT INTO feed_runs (provider, country, torn_item_id, qty, price, first_seen_at, prev_last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).bind(provider, s.country, s.tornItemId, s.qty, s.price, s.t, cur ? (prevUpdate ?? null) : null),
        );
      }
      if (newPublished) {
        writes.push(
          db.prepare(`INSERT INTO published_predictions (source, country, torn_item_id, as_of, predicted_at) VALUES (?, ?, ?, ?, ?)`).bind(
            provider, s.country, s.tornItemId, s.t, s.nextRestock,
          ),
        );
      }
      if (changed || newPublished) {
        writes.push(
          db.prepare(
            `INSERT INTO feed_latest (provider, country, torn_item_id, qty, price, last_published_restock) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT (provider, country, torn_item_id) DO UPDATE SET qty = excluded.qty, price = excluded.price,
               last_published_restock = COALESCE(excluded.last_published_restock, feed_latest.last_published_restock)`,
          ).bind(provider, s.country, s.tornItemId, s.qty, s.price, s.nextRestock ?? cur?.last_published_restock ?? null),
        );
      }
    }
  }
  if (writes.length) await db.batch(writes);
  return { countries: seen, changes: writes.length };
}
