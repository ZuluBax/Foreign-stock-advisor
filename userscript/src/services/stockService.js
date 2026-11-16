// Reads stock data from OUR Worker only (never torn.com), with a small in-memory cache so
// re-renders and quick country switches don't re-request. Concurrent calls share one request.

// Full item details (prediction, price history, accuracy) are re-read every 5 min, not every 30 s tick.
// 2026-09-26: with 1–2 players the database read 1.56M rows in 24 h (free limit 5M/day), mostly from
// /api/item every 30 s (~450 rows each). The live stock number doesn't wait: withLatestRow copies it from
// the stock list, which still refreshes every 30 s.
export const ITEM_TTL_MS = 5 * 60_000;

import { withWaitAim } from '../util/waitAim.js';

/** maxWaitMin: reads the player's "Max wait abroad" each call, so a Settings change applies without a new request. */
export function createStockService({ api, now = () => Date.now(), ttlMs = 60_000, itemTtlMs = ITEM_TTL_MS, maxWaitMin = () => 0 }) {
  const cache = new Map(); // key -> { at, value } | { promise }
  let lastFresh = { at: 0, value: null, promise: null }; // last refresh(); kept apart so invalidate() can't drop it
  // What Torn's own abroad shop page showed the player: { countryId, at, items: Map(id -> { qty, price }) }.
  // 2026-09-26: Japan Xanax restocked 2,334 at ~13:32, was down to 15 when the player landed at 13:32:47
  // and 0 by 13:33:12 — but the panel still said 2,334: our feed is ~1 min behind and the panel polls
  // every 30 s. Standing in the shop, the page itself is the freshest truth.
  let pageShop = null;

  /** Newest wins: the shop page's numbers replace the server's only when the page was read later. */
  function withPage(country) {
    if (!country || !pageShop || pageShop.countryId !== country.id || pageShop.at <= (country.updatedAt ?? 0)) return country;
    return {
      ...country,
      updatedAt: pageShop.at,
      stale: false,
      fromPage: true,
      items: country.items.map((i) => {
        const seen = pageShop.items.get(i.id);
        return seen ? { ...i, qty: seen.qty, price: seen.price, blip: false } : i;
      }),
    };
  }

  /** A cached item detail with the newest stock number from the (fresher) stock list. */
  function withLatestRow(detail, countryId, itemId) {
    const list = cache.get('stock:all')?.value ?? lastFresh.value;
    const country = list?.countries?.find((c) => c.id === countryId);
    const row = country?.items?.find((i) => i.id === Number(itemId));
    if (!detail?.current || !row || !(country.updatedAt > (detail.current.seenAt ?? 0))) return detail;
    const { blip: _oldBlip, ...current } = detail.current;
    return {
      ...detail,
      current: { ...current, qty: row.qty, price: row.price, seenAt: country.updatedAt, stale: !!country.stale, ...(row.blip ? { blip: true } : {}) },
      price: detail.price ? { ...detail.price, current: row.price } : detail.price,
    };
  }

  function itemWithPage(detail, countryId, itemId) {
    const seen = pageShop?.countryId === countryId ? pageShop.items.get(Number(itemId)) : null;
    if (!detail?.current || !seen || pageShop.at <= (detail.current.seenAt ?? 0)) return detail;
    return {
      ...detail,
      current: { ...detail.current, qty: seen.qty, price: seen.price, seenAt: pageShop.at, stale: false, blip: false, fromPage: true },
      price: detail.price ? { ...detail.price, current: seen.price } : detail.price,
    };
  }

  async function cached(key, load, ttl = ttlMs) {
    const hit = cache.get(key);
    if (hit?.promise) return hit.promise;
    if (hit && now() - hit.at < ttl) return hit.value;
    const promise = load().then(
      (value) => {
        cache.set(key, { at: now(), value });
        return value;
      },
      (err) => {
        // Keep the last good value on screen if we have one; otherwise surface the error.
        if (hit && 'value' in hit) {
          cache.set(key, hit);
          return hit.value;
        }
        cache.delete(key);
        throw err;
      },
    );
    cache.set(key, { ...hit, promise });
    return promise;
  }

  return {
    /**
     * { id, updatedAt, stale, items: [{ id, name, qty, price }] }
     * One request fetches every country (small), so switching country is instant afterwards.
     */
    async country(countryId) {
      const res = await cached('stock:all', () => api.stock());
      return withPage(res.countries?.find((c) => c.id === countryId) ?? null);
    },
    /** When the server's recorder last saved (same single request as country()); null if unknown. */
    async recorderLastRunAt() {
      const res = await cached('stock:all', () => api.stock());
      return Number.isFinite(res.recorderLastRunAt) ? res.recorderLastRunAt : null;
    },
    /** Since when the recorder's YATA requests have been failing (same request); null when they work. */
    async recorderFeedFailingSince() {
      const res = await cached('stock:all', () => api.stock());
      return Number.isFinite(res.recorderFeedFailingSince) ? res.recorderFeedFailingSince : null;
    },
    /** Every country (same single request as country()). */
    async all() {
      const res = await cached('stock:all', () => api.stock());
      return (res.countries ?? []).map(withPage);
    },
    /** Restock predictions for all empty shelves; the server shares one answer for 5 min. */
    predictions() {
      if (!api.predictions) return Promise.resolve(null);
      return cached('predictions', () => api.predictions(), 5 * 60_000).then((res) => (Array.isArray(res?.shelves)
        ? { ...res, shelves: res.shelves.map((s) => ({ ...s, prediction: withWaitAim(s.prediction, maxWaitMin()) })) }
        : res));
    },
    /** How long stock lasted after every shelf's recent restocks (free); the server shares one answer for 5 min. */
    shelfLives() {
      return api.shelfLives ? cached('shelfLives', () => api.shelfLives(), 5 * 60_000) : Promise.resolve(null);
    },
    /** Full /api/item payload (lite: no price history — for background alerts). */
    item(countryId, itemId, { lite = false } = {}) {
      return cached(`item:${countryId}:${itemId}${lite ? ':lite' : ''}`, () => api.item(countryId, itemId, { lite }), lite ? ttlMs : itemTtlMs)
        .then((d) => itemWithPage(withLatestRow(d, countryId, itemId), countryId, itemId))
        .then((d) => (d?.prediction ? { ...d, prediction: withWaitAim(d.prediction, maxWaitMin()) } : d));
    },
    /**
     * The player is looking at this country's shop on Torn (read off the page, never fetched).
     * Returns true when the numbers changed, so the caller only redraws when there's something new.
     */
    observeShop(countryId, items, at = now()) {
      const map = new Map(items.map((i) => [i.id, { qty: i.qty, price: i.price }]));
      const same = pageShop?.countryId === countryId && pageShop.items.size === map.size
        && [...map].every(([id, v]) => pageShop.items.get(id)?.qty === v.qty && pageShop.items.get(id)?.price === v.price);
      // Torn's shop updates stock live without a reload (owner, 2026-09-26: Japan Xanax counts down as it
      // sells), so every real change arrives here at once. Unchanged numbers still keep their FIRST-seen
      // time: a hidden, throttled tab may stop redrawing, and must not keep beating newer feed data.
      if (same) return false;
      pageShop = { countryId, at, items: map };
      return true;
    },
    /** Whole-site accuracy; changes slowly, so cached 5 minutes. */
    accuracy() {
      return api.accuracy ? cached('accuracy', () => api.accuracy(), 5 * 60_000) : Promise.resolve(null);
    },
    /**
     * Fetch the stock list NOW, skipping this cache and any browser/HTTP cache (unique URL), and keep
     * it for the calls that follow. For restock alerts, where every stale minute counts (2026-09-25:
     * a restock at 18:34 was only alerted ~18:36 — cache ages stacked on top of the feed's own delay).
     */
    // reuseWithinMs: the panel and the alerts both refresh every 30 s; a fresh copy fetched by one
    // a few seconds earlier is good enough for the other, so they don't double the server requests.
    async refresh({ reuseWithinMs = 0 } = {}) {
      if (lastFresh.promise) return lastFresh.promise;
      if (reuseWithinMs > 0 && lastFresh.value && now() - lastFresh.at < reuseWithinMs) {
        cache.set('stock:all', { at: lastFresh.at, value: lastFresh.value });
        return lastFresh.value;
      }
      lastFresh.promise = api.stock(undefined, { fresh: true }).then(
        (value) => {
          lastFresh = { at: now(), value, promise: null };
          cache.set('stock:all', { at: lastFresh.at, value });
          return value;
        },
        (err) => {
          lastFresh.promise = null;
          throw err;
        },
      );
      return lastFresh.promise;
    },
    /**
     * Drops cached answers so the next reads go to the server. Full item details are kept (they have
     * their own itemTtlMs) unless `items: true`.
     */
    invalidate({ items = false } = {}) {
      for (const [k, v] of cache) if (!v.promise && (items || !k.startsWith('item:') || k.endsWith(':lite'))) cache.delete(k);
    },
  };
}
