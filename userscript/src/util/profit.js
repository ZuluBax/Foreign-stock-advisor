// Profit = Torn market value - what it costs abroad. "Before selling fees": we don't know Torn's
// fees for every way of selling, so we don't pretend to.

/** Profit per item, or null when there's no market value for it. */
export function profitEach(marketPrice, buyPrice) {
  if (!Number.isFinite(marketPrice) || !Number.isFinite(buyPrice) || marketPrice <= 0) return null;
  return marketPrice - buyPrice;
}

/**
 * Profit for one trip: you can only buy what's on the shelf, up to what you can carry.
 * For a sold-out shelf we plan for a full load (you'd be flying for the restock).
 */
export function profitPerTrip({ each, capacity, qty }) {
  if (each === null || !Number.isInteger(capacity) || capacity <= 0) return null;
  const units = qty > 0 ? Math.min(qty, capacity) : capacity;
  return { units, total: each * units };
}

/** A capacity the player typed: whole number 1..500, else null. */
export function parseCapacity(raw) {
  const n = Number(String(raw).trim());
  return Number.isInteger(n) && n >= 1 && n <= 500 ? n : null;
}
