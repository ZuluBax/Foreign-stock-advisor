// Reads stock data from OUR Worker only (never torn.com), with a small in-memory cache so
// re-renders and quick country switches don't re-request. Concurrent calls share one request.

export function createStockService({ api, now = () => Date.now(), ttlMs = 60_000 }) {
  const cache = new Map(); // key -> { at, value } | { promise }

  async function cached(key, load) {
    const hit = cache.get(key);
    if (hit?.promise) return hit.promise;
    if (hit && now() - hit.at < ttlMs) return hit.value;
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
    /** Full /api/item payload. */
    item(countryId, itemId) {
      return cached(`item:${countryId}:${itemId}`, () => api.item(countryId, itemId));
    },
    invalidate() {
      for (const [k, v] of cache) if (!v.promise) cache.delete(k);
    },
  };
}
