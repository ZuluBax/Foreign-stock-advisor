// Players' restock sightings (migration 0007) sharpening the recorder's restock times.
//
// The feed only tells us "empty at report A, stocked at report B", so a restock is recorded at the
// midpoint of A..B — often minutes of guesswork. A player with the shop page open sees it change live:
// "0 at 10:56:50, 1,659 at 10:57:05". Owner rule (2026-09-29): trust a sighting only when the feed saw the
// same restock — its bracket must overlap the feed's A..B (with a little slack for the feed's lag) — so
// one wrong or made-up report can't invent a restock or move one far. Sightings that match nothing stay
// in the table (unused) for review: they may be restocks that sold out between feed reports.

export const SIGHTING = {
  /** The page can show stock before the feed's last "0" report (feed lag ~1 min, sometimes more). */
  slackBeforeMs: 3 * 60_000,
  slackAfterMs: 60_000,
  /** A bracket wider than this isn't worth trusting over the feed. */
  maxWidthMs: 5 * 60_000,
  /** How far back the recorder looks for sightings when a shelf restocks. */
  lookbackMs: 30 * 60_000,
} as const;

export interface RecentSighting {
  id: number;
  country: string;
  itemId: number;
  emptyAt: number;
  stockedAt: number;
}

/**
 * The tightest sighting of this shelf's restock that agrees with the feed's bracket
 * (prevUpdate = feed report still showing 0, feedT = first feed report with stock), or null.
 * Only one that narrows the feed's bracket is worth using.
 */
export function matchSighting(list: RecentSighting[], country: string, itemId: number, prevUpdate: number, feedT: number): RecentSighting | null {
  const lo = prevUpdate - SIGHTING.slackBeforeMs;
  const hi = feedT + SIGHTING.slackAfterMs;
  let best: RecentSighting | null = null;
  for (const s of list) {
    if (s.country !== country || s.itemId !== itemId) continue;
    const width = s.stockedAt - s.emptyAt;
    if (width <= 0 || width > SIGHTING.maxWidthMs || width >= feedT - prevUpdate) continue;
    if (s.stockedAt < lo || s.emptyAt > hi || s.stockedAt > hi) continue;
    if (!best || width < best.stockedAt - best.emptyAt) best = s;
  }
  return best;
}

/** The restock time a sighting implies: the middle of its bracket. */
export const sightingRestockAt = (s: RecentSighting) => s.emptyAt + Math.round((s.stockedAt - s.emptyAt) / 2);

/** Unused sightings from the last SIGHTING.lookbackMs (uses idx_sightings_time). */
export async function loadRecentSightings(db: D1Database, now: number): Promise<RecentSighting[]> {
  const { results } = await db
    .prepare('SELECT id, country, torn_item_id, empty_at, stocked_at FROM restock_sightings WHERE stocked_at >= ? AND used = 0')
    .bind(now - SIGHTING.lookbackMs)
    .all<{ id: number; country: string; torn_item_id: number; empty_at: number; stocked_at: number }>();
  return results.map((r) => ({ id: r.id, country: r.country, itemId: r.torn_item_id, emptyAt: r.empty_at, stockedAt: r.stocked_at }));
}

// ---- Admin review of unused sightings (2026-09-29) ------------------------------------------------
/** A recorded restock this close to an unused sighting means the feed saw it (just didn't agree enough). */
export const NEAR_FEED_RESTOCK_MS = 10 * 60_000;

export type SightingVerdict =
  | { kind: 'waiting' } // young enough that the feed may not have reported the restock yet
  | { kind: 'too-wide' } // the player's bracket is wider than we trust
  | { kind: 'near-feed'; offMin: number } // the feed recorded a restock this many minutes away
  | { kind: 'no-feed-restock'; nearestMin: number | null }; // possibly a restock bought out between feed reports

/** Why an unused sighting wasn't used. restockTimes = the shelf's recorded restocks (ms). */
export function classifySighting(s: Pick<RecentSighting, 'emptyAt' | 'stockedAt'>, restockTimes: number[], now: number): SightingVerdict {
  if (now - s.stockedAt < SIGHTING.lookbackMs) return { kind: 'waiting' };
  if (s.stockedAt - s.emptyAt > SIGHTING.maxWidthMs) return { kind: 'too-wide' };
  const mid = sightingRestockAt(s as RecentSighting);
  let nearest: number | null = null;
  for (const t of restockTimes) if (nearest === null || Math.abs(t - mid) < Math.abs(nearest - mid)) nearest = t;
  const offMin = nearest === null ? null : Math.round((Math.abs(nearest - mid) / 60_000) * 10) / 10;
  if (nearest !== null && Math.abs(nearest - mid) <= NEAR_FEED_RESTOCK_MS) return { kind: 'near-feed', offMin: offMin! };
  return { kind: 'no-feed-restock', nearestMin: offMin };
}
