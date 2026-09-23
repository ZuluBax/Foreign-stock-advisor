// Personal trip history, kept ONLY in this browser (GM storage) — never sent to our server.
// Fed by what the player's own Torn pages show: landing abroad (shop page) and flights (in-flight page).

import { DESTINATIONS } from '../config/destinations.js';

const LOG_KEY = 'tfsfa.trips.v1';
export const MAX_ENTRIES = 100;
const SAME_LANDING_MS = 30 * 60_000; // reloading the shop within 30 min is the same landing
const SAME_FLIGHT_MS = 2 * 60_000; // arrival estimates for one flight drift by seconds

const countryIdFor = (name) => DESTINATIONS.find((d) => d.name.toLowerCase() === String(name ?? '').toLowerCase())?.id ?? null;

export function createTripLog(storage, now = () => Date.now()) {
  const load = () => {
    const v = storage.get(LOG_KEY, []);
    return Array.isArray(v) ? v : [];
  };
  const save = (list) => storage.set(LOG_KEY, list.slice(-MAX_ENTRIES));

  return {
    entries: () => load(),
    clear: () => storage.set(LOG_KEY, []),

    /** Landed abroad (shop page seen). Returns true if a new entry was added. */
    recordLanding(shop) {
      const list = load();
      const countryId = countryIdFor(shop.countryName);
      const last = [...list].reverse().find((e) => e.type === 'landed');
      if (last && last.countryName === shop.countryName && now() - last.at < SAME_LANDING_MS) return false;
      list.push({
        type: 'landed',
        at: now(),
        countryId,
        countryName: shop.countryName,
        capacity: shop.capacity,
        // What was on the shelves when you arrived (compact: id, qty, price).
        items: shop.items.map((i) => [i.id, i.qty, i.price]),
      });
      save(list);
      return true;
    },

    /** In flight (route + time left). One entry per flight. */
    recordFlight(flight) {
      const list = load();
      const arrivalAt = now() + flight.remainingMs;
      const same = list.find((e) => e.type === 'flight' && e.from === flight.from && e.to === flight.to && Math.abs(e.arrivalAt - arrivalAt) < SAME_FLIGHT_MS);
      if (same) return false;
      list.push({ type: 'flight', at: now(), from: flight.from, to: flight.to, arrivalAt });
      save(list);
      return true;
    },
  };
}
