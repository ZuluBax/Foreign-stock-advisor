// "Best trips right now": every item in every country, ranked by profit per hour of flying if the
// player leaves now. Pure: data in, list out.
//
//   profit per item = Torn market value × (1 − chosen selling fee) − price abroad (what you keep)
//   profit per trip = profit per item × units (what's on the shelf, up to the carry limit)
//   hours           = there-and-back flight time (+ any wait abroad for a predicted restock)
//
// In stock now → always considered (it may sell out while flying; low stock is flagged).
// Sold out now → only with a Premium restock prediction whose window we'd land inside of (or at most
// MAX_WAIT_MIN before the likely time). LOW-confidence predictions are left out, like planFlight does.

import { profitAfterFee } from './profit.js';

export const MAX_WAIT_MIN = 30;

/**
 * @param {object} o
 * @param {{ id: string, stale?: boolean, items: { id: number, name: string, qty: number, price: number, marketPrice: number|null }[] }[]} o.countries
 * @param {Map<string, { prediction: { optimal: number, earliest: number, latest: number }, confidence: string }>|null} o.predictions  key "country:itemId"
 * @param {(countryId: string, method: string) => number} o.flightMinutesFor
 */
export function bestTrips({ countries, predictions = null, method, capacity = null, now, flightMinutesFor, limit = 5, fee = 0 }) {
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
      let kind;
      let units;
      let waitMin = 0;
      let restockAt = null;
      let confidence = null;
      if (it.qty > 0) {
        kind = 'in-stock';
        units = cap ? Math.min(it.qty, cap) : null;
      } else {
        const p = predictions?.get(`${c.id}:${it.id}`);
        if (!p?.prediction || p.confidence === 'LOW') continue;
        if (arrive > p.prediction.latest) continue; // we'd land after the likely restock window
        waitMin = Math.max(0, Math.round((p.prediction.optimal - arrive) / 60_000));
        if (waitMin > MAX_WAIT_MIN) continue; // too early: better to leave later (see the item's own timing)
        kind = 'restock';
        units = cap; // flying for the restock: plan for a full load
        restockAt = p.prediction.optimal;
        confidence = p.confidence;
      }
      const hours = (2 * flight + waitMin) / 60;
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
        qty: it.qty,
        lowStock: kind === 'in-stock' && cap !== null && it.qty < cap,
        kind,
        waitMin,
        restockAt,
        confidence,
      });
    }
  }
  return rows.sort((a, b) => b.perHour - a.perHour).slice(0, limit);
}
