// Restock sightings (owner decision 2026-09-29): the abroad shop page the player has open shows a shelf
// go from 0 to in stock — live, since Torn updates that page without a reload. "It was 0 at 10:56:50 and
// 1,659 at 10:57:05" pins the restock far tighter than the feed, so we send it (under the "Share trip
// reports" switch) and the server uses it when the feed saw the same restock (collector/sightings.ts).

import { createSendQueue } from './sendQueue.js';

// Only a change seen soon after the last "0" narrows anything; the server trusts brackets up to 5 min.
const MAX_BRACKET_MS = 5 * 60_000;
const PENDING_KEY = 'tfsfa.pendingSightings.v1';
const MAX_PENDING = 20;
const MAX_PENDING_AGE_MS = 30 * 60_000; // the server's limit (SIGHTING.lookbackMs)

/**
 * Remembers what the open shop page last showed, per item, and when that was last confirmed.
 * observe() is called on every page read (Torn's live updates, plus a regular re-read) and returns the
 * restocks just seen: [{ country, itemId, emptyAt, stockedAt, qty }].
 */
export function createSightingWatcher() {
  let shop = null; // { countryId, items: Map(itemId -> { qty, at }) }
  return {
    observe(countryId, items, t) {
      // A different shop (or the first look): nothing to compare with yet.
      if (shop?.countryId !== countryId) shop = { countryId, items: new Map() };
      const seen = [];
      for (const i of items) {
        const prev = shop.items.get(i.id);
        if (prev && prev.qty === 0 && i.qty > 0 && t - prev.at <= MAX_BRACKET_MS) {
          seen.push({ country: countryId, itemId: i.id, emptyAt: prev.at, stockedAt: t, qty: i.qty });
        }
        shop.items.set(i.id, { qty: i.qty, at: t });
      }
      return seen;
    },
  };
}

export function createSightingReporter({ api, prefs, storage, now = () => Date.now() }) {
  return createSendQueue({ key: PENDING_KEY, max: MAX_PENDING, maxAgeMs: MAX_PENDING_AGE_MS, timeOf: (r) => r.stockedAt, post: (r) => api.reportSighting(r), prefs, storage, now });
}
