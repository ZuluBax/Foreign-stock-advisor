// Single source of truth for travel destinations on the client.
// The Worker serves the same data from D1 (GET /api/config); this copy lets the
// panel work offline / before the backend answers. Keep the two in sync via
// database/migrations/0002_seed_config.sql.
//
// flightMinutes = one-way STANDARD flight time with no perks (community table). Players with travel
// perks fly faster, so the panel learns each player's real times from the Travel Agency page (see
// flightMinutesFor below and docs/torn-pages.md). Values are community-known
// figures; the Airstrip 0.7 multiplier was confirmed in-game 2026-09-23 (Private/Business unconfirmed).

export const TRAVEL_METHODS = Object.freeze({
  standard: { label: 'Standard', multiplier: 1.0 },
  airstrip: { label: 'Airstrip', multiplier: 0.7 },
  private: { label: 'Private (WLT)', multiplier: 0.5 },
  business: { label: 'Business class', multiplier: 0.3 },
});

export const DESTINATIONS = Object.freeze([
  { id: 'mex', name: 'Mexico', flag: '🇲🇽', flightMinutes: 26 },
  { id: 'cay', name: 'Cayman Islands', flag: '🇰🇾', flightMinutes: 35 },
  { id: 'can', name: 'Canada', flag: '🇨🇦', flightMinutes: 41 },
  { id: 'haw', name: 'Hawaii', flag: '🏝️', flightMinutes: 134 },
  { id: 'uni', name: 'United Kingdom', flag: '🇬🇧', flightMinutes: 159 },
  { id: 'arg', name: 'Argentina', flag: '🇦🇷', flightMinutes: 167 },
  { id: 'swi', name: 'Switzerland', flag: '🇨🇭', flightMinutes: 175 },
  { id: 'jap', name: 'Japan', flag: '🇯🇵', flightMinutes: 225 },
  { id: 'chi', name: 'China', flag: '🇨🇳', flightMinutes: 242 },
  { id: 'uae', name: 'UAE', flag: '🇦🇪', flightMinutes: 271 },
  { id: 'sou', name: 'South Africa', flag: '🇿🇦', flightMinutes: 297 },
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
    const mult = TRAVEL_METHODS[method]?.multiplier;
    for (const [id, minutes] of Object.entries(byDest ?? {})) {
      const dest = getDestination(id);
      if (mult && dest && Number.isFinite(minutes) && minutes > 0) ratios.push(minutes / (dest.flightMinutes * mult));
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
  return Math.round(dest.flightMinutes * m.multiplier * personalFactor());
}
