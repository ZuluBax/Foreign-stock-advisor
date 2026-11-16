// "Best trips right now": every item in every country that should still be on the shelf when you
// land if you leave NOW, ranked by profit per hour of flying. Pure: data in, list out.
//
//   profit per item = Torn market value × (1 − chosen selling fee) − price abroad (what you keep)
//   profit per trip = profit per item × units (what's on the shelf, up to the carry limit)
//   hours           = there-and-back flight time
//
// In stock now → kept only if it's likely to last until you land (owner request 2026-09-27: Japan
// Xanax sold out in ~1.5 min after some restocks, so "in stock now" alone sent people to empty shelves).
// Sold out now → only with a restock prediction where leaving NOW lands 1–4 min after the
// predicted restock (LANDING_WINDOW: never wait abroad with cash, never land to an empty shelf),
// and the stock is likely to last those minutes. LOW-confidence predictions are left out, like planFlight.
//
// "Likely" = chanceStillStocked ≥ MIN_LANDING_CHANCE, from how long stock lasted after recent restocks.
// Each row's stockCheck says how sure we are:
//   'likely'  — enough history, chance ≥ MIN_LANDING_CHANCE
//   'steady'  — no sell-out on record for this shelf at all (it never runs out): safe
//   'unknown' — too little history to say; listed after every checked row (owner decision 2026-09-27)

import { profitAfterFee } from './profit.js';
import { landingWindow } from '../../../prediction-engine/src/flight.ts';
import { chanceStillStocked } from '../../../prediction-engine/src/depletion.ts';

/** Same line as the item card's green "chance of stock" band. */
export const MIN_LANDING_CHANCE = 0.7;

/**
 * @param {object} o
 * @param {{ id: string, stale?: boolean, items: { id: number, name: string, qty: number, price: number, marketPrice: number|null }[] }[]} o.countries
 * @param {Map<string, { prediction: { optimal: number, earliest: number, latest: number }, confidence: string }>|null} o.predictions  key "country:itemId"
 * @param {Map<string, { lives: number[], lastRestockAt: number }>|null} o.shelfLives  key "country:itemId"; null = not loaded
 *   (every row is then 'unknown'). A loaded map without a shelf means it has never sold out on record.
 * @param {(countryId: string, method: string) => number} o.flightMinutesFor
 */
export function bestTrips({ countries, predictions = null, shelfLives = null, method, capacity = null, now, flightMinutesFor, limit = 10, fee = 0 }) {
  const cap = Number.isInteger(capacity) && capacity > 0 ? capacity : null;
  const rows = [];
  for (const c of countries ?? []) {
    // Old data can't tell us what's on the shelf now; better to leave it out than to guess.
    if (c.stale) continue;
    let flight;
    try {
      flight = flightMinutesFor(c.id, method);
    } catch {
      continue; // a country we don't have flight times for
    }
    const arrive = now + flight * 60_000;
    for (const it of c.items ?? []) {
      const each = profitAfterFee(it.marketPrice, it.price, fee); // what you keep per item after the chosen fee
      if (each === null || each <= 0) continue;
      const key = `${c.id}:${it.id}`;
      const history = shelfLives ? shelfLives.get(key) ?? null : undefined; // undefined = not loaded
      let kind;
      let units;
      let restockAt = null;
      let confidence = null;
      let check;
      if (it.qty > 0) {
        kind = 'in-stock';
        units = cap ? Math.min(it.qty, cap) : null;
        // How far into this restock's life we are now, and will be on landing (same as the item card).
        const already = history ? Math.max(0, (now - history.lastRestockAt) / 60_000) : 0;
        check = history === null ? { stockCheck: 'steady', landingChance: null } : landingCheck(history, already + flight, already);
      } else {
        const p = predictions?.get(key);
        if (!p?.prediction || p.confidence === 'LOW') continue;
        const landMin = (arrive - p.prediction.optimal) / 60_000; // minutes after the predicted restock
        const win = landingWindow(p.prediction); // this shelf's own landing window (measured aim)
        if (landMin < win.afterMin || landMin > win.byMin) continue; // not a "leave now" trip
        kind = 'restock';
        units = cap; // flying for the restock: plan for a full load
        restockAt = p.prediction.optimal;
        confidence = p.confidence;
        // No lives on record for a shelf that's empty now: can't say how long a restock lasts.
        // Landing before the restock (a chosen wait) = there when it lands: judge stock from minute 0.
        check = landingCheck(history ?? undefined, Math.max(0, landMin), 0);
      }
      if (check === null) continue; // likely gone by the time you land
      const hours = (2 * flight) / 60;
      const trip = units ? each * units : null;
      rows.push({
        country: c.id,
        itemId: it.id,
        name: it.name,
        each,
        units,
        trip,
        perHour: Math.round((trip ?? each) / hours),
        perHourIsPerItem: trip === null,
        flightMinutes: flight,
        arriveAt: arrive,
        qty: it.qty,
        lowStock: kind === 'in-stock' && cap !== null && it.qty < cap,
        kind,
        restockAt,
        confidence,
        ...check,
      });
    }
  }
  // Checked rows first, then the ones we couldn't check; each group by profit per hour.
  const unsure = (r) => (r.stockCheck === 'unknown' ? 1 : 0);
  return rows.sort((a, b) => unsure(a) - unsure(b) || b.perHour - a.perHour).slice(0, limit);
}

/** { stockCheck, landingChance } for a shelf's history, or null when it's likely sold out by then. */
function landingCheck(history, afterMin, alreadyMin) {
  const c = history?.lives?.length ? chanceStillStocked(history.lives, afterMin, alreadyMin) : null;
  if (!c) return { stockCheck: 'unknown', landingChance: null };
  return c.chance >= MIN_LANDING_CHANCE ? { stockCheck: 'likely', landingChance: c.chance } : null;
}
