// A small "send to our server, keep and retry if it fails" queue, shared by trip reports and restock
// sightings. Only runs while the player is signed in and their "share trip reports" switch is on.
// Kept briefly: the server refuses reports older than its own limit anyway.

/**
 * @param {object} o
 * @param {string} o.key         GM storage key for the waiting items
 * @param {number} o.max         keep at most this many waiting
 * @param {number} o.maxAgeMs    drop items older than this (match the server's limit)
 * @param {(item: any) => number} o.timeOf  when the item happened (ms)
 * @param {(item: any) => Promise<any>} o.post  sends one item
 */
export function createSendQueue({ key, max, maxAgeMs, timeOf, post, prefs, storage, now = () => Date.now() }) {
  const pending = () => {
    const v = storage.get(key, []);
    return (Array.isArray(v) ? v : []).filter((r) => now() - timeOf(r) < maxAgeMs);
  };
  const enabled = () => prefs.load().shareTrips !== false && Boolean(prefs.getToken());
  let flushing = false;

  async function flush() {
    if (flushing || !enabled()) return;
    flushing = true;
    try {
      const left = [];
      for (const r of pending()) {
        try {
          await post(r);
        } catch (err) {
          // 4xx other than 429 = the server will never take it (bad/old item): drop it.
          if (!err?.status || err.status >= 500 || err.status === 429) left.push(r);
        }
      }
      storage.set(key, left.slice(-max));
    } finally {
      flushing = false;
    }
  }

  return {
    flush,
    /** Queue an item and try to send everything waiting. Does nothing while sharing is off. */
    async send(item) {
      if (prefs.load().shareTrips === false) return;
      storage.set(key, [...pending(), item].slice(-max));
      await flush();
    },
    pendingCount: () => pending().length,
  };
}
