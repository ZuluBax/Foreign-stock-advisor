// Profit = Torn market value - what it costs abroad. "Before selling fees": we don't know Torn's
// fees for every way of selling, so we don't pretend to.

/** Profit per item, or null when there's no market value for it. */
export function profitEach(marketPrice, buyPrice) {
  if (!Number.isFinite(marketPrice) || !Number.isFinite(buyPrice) || marketPrice <= 0) return null;
  return marketPrice - buyPrice;
}

// Torn Item Market selling fees, per the owner (2026-09-23): 5% on a normal sale, or 10% when
// selling anonymously — one or the other, never both. (The Torn wiki blocks automated reads, so this
// couldn't be checked against it; change here if Torn changes them.)
export const SALE_FEE = 0.05;
export const ANON_SALE_FEE = 0.1;

/** The player's choice for trip totals (saved in prefs as tripFee). */
export const FEE_OPTIONS = Object.freeze([
  { id: 'sale', label: '5% fee', fee: SALE_FEE },
  { id: 'anon', label: '10% (anonymous)', fee: ANON_SALE_FEE },
  { id: 'none', label: 'No fee', fee: 0 },
]);
export const feeFor = (id) => (FEE_OPTIONS.find((o) => o.id === id) ?? FEE_OPTIONS[0]).fee;

/** A whole trip after a selling fee: { total, fees } (fees = what the fee takes), or null without a market value. */
export function tripAfterFee({ marketPrice, buyPrice, units, fee }) {
  if (profitEach(marketPrice, buyPrice) === null || !Number.isInteger(units) || units <= 0) return null;
  return { total: Math.round((marketPrice * (1 - fee) - buyPrice) * units), fees: Math.round(marketPrice * fee * units) };
}

/** Profit per item after a selling fee (fee taken from the sale price), or null without a market value. */
export function profitAfterFee(marketPrice, buyPrice, fee) {
  const each = profitEach(marketPrice, buyPrice);
  return each === null ? null : Math.round(marketPrice * (1 - fee) - buyPrice);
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

/**
 * Cash to carry abroad for one trip: the items you'll buy (same rule as profitPerTrip) at the TOP of
 * the likely price on arrival, so a price rise while flying doesn't leave you short. Rounded UP to the
 * next $10,000 so it's easy to withdraw. Null without a carry limit or a price.
 * Why not more: cash on you abroad can be mugged, so this is a "take this much", not "at least".
 */
export function cashToTake({ capacity, qty, price }) {
  if (!Number.isInteger(capacity) || capacity <= 0 || !Number.isFinite(price) || price <= 0) return null;
  const units = qty > 0 ? Math.min(qty, capacity) : capacity;
  return { units, price, total: Math.ceil((units * price) / 10_000) * 10_000 };
}

/** A capacity the player typed: whole number 1..500, else null. */
export function parseCapacity(raw) {
  const n = Number(String(raw).trim());
  return Number.isInteger(n) && n >= 1 && n <= 500 ? n : null;
}
