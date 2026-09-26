// Data retention (owner decision 2026-09-25): trip reports are deleted automatically after 28 days.
// Players are told this in the panel's key/privacy box and the GreasyFork description — keep them in
// sync if this changes.

import type { Env } from '../env';

export const TRIP_REPORT_RETENTION_DAYS = 28;
// Once a day at 03:11 UTC: minute-of-day 191 (191 % 5 === 1), a slot no other cron job uses
// (see the timetable in feeds.ts). A missed run only delays deletion by a day.
export const RETENTION_MINUTE_OF_DAY = 3 * 60 + 11;

export const retentionDue = (now: number) => Math.floor(now / 60_000) % 1440 === RETENTION_MINUTE_OF_DAY;

/** Deletes trip reports older than the retention period. Returns how many were removed. */
export async function deleteOldTripReports(env: Env, now = Date.now()): Promise<number> {
  const cutoff = now - TRIP_REPORT_RETENTION_DAYS * 86_400_000;
  const res = await env.DB.prepare('DELETE FROM trip_reports WHERE created_at < ?').bind(cutoff).run();
  return res.meta?.changes ?? 0;
}
