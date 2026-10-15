// One-way flight minutes for a Discord player: Torn's table for their travel role, made faster by a
// travel book. The userscript learns each player's real times instead; the bot can't see Torn pages.

import { FLIGHT_TABLE } from '../../../userscript/src/config/destinations.js';
import type { PlayerTravel } from './playerRoles';

/**
 * A travel book makes flights ~25% shorter (owner, 2026-10-15: use 25%). If players report leave
 * times that are consistently off for book owners, this is the number to correct.
 */
export const BOOK_FACTOR = 0.75;

const TABLE = FLIGHT_TABLE as Record<string, Record<string, number>>;

/** Whole minutes, or null for a country/method we have no time for. */
export function flightMinutes(countryId: string, travel: Pick<PlayerTravel, 'method' | 'travelBook'>): number | null {
  const base = TABLE[travel.method]?.[countryId];
  if (!base) return null;
  return Math.max(1, Math.round(travel.travelBook ? base * BOOK_FACTOR : base));
}
