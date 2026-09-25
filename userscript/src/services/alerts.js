// Watched-item alerts. Runs in every Torn tab, but a shared lock in GM storage means only one tab
// checks per cycle and each alert is sent once. Only our own Worker is contacted.
//
//   🟢 restocked       — free: from the all-countries stock list the panel already uses (cheap).
//   🚨 time to leave   — Premium: needs a prediction, fetched at most every 30 min per watched empty
//                        shelf (lite item call; every 5 min in the last 20 min before leaving), never
//                        every minute, to keep D1 reads low. One per empty spell. Sent at the time
//                        that lands 3 min after the predicted restock (LANDING_WINDOW in flight.ts).

import { planFlight, nextReachableRestock } from '../../../prediction-engine/src/flight.ts';
import { tctWithLocal } from '../util/time.js';

const STATE_KEY = 'tfsfa.alerts.v1';
const LOCK_KEY = 'tfsfa.alerts.lock.v1';
export const CHECK_EVERY_MS = 60_000;
const PREDICTION_REFRESH_MS = 30 * 60_000;
const NEAR_DEPARTURE_MS = 20 * 60_000;
const NEAR_DEPARTURE_REFRESH_MS = 5 * 60_000;
const FORGET_SENT_AFTER_MS = 2 * 86_400_000;
export const MAX_WATCHES = 10;

function emptyState() {
  return { seen: {}, sent: {}, preds: {} };
}

/**
 * @param {object} deps
 * @param {{ country(id): Promise<any>, item(c, i, o?): Promise<any> }} deps.stock
 * @param {{ load(): any }} deps.prefs
 * @param {{ get(k, d): any, set(k, v): void }} deps.storage  GM storage (shared by all tabs)
 * @param {(title: string, text: string) => void} deps.notify
 * @param {(countryId: string, method: string) => number} deps.flightMinutesFor
 * @param {(countryId: string) => { name: string } | null} deps.getDestination
 */
export function createAlerter({ stock, prefs, storage, notify, flightMinutesFor, getDestination, now = () => Date.now(), tabId = Math.random().toString(36).slice(2) }) {
  function load() {
    const s = storage.get(STATE_KEY, null);
    return s && typeof s === 'object' ? { ...emptyState(), ...s } : emptyState();
  }

  /** One tab per cycle: take the lock if it's free or stale. */
  function takeLock() {
    const lock = storage.get(LOCK_KEY, null);
    if (lock && lock.tab !== tabId && now() - lock.at < CHECK_EVERY_MS - 5_000) return false;
    storage.set(LOCK_KEY, { tab: tabId, at: now() });
    return true;
  }

  /**
   * The leave window is only 3 min wide (land 1–4 min after the restock), so a 30-min-old prediction
   * is too stale near departure: refresh every 5 min once the leave time is under 20 min away.
   */
  function refreshAfterMs(p, flightMinutes) {
    if (!p?.prediction) return PREDICTION_REFRESH_MS;
    const t = now();
    const later = nextReachableRestock({ prediction: p.prediction, cycle: p.cycle ?? null, flightMinutes, now: t });
    const leaveAt = later ? later.departOptimal : planFlight({ prediction: p.prediction, flightMinutes, now: t }).departOptimal;
    return leaveAt !== null && leaveAt > t && leaveAt - t < NEAR_DEPARTURE_MS ? NEAR_DEPARTURE_REFRESH_MS : PREDICTION_REFRESH_MS;
  }

  function once(st, id) {
    if (st.sent[id]) return false;
    st.sent[id] = now();
    return true;
  }

  async function check() {
    const watches = prefs.load().watches ?? [];
    if (!watches.length || !takeLock()) return;
    const st = load();
    const method = prefs.load().travelMethod;

    for (const w of watches) {
      const key = `${w.country}:${w.itemId}`;
      const place = getDestination(w.country)?.name ?? w.country;
      let country;
      try {
        country = await stock.country(w.country);
      } catch {
        continue; // network hiccup: try again next cycle
      }
      const row = country?.items.find((i) => i.id === w.itemId);
      if (!row) continue;

      // A blip (a few units between restocks, flagged by the server) counts as still empty: no false
      // "restocked" alert, and the time-to-leave alert keeps running.
      const qty = row.blip ? 0 : row.qty;
      const prevQty = st.seen[key];
      st.seen[key] = qty;
      if (prevQty === 0 && qty > 0 && once(st, `restock:${key}:${country.updatedAt}`)) {
        notify(`🟢 ${row.name} restocked — ${place}`, `${row.qty.toLocaleString('en-US')} in stock at $${row.price.toLocaleString('en-US')}.`);
      }

      if (qty > 0) {
        delete st.preds[key];
        continue;
      }
      const flightMinutes = flightMinutesFor(w.country, method);
      let p = st.preds[key];
      if (!p || now() - p.fetchedAt > refreshAfterMs(p, flightMinutes)) {
        try {
          const d = await stock.item(w.country, w.itemId, { lite: true });
          // leaveSent survives a refresh: the new prediction can move a few minutes, and that must
          // not produce a second "leave" alert for the same empty spell.
          p = st.preds[key] = { fetchedAt: now(), prediction: d?.prediction ?? null, cycle: d?.stats?.cycle ?? null, leaveSent: p?.leaveSent ?? false };
        } catch {
          continue;
        }
      }
      if (!p.prediction || p.leaveSent) continue; // Free users (or no history yet): restock alerts only
      const plan = planFlight({ prediction: p.prediction, flightMinutes, now: now() });
      if (plan.state === 'FLIGHT_WINDOW_OPEN' && now() >= plan.departOptimal) {
        p.leaveSent = true;
        notify(`🚨 Time to leave for ${place} — ${row.name}`, `Fly now to land ${tctWithLocal(plan.arriveIfLeaveNow)}, just after the predicted restock (≈ ${tctWithLocal(p.prediction.optimal)}).`);
      }
      // Long flight, next restock already out of reach: alert for the first later one we can still make.
      if (plan.state === 'LATE') {
        const later = nextReachableRestock({ prediction: p.prediction, cycle: p.cycle ?? null, flightMinutes, now: now() });
        if (later && now() >= later.departOptimal && now() <= later.departLatest) {
          p.leaveSent = true;
          notify(`🚨 Time to leave for ${place} — ${row.name}`, `Fly now to land ${tctWithLocal(now() + flightMinutes * 60_000)}, just after a later restock (≈ ${tctWithLocal(later.optimal)}, less certain).`);
        }
      }
    }

    for (const [id, at] of Object.entries(st.sent)) if (now() - at > FORGET_SENT_AFTER_MS) delete st.sent[id];
    storage.set(STATE_KEY, st);
  }

  return { check };
}
