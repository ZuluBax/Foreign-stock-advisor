// Sends trip reports (a landing abroad: when, how, and what was on the shelves) to our server, when
// the player is signed in and their "share trip reports" switch is on. Owner decision 2026-09-25: kept
// in the browser (tripLog) AND sent here. A report that fails to send is kept and retried on the next
// landing or page load, briefly — the server refuses reports older than 6 hours anyway.

import { createSendQueue } from './sendQueue.js';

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
  return createSendQueue({ key: PENDING_KEY, max: MAX_PENDING, maxAgeMs: MAX_PENDING_AGE_MS, timeOf: (r) => r.seenAt, post: (r) => api.reportTrip(r), prefs, storage, now });
}
