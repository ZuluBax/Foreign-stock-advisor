// Single source of truth for travel destinations on the client.
// The Worker serves the same data from D1 (GET /api/config); this copy lets the
// panel work offline / before the backend answers. Keep the two in sync via
// database/migrations/0002_seed_config.sql.
//
// flightMinutes = one-way STANDARD flight time (same as FLIGHT_TABLE.standard; kept in sync with the
// server's destinations table, migration 0005). All flight types: FLIGHT_TABLE below.

export const TRAVEL_METHODS = Object.freeze({
  standard: { label: 'Standard' },
  airstrip: { label: 'Airstrip' },
  private: { label: 'Private (WLT)' },
  business: { label: 'Business class' },
});

// Exact one-way minutes per flight type, from the Torn wiki's "Flight Information (Without Book)"
// table (wiki.torn.com/wiki/Travel, read 2026-09-23; times changed June 2026 for Travel 2.0).
// Standard and Airstrip also match the owner's own Travel Agency exactly. Stored per type rather
// than as multipliers: real times have seconds, so "Standard x 0.5" was a minute off for Private
// on 5 destinations. A travel book (~25% faster) or other perks are picked up by the learning below.
export const FLIGHT_TABLE = Object.freeze({
  standard: { mex: 24, cay: 33, can: 39, haw: 127, uni: 151, arg: 158, swi: 166, jap: 213, chi: 229, uae: 257, sou: 282 },
  airstrip: { mex: 17, cay: 23, can: 27, haw: 89, uni: 106, arg: 111, swi: 116, jap: 149, chi: 160, uae: 180, sou: 197 },
  private: { mex: 12, cay: 17, can: 19, haw: 63, uni: 75, arg: 79, swi: 83, jap: 107, chi: 114, uae: 128, sou: 141 },
  business: { mex: 7, cay: 10, can: 12, haw: 38, uni: 45, arg: 47, swi: 50, jap: 64, chi: 69, uae: 77, sou: 85 },
});

export const DESTINATIONS = Object.freeze([
  { id: 'mex', name: 'Mexico', flag: '🇲🇽', flightMinutes: 24 },
  { id: 'cay', name: 'Cayman Islands', flag: '🇰🇾', flightMinutes: 33 },
  { id: 'can', name: 'Canada', flag: '🇨🇦', flightMinutes: 39 },
  { id: 'haw', name: 'Hawaii', flag: '🏝️', flightMinutes: 127 },
  { id: 'uni', name: 'United Kingdom', flag: '🇬🇧', flightMinutes: 151 },
  { id: 'arg', name: 'Argentina', flag: '🇦🇷', flightMinutes: 158 },
  { id: 'swi', name: 'Switzerland', flag: '🇨🇭', flightMinutes: 166 },
  { id: 'jap', name: 'Japan', flag: '🇯🇵', flightMinutes: 213 },
  { id: 'chi', name: 'China', flag: '🇨🇳', flightMinutes: 229 },
  { id: 'uae', name: 'UAE', flag: '🇦🇪', flightMinutes: 257 },
  { id: 'sou', name: 'South Africa', flag: '🇿🇦', flightMinutes: 282 },
]);

export function getDestination(id) {
  return DESTINATIONS.find((d) => d.id === id) ?? null;
}

// The player's OWN flight times, read from Torn's Travel Agency page ({ method: { destId: minutes } }).
// Needed because real times can differ from the table above: checked 2026-09-23 on the owner's
// account, every Standard time was ~5% shorter (e.g. Japan 3h33m, not 3h45m) — a travel perk or a
// change on Torn's side. Airstrip matched 0.7 x Standard exactly.
let learned = {};

/** Load the times learned so far (from prefs). */
export function setLearnedFlightTimes(times) {
  learned = times && typeof times === 'object' ? times : {};
}

/**
 * How the player's real times compare with the table: the median of every learned time divided by
 * the table's time for it. 1 when nothing is learned yet. Kept between 0.5 and 1.5 so a misread can't
 * produce something silly.
 */
function personalFactor() {
  const ratios = [];
  for (const [method, byDest] of Object.entries(learned)) {
    for (const [id, minutes] of Object.entries(byDest ?? {})) {
      const table = FLIGHT_TABLE[method]?.[id];
      if (table && Number.isFinite(minutes) && minutes > 0) ratios.push(minutes / table);
    }
  }
  if (!ratios.length) return 1;
  ratios.sort((a, b) => a - b);
  const mid = ratios.length >> 1;
  const median = ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
  return Math.min(1.5, Math.max(0.5, median));
}

/**
 * One-way flight duration in whole minutes for a destination + travel method: the player's own time
 * if they've viewed it in the Travel Agency, else the table adjusted by what their other times showed.
 */
export function flightMinutesFor(destinationId, method = 'standard') {
  const dest = getDestination(destinationId);
  const m = TRAVEL_METHODS[method];
  if (!dest) throw new Error(`Unknown destination: ${destinationId}`);
  if (!m) throw new Error(`Unknown travel method: ${method}`);
  const seen = learned[method]?.[destinationId];
  if (Number.isInteger(seen) && seen > 0) return seen;
  const factor = personalFactor();
  return factor === 1 ? FLIGHT_TABLE[method][destinationId] : Math.round(FLIGHT_TABLE[method][destinationId] * factor);
}
