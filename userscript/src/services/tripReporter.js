// Sends trip reports (a landing abroad: when, how, and what was on the shelves) to our server, when
// the player is signed in and their "share trip reports" switch is on. Owner decision 2026-09-25: kept
// in the browser (tripLog) AND sent here. A report that fails to send is kept and retried on the next
// landing or page load, briefly — the server refuses reports older than 6 hours anyway.

const PENDING_KEY = 'tfsfa.pendingTrips.v1';
const MAX_PENDING = 10;
const MAX_PENDING_AGE_MS = 6 * 3_600_000; // matches the server's MAX_AGE_MS

/** The report body POST /api/trips expects, from a shop reading and the flight that got there. */
export function buildTripReport({ countryId, shop, flight, seenAt }) {
  return {
    country: countryId,
    method: flight?.method ?? null,
    departedAt: flight?.departedAt ?? null,
    arrivalAt: flight?.arrivalAt ?? null,
    seenAt,
    items: shop.items.map((i) => [i.id, i.qty, i.price]),
  };
}

export function createTripReporter({ api, prefs, storage, now = () => Date.now() }) {
  const pending = () => {
    const v = storage.get(PENDING_KEY, []);
    return (Array.isArray(v) ? v : []).filter((r) => now() - r.seenAt < MAX_PENDING_AGE_MS);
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
          await api.reportTrip(r);
        } catch (err) {
          // 4xx other than 429 = the server will never take it (bad/old report): drop it.
          if (!err?.status || err.status >= 500 || err.status === 429) left.push(r);
        }
      }
      storage.set(PENDING_KEY, left.slice(-MAX_PENDING));
    } finally {
      flushing = false;
    }
  }

  return {
    flush,
    /** Queue a report and try to send everything waiting. Does nothing while sharing is off. */
    async send(report) {
      if (prefs.load().shareTrips === false) return;
      storage.set(PENDING_KEY, [...pending(), report].slice(-MAX_PENDING));
      await flush();
    },
    pendingCount: () => pending().length,
  };
}
