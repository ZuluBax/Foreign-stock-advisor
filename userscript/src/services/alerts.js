// Watched-item alerts. Runs in every Torn tab, but a shared lock in GM storage means only one tab
// checks per cycle and each alert is sent once. Only our own Worker is contacted.
//
//   🟢 restocked       — free: from the all-countries stock list the panel already uses (cheap). Only for
//                        the country you're standing in (owner, 2026-09-29): from Torn or anywhere else,
//                        the shelf is usually sold out again before you could get there.
//   🚨 time to leave   — needs a prediction, fetched at most every 30 min per watched empty
//                        shelf (lite item call; every 5 min in the last 20 min before leaving), never
//                        every minute, to keep D1 reads low. One per empty spell. Sent at the time
//                        that lands at the shelf's measured aim (+1..+5) after the predicted restock (landingWindow).
//   ⏰ restock soon    — already standing in that country (owner, 2026-09-28): HEADS_UP_MIN before
//                        the predicted restock, so there's time to get the cash ready. Replaces "time to
//                        leave" for that country — you're already there.

import { planFlight, nextReachableRestock } from '../../../prediction-engine/src/flight.ts';
import { tctWithLocal } from '../util/time.js';

const STATE_KEY = 'tfsfa.alerts.v1';
const LOCK_KEY = 'tfsfa.alerts.lock.v1';
// 30 s (was 60 until 2026-09-25): a restock alert could lag ~2 min behind the restock. Each check is one
// small /api/stock call however many items are watched. Browsers may still slow timers in hidden tabs.
export const CHECK_EVERY_MS = 30_000;
const PREDICTION_REFRESH_MS = 30 * 60_000;
const NEAR_DEPARTURE_MS = 20 * 60_000;
const NEAR_DEPARTURE_REFRESH_MS = 5 * 60_000;
const FORGET_SENT_AFTER_MS = 2 * 86_400_000;
// After a restock alert, no second one for the same shelf for this long: the shop page (instant) and the
// feed (~1 min behind, can still say 0 for a moment) would otherwise both report the same restock.
const RESTOCK_QUIET_MS = 10 * 60_000;
export const MAX_WATCHES = 10;
export const HEADS_UP_MIN = 10;

function emptyState() {
  return { seen: {}, sent: {}, preds: {}, restockAt: {} };
}

/**
 * @param {object} deps
 * @param {{ country(id): Promise<any>, item(c, i, o?): Promise<any> }} deps.stock
 * @param {{ load(): any }} deps.prefs
 * @param {{ get(k, d): any, set(k, v): void }} deps.storage  GM storage (shared by all tabs)
 * @param {(title: string, text: string) => void} deps.notify
 * @param {(countryId: string, method: string) => number} deps.flightMinutesFor
 * @param {(countryId: string) => { name: string } | null} deps.getDestination
 * @param {() => boolean} [deps.inAir]  true while the player's flight is in the air
 * @param {() => string | null} [deps.abroadIn]  the country the player is standing in, if abroad
 */
export function createAlerter({ stock, prefs, storage, notify, flightMinutesFor, getDestination, inAir = () => false, abroadIn = () => null, now = () => Date.now(), tabId = Math.random().toString(36).slice(2) }) {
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
  function refreshAfterMs(p, flightMinutes, here) {
    if (!p?.prediction) return PREDICTION_REFRESH_MS;
    const t = now();
    if (here) {
      // Abroad: the "restock soon" alert time is what has to stay fresh.
      const alertAt = p.prediction.optimal - HEADS_UP_MIN * 60_000;
      return alertAt - t < NEAR_DEPARTURE_MS ? NEAR_DEPARTURE_REFRESH_MS : PREDICTION_REFRESH_MS;
    }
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
    // In the air nothing can be bought, so a "restocked" alert is noise (owner, 2026-09-28), and no one can
    // leave, so "time to leave" waits too (2026-09-29). The shelf is still tracked (st.seen), so a restock
    // that happened mid-flight doesn't alert late after landing.
    const flying = inAir();
    const standingIn = flying ? null : abroadIn();
    // One fresh stock read per check; every country() below reuses it. The panel refreshes on its
    // own 30 s timer too — a copy it fetched in the last 20 s is fresh enough here.
    try {
      await stock.refresh?.({ reuseWithinMs: 20_000 });
    } catch {
      // Network hiccup: country() below falls back to the last good copy or skips this cycle.
    }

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
      const here = w.country === standingIn; // never true while flying
      if (prevQty === 0 && qty > 0 && here && !recentlyAlerted(st, key) && once(st, `restock:${key}:${country.updatedAt}`)) {
        st.restockAt[key] = now();
        notify(`🟢 ${row.name} restocked — ${place}`, `${row.qty.toLocaleString('en-US')} in stock at $${row.price.toLocaleString('en-US')}.`);
      }

      if (qty > 0) {
        delete st.preds[key];
        continue;
      }
      // No one can take off mid-flight, so "time to leave" waits too (owner, 2026-09-29). Skipping here
      // also skips the prediction fetch, saving server reads for the whole flight.
      if (flying) continue;
      const flightMinutes = flightMinutesFor(w.country, method);
      let p = st.preds[key];
      if (!p || now() - p.fetchedAt > refreshAfterMs(p, flightMinutes, here)) {
        try {
          const d = await stock.item(w.country, w.itemId, { lite: true });
          // leaveSent survives a refresh: the new prediction can move a few minutes, and that must
          // not produce a second "leave" alert for the same empty spell.
          p = st.preds[key] = { fetchedAt: now(), prediction: d?.prediction ?? null, cycle: d?.stats?.cycle ?? null, leaveSent: p?.leaveSent ?? false, soonSent: p?.soonSent ?? false };
        } catch {
          continue;
        }
      }
      if (!p.prediction) continue; // No history yet: restock alerts only
      if (here) {
        const minsLeft = Math.round((p.prediction.optimal - now()) / 60_000);
        // A restock later than guessed still gets its heads-up; one far past the guess isn't "soon" any more.
        if (!p.soonSent && minsLeft <= HEADS_UP_MIN && minsLeft >= -HEADS_UP_MIN) {
          p.soonSent = true;
          notify(`⏰ ${row.name} restock soon — ${place}`, `${minsLeft > 0 ? `Predicted in about ${minsLeft} min` : 'Due now'} (≈ ${tctWithLocal(p.prediction.optimal)}). Get your cash ready.`);
        }
        continue;
      }
      if (p.leaveSent) continue;
      const plan = planFlight({ prediction: p.prediction, flightMinutes, now: now() });
      if (plan.state === 'FLIGHT_WINDOW_OPEN' && now() >= plan.departOptimal) {
        p.leaveSent = true;
        notify(`🚨 Time to leave for ${place} — ${row.name}`, `Fly now to land ${tctWithLocal(plan.arriveIfLeaveNow)}, ${plan.arriveIfLeaveNow < p.prediction.optimal ? 'a little before (you chose to wait)' : 'just after'} the predicted restock (≈ ${tctWithLocal(p.prediction.optimal)}).`);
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

  function recentlyAlerted(st, key) {
    return now() - (st.restockAt[key] ?? 0) < RESTOCK_QUIET_MS;
  }

  /**
   * The player is looking at this country's shop (read off Torn's page by main.js). A watched item going
   * 0 -> in stock here is the restock itself, about a minute before our feed shows it (idea: Travel Stock
   * Alert, GreasyFork 572795). Shelves sold out within ~1 min on Tourism Day 2026-09-26, so that minute
   * matters. The page doesn't know about blips (a few stray units), so a rare false alert is possible.
   */
  function onShopPage(countryId, items) {
    const watches = (prefs.load().watches ?? []).filter((w) => w.country === countryId);
    if (!watches.length) return;
    const st = load();
    const place = getDestination(countryId)?.name ?? countryId;
    for (const w of watches) {
      const it = items.find((i) => i.id === w.itemId);
      if (!it) continue;
      const key = `${countryId}:${w.itemId}`;
      const prevQty = st.seen[key];
      st.seen[key] = it.qty;
      if (prevQty === 0 && it.qty > 0 && !recentlyAlerted(st, key)) {
        st.restockAt[key] = now();
        notify(`🟢 ${it.name || w.name || 'Watched item'} restocked — ${place}`,
          `${it.qty.toLocaleString('en-US')} in stock at $${it.price.toLocaleString('en-US')} (seen on the shop page you have open).`);
      }
    }
    storage.set(STATE_KEY, st);
  }

  return { check, onShopPage };
}
