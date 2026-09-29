// Flight tracker (2026-09-25, owner idea): where the player's current flight lands, and how its
// landing time lines up with the restock guess there. Pure functions; main.js and the panel wire them up.

import { DESTINATIONS } from '../config/destinations.js';
import { landingWindow } from '../../../prediction-engine/src/flight.ts';

export const HOME = 'torn';
// A Travel Agency pick only explains a flight if it was made shortly before that flight left.
const PICK_BEFORE_DEPARTURE_MS = 60 * 60_000;
const PICK_AFTER_DEPARTURE_MS = 5 * 60_000; // clock drift between the pick and Torn's countdown
const MAX_RESTOCKS_AHEAD = 3; // same limit as nextReachableRestock

const countryIdFor = (name) => DESTINATIONS.find((d) => d.name.toLowerCase() === String(name ?? '').toLowerCase())?.id ?? null;

/**
 * Merge the Travel Agency's "Country - City" list into the known city map { cityLowercase: countryId }.
 * Returns the new map, or null when nothing new was learned (so callers can skip a save).
 */
export function learnCities(known, list) {
  const next = { ...(known ?? {}) };
  let changed = false;
  for (const { countryName, city } of list) {
    const id = countryIdFor(countryName);
    const key = city.toLowerCase();
    if (id && next[key] !== id) {
      next[key] = id;
      changed = true;
    }
  }
  return changed ? next : null;
}

/**
 * Facts about a flight read from Torn's in-flight page ({ from, to, remainingMs }):
 * { countryId, method, departedAt }. countryId is 'torn' for a flight home, null when the city isn't
 * known yet (the player hasn't opened the Travel Agency since installing). method/departedAt come
 * from the Travel Agency pick, only when that pick matches this flight.
 */
export function resolveFlight({ flight, cities, lastPick, now }) {
  const to = String(flight.to ?? '').trim();
  const countryId = to.toLowerCase() === 'torn' ? HOME : (cities ?? {})[to.toLowerCase()] ?? null;
  let method = null;
  let departedAt = null;
  if (countryId && countryId !== HOME && lastPick?.countryId === countryId && lastPick.minutes > 0) {
    const leftAt = now + flight.remainingMs - lastPick.minutes * 60_000;
    if (lastPick.at >= leftAt - PICK_BEFORE_DEPARTURE_MS && lastPick.at <= leftAt + PICK_AFTER_DEPARTURE_MS) {
      method = lastPick.method ?? null;
      departedAt = Math.round(leftAt / 1000) * 1000;
    }
  }
  return { countryId, method, departedAt };
}

/** Still in the air: currentFlight() also returns a flight for a few minutes after it lands. */
export const isInAir = (flight, now) => Boolean(flight) && now < flight.arrivalAt;

/**
 * The country a flight abroad lands in, while it's still in the air; else null (flying home, or a
 * city we can't place yet). While flying there, only that country matters (owner, 2026-09-28).
 */
export function flyingAbroadTo(flight, now) {
  return isInAir(flight, now) && flight.countryId && flight.countryId !== HOME ? flight.countryId : null;
}

/**
 * How the landing lines up with the shelf, for the in-air box:
 *   { kind: 'inStock', qty }                  — stocked right now (may sell out before landing)
 *   { kind: 'none' }                          — no restock guess to compare with
 *   { kind: 'early'|'onTime'|'late', restockAt, offsetMin, restocksAhead }
 * The restock compared is whichever projected restock (the predicted one, or up to 3 typical gaps
 * after it) is nearest the landing — a long flight can only be aiming at a later one.
 * onTime = landing inside this shelf's landing window (landingWindow: +1–4, or up to its measured aim).
 */
export function flightCheck({ arrivalAt, prediction, cycle, qty }) {
  if (qty > 0) return { kind: 'inStock', qty };
  if (!prediction || !Number.isFinite(prediction.optimal)) return { kind: 'none' };
  const gapMs = cycle?.medianMinutes > 0 ? cycle.medianMinutes * 60_000 : null;
  const win = landingWindow(prediction);
  const aim = win.aimMin * 60_000;
  let best = { k: 0, at: prediction.optimal };
  if (gapMs) {
    for (let k = 1; k <= MAX_RESTOCKS_AHEAD; k++) {
      const at = prediction.optimal + k * gapMs;
      if (Math.abs(arrivalAt - aim - at) < Math.abs(arrivalAt - aim - best.at)) best = { k, at };
    }
  }
  const offsetMin = (arrivalAt - best.at) / 60_000;
  const kind = offsetMin < win.afterMin ? 'early' : offsetMin <= win.byMin ? 'onTime' : 'late';
  return { kind, restockAt: best.at, offsetMin, restocksAhead: best.k };
}
