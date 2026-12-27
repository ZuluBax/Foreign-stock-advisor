// Data retention (owner decision 2026-09-25): trip reports are deleted automatically after 28 days.
// Restock sightings (2026-09-29) are shared under the same switch and kept for the same 28 days.
// Players are told this in the panel's key/privacy box and the GreasyFork description — keep them in
// sync if this changes.

import type { Env } from '../env';

export const TRIP_REPORT_RETENTION_DAYS = 28;
// Once a day at 03:11 UTC: minute-of-day 191 (191 % 5 === 1), a slot no other cron job uses
// (see the timetable in feeds.ts). A missed run only delays deletion by a day.
export const RETENTION_MINUTE_OF_DAY = 3 * 60 + 11;

export const retentionDue = (now: number) => Math.floor(now / 60_000) % 1440 === RETENTION_MINUTE_OF_DAY;

/** Deletes trip reports and restock sightings older than the retention period. Returns how many were removed. */
export async function deleteOldTripReports(env: Env, now = Date.now()): Promise<number> {
  const cutoff = now - TRIP_REPORT_RETENTION_DAYS * 86_400_000;
  const [trips, sightings] = await env.DB.batch([
    env.DB.prepare('DELETE FROM trip_reports WHERE created_at < ?').bind(cutoff),
    env.DB.prepare('DELETE FROM restock_sightings WHERE created_at < ?').bind(cutoff),
  ]);
  return (trips!.meta?.changes ?? 0) + (sightings!.meta?.changes ?? 0);
}

/**
 * Deletes sign-in sessions past their expiry (30 days). An expired session can never be used again, so
 * keeping it only holds a player's data longer than needed (UK GDPR storage limitation, docs/COMPLIANCE.md).
 */
export async function deleteExpiredSessions(env: Env, now = Date.now()): Promise<number> {
  const res = await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run();
  return res.meta?.changes ?? 0;
}

// Owner decision 2026-12-09: a player record (Torn ID + key hash) is deleted 30 days after last use. A sign-in
// only lasts 30 days and trip reports 28, so by then nothing still needs it; the player just signs in again.
export const INACTIVE_USER_DAYS = 30;

/** Deletes players unused for INACTIVE_USER_DAYS with no valid sign-in, plus everything linked to them. */
export async function deleteInactiveUsers(env: Env, now = Date.now()): Promise<number> {
  const cutoff = now - INACTIVE_USER_DAYS * 86_400_000;
  const gone = `SELECT u.id FROM users u WHERE u.last_seen_at < ?1
    AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?2)`;
  // One batch = one transaction, so a player can't be half-deleted. Linked rows first (foreign keys).
  const results = await env.DB.batch([
    env.DB.prepare(`DELETE FROM sessions WHERE user_id IN (${gone})`).bind(cutoff, now),
    env.DB.prepare(`DELETE FROM api_keys WHERE user_id IN (${gone})`).bind(cutoff, now),
    env.DB.prepare(`DELETE FROM trip_reports WHERE user_id IN (${gone})`).bind(cutoff, now),
    env.DB.prepare(`DELETE FROM restock_sightings WHERE user_id IN (${gone})`).bind(cutoff, now),
    env.DB.prepare(`UPDATE stock_observations SET observer_user_id = NULL WHERE observer_user_id IN (${gone})`).bind(cutoff, now),
    env.DB.prepare(`DELETE FROM users WHERE id IN (${gone})`).bind(cutoff, now),
  ]);
  return results.at(-1)!.meta?.changes ?? 0;
}

// Owner decision 2026-12-26: raw feed history (feed_runs) is kept 28 days. No live route reads further back than
// the last day (routes/stock.ts price lookback); older rows only feed owner analysis, which works from a local
// export (scripts/export-d1.mjs). Without this the table grows for ever and fills the free database.
export const FEED_RUNS_RETENTION_DAYS = 28;
// Deleting counts as rows written (and index writes), and the free plan allows 100k a day shared with the
// recorder. So a run removes at most MAX_CHUNKS x CHUNK rows; a big backlog clears over several days.
export const FEED_RUNS_CHUNK = 1000;
export const FEED_RUNS_MAX_CHUNKS = 20;

/**
 * Deletes feed_runs older than the retention period. Rows are written oldest-first (id rises with time), so it
 * walks up from the lowest id in small id ranges. That reads about as many rows as it deletes; a plain
 * "WHERE first_seen_at < ?" would scan the whole table every day (no index starts with first_seen_at).
 * Returns how many rows were removed.
 */
export async function deleteOldFeedRuns(env: Env, now = Date.now(), maxChunks = FEED_RUNS_MAX_CHUNKS): Promise<number> {
  const cutoff = now - FEED_RUNS_RETENTION_DAYS * 86_400_000;
  let deleted = 0;
  for (let i = 0; i < maxChunks; i++) {
    const oldest = await env.DB.prepare('SELECT id, first_seen_at FROM feed_runs ORDER BY id LIMIT 1').first<{ id: number; first_seen_at: number }>();
    if (!oldest || oldest.first_seen_at >= cutoff) break;
    const res = await env.DB.prepare('DELETE FROM feed_runs WHERE id >= ?1 AND id < ?1 + ?2 AND first_seen_at < ?3')
      .bind(oldest.id, FEED_RUNS_CHUNK, cutoff)
      .run();
    deleted += res.meta?.changes ?? 0;
  }
  return deleted;
}
