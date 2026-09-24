// Reads stock data from OUR Worker only (never torn.com), with a small in-memory cache so
// re-renders and quick country switches don't re-request. Concurrent calls share one request.

export function createStockService({ api, now = () => Date.now(), ttlMs = 60_000 }) {
  const cache = new Map(); // key -> { at, value } | { promise }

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
      return res.countries?.find((c) => c.id === countryId) ?? null;
    },
    /** When the server's recorder last saved (same single request as country()); null if unknown. */
    async recorderLastRunAt() {
      const res = await cached('stock:all', () => api.stock());
      return Number.isFinite(res.recorderLastRunAt) ? res.recorderLastRunAt : null;
    },
    /** Every country (same single request as country()). */
    async all() {
      const res = await cached('stock:all', () => api.stock());
      return res.countries ?? [];
    },
    /** Premium restock predictions for all empty shelves; the server shares one answer for 5 min. */
    predictions() {
      return api.predictions ? cached('predictions', () => api.predictions(), 5 * 60_000) : Promise.resolve(null);
    },
    /** Full /api/item payload (lite: no price history — for background alerts). */
    item(countryId, itemId, { lite = false } = {}) {
      return cached(`item:${countryId}:${itemId}${lite ? ':lite' : ''}`, () => api.item(countryId, itemId, { lite }));
    },
    /** Whole-site accuracy; changes slowly, so cached 5 minutes. */
    accuracy() {
      return api.accuracy ? cached('accuracy', () => api.accuracy(), 5 * 60_000) : Promise.resolve(null);
    },
    invalidate() {
      for (const [k, v] of cache) if (!v.promise) cache.delete(k);
    },
  };
}
