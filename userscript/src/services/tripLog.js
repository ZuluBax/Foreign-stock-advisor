// Personal trip history, kept in this browser (GM storage). Landings are ALSO sent to our server as
// trip reports when the player's "share trip reports" switch is on (tripReporter.js) — this log itself
// never leaves the browser.
// Fed by what the player's own Torn pages show: landing abroad (shop page) and flights (in-flight page).

import { DESTINATIONS } from '../config/destinations.js';

const LOG_KEY = 'tfsfa.trips.v1';
export const MAX_ENTRIES = 100;
const SAME_LANDING_MS = 30 * 60_000; // reloading the shop within 30 min is the same landing
const SAME_FLIGHT_MS = 2 * 60_000; // arrival estimates for one flight drift by seconds
const SHOW_AFTER_LANDING_MS = 10 * 60_000; // keep the in-air box a little after landing ("Landed 18:37")
const LANDING_MATCH_MS = 60 * 60_000; // shop opened up to an hour after landing still belongs to that flight
// Going home isn't always logged (the flight page may never be seen), so a landing stops counting as
// "still abroad" after this long. Waiting abroad for a restock rarely takes more than ~2–3 h.
const ABROAD_MAX_MS = 6 * 60 * 60_000;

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

    /**
     * In flight (route + time left). One entry per flight. Extra facts from main.js when known:
     * countryId (where it lands; 'torn' for home), method and departedAt (from the Travel Agency pick).
     */
    recordFlight(flight) {
      const list = load();
      const arrivalAt = now() + flight.remainingMs;
      const same = list.find((e) => e.type === 'flight' && e.from === flight.from && e.to === flight.to && Math.abs(e.arrivalAt - arrivalAt) < SAME_FLIGHT_MS);
      if (same) {
        // Learned more since it was first seen (e.g. the city's country): fill gaps, never overwrite.
        const add = Object.fromEntries(['countryId', 'method', 'departedAt'].filter((k) => same[k] == null && flight[k] != null).map((k) => [k, flight[k]]));
        if (!Object.keys(add).length) return false;
        Object.assign(same, add);
        save(list);
        return true;
      }
      list.push({
        type: 'flight', at: now(), from: flight.from, to: flight.to, arrivalAt,
        countryId: flight.countryId ?? null, method: flight.method ?? null, departedAt: flight.departedAt ?? null,
      });
      save(list);
      return true;
    },

    /** The flight still in the air (or landed in the last few minutes), else null. */
    currentFlight() {
      const last = load().at(-1);
      if (!last || last.type !== 'flight') return null; // a landing logged after it means it's over
      return now() - last.arrivalAt <= SHOW_AFTER_LANDING_MS ? last : null;
    },

    /** The country the player is standing in: landed there (shop page seen), no flight logged since. */
    abroadIn() {
      const last = load().at(-1);
      if (!last || last.type !== 'landed' || !last.countryId) return null;
      return now() - last.at <= ABROAD_MAX_MS ? last.countryId : null;
    },

    /** The latest flight, if it brought the player to countryId and landed up to an hour ago. */
    flightInto(countryId) {
      const f = [...load()].reverse().find((e) => e.type === 'flight');
      if (!f || !countryId || f.countryId !== countryId) return null;
      const since = now() - f.arrivalAt;
      return since >= -SAME_FLIGHT_MS && since <= LANDING_MATCH_MS ? f : null;
    },
  };
}
