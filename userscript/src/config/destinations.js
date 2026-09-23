// Single source of truth for travel destinations on the client.
// The Worker serves the same data from D1 (GET /api/config); this copy lets the
// panel work offline / before the backend answers. Keep the two in sync via
// database/migrations/0002_seed_config.sql.
//
// flightMinutes = one-way STANDARD flight time. Values are community-known
// figures and must be re-checked in-game before Premium flight advice ships.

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

/** One-way flight duration in whole minutes for a destination + travel method. */
export function flightMinutesFor(destinationId, method = 'standard') {
  const dest = getDestination(destinationId);
  const m = TRAVEL_METHODS[method];
  if (!dest) throw new Error(`Unknown destination: ${destinationId}`);
  if (!m) throw new Error(`Unknown travel method: ${method}`);
  return Math.round(dest.flightMinutes * m.multiplier);
}
