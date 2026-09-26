// POST /api/trips — a signed-in player's userscript reports a landing abroad (see migration 0006).
// Everything is checked here: the body comes from a userscript anyone can edit.

import type { Env } from '../env';
import type { AuthedUser } from '../auth/sessions';
import { HttpError, json } from '../lib/http';

const COUNTRIES = new Set(['mex', 'cay', 'can', 'haw', 'uni', 'arg', 'swi', 'jap', 'chi', 'uae', 'sou']);
const METHODS = new Set(['standard', 'airstrip', 'private', 'business']);
const MAX_ITEMS = 60; // a shop page lists ~20 items; generous headroom, bounded row size
// The shortest round trip (Mexico, Business) is ~14 min, so nobody honest lands 60+ times a day.
const MAX_PER_DAY = 60;
const SAME_LANDING_MS = 30 * 60_000; // matches the userscript's own dedupe window
const MAX_AGE_MS = 6 * 3_600_000; // queued reports are retried, but not days later
const MAX_FLIGHT_MS = 6 * 3_600_000; // longest flight (South Africa, Standard) is 4h42m

const optTime = (v: unknown, name: string, now: number): number | null => {
  if (v === null || v === undefined) return null;
  if (!Number.isInteger(v) || (v as number) < now - 24 * 3_600_000 || (v as number) > now + MAX_FLIGHT_MS) {
    throw new HttpError(400, 'bad_trip', `${name} must be a recent time in ms.`);
  }
  return v as number;
};

export async function reportTrip(env: Env, user: AuthedUser, body: Record<string, unknown>, now = Date.now()): Promise<Response> {
  const country = body.country;
  if (typeof country !== 'string' || !COUNTRIES.has(country)) throw new HttpError(400, 'bad_trip', 'country must be a destination id like "jap".');
  const method = body.method ?? null;
  if (method !== null && (typeof method !== 'string' || !METHODS.has(method))) throw new HttpError(400, 'bad_trip', 'method is not a Torn flight type.');
  const seenAt = body.seenAt;
  if (!Number.isInteger(seenAt) || (seenAt as number) > now + 120_000 || (seenAt as number) < now - MAX_AGE_MS) {
    throw new HttpError(400, 'bad_trip', 'seenAt must be within the last few hours.');
  }
  const arrivalAt = optTime(body.arrivalAt, 'arrivalAt', now);
  const departedAt = optTime(body.departedAt, 'departedAt', now);
  if (arrivalAt !== null && departedAt !== null && (departedAt >= arrivalAt || arrivalAt - departedAt > MAX_FLIGHT_MS)) {
    throw new HttpError(400, 'bad_trip', 'departedAt must be before arrivalAt, within one flight.');
  }
  const items = body.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) throw new HttpError(400, 'bad_trip', `items must list 1–${MAX_ITEMS} shelves.`);
  const clean = items.map((i) => {
    if (!Array.isArray(i) || i.length !== 3 || !i.every((n) => Number.isInteger(n) && n >= 0 && n <= 1e10) || i[0] === 0) {
      throw new HttpError(400, 'bad_trip', 'each item must be [itemId, qty, price] (whole numbers).');
    }
    return i as [number, number, number];
  });

  const recent = await env.DB.prepare(
    `SELECT COUNT(*) AS n, SUM(CASE WHEN country = ?2 AND seen_at > ?3 THEN 1 ELSE 0 END) AS same
     FROM trip_reports WHERE user_id = ?1 AND seen_at > ?4`,
  ).bind(user.userId, country, (seenAt as number) - SAME_LANDING_MS, now - 86_400_000).first<{ n: number; same: number | null }>();
  // Same landing sent twice (retry after a network blip): fine, nothing to do.
  if ((recent?.same ?? 0) > 0) return json({ ok: true, duplicate: true });
  if ((recent?.n ?? 0) >= MAX_PER_DAY) throw new HttpError(429, 'too_many_trips', 'Too many trip reports today.');

  await env.DB.prepare(
    `INSERT INTO trip_reports (user_id, country, method, departed_at, arrival_at, seen_at, items_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(user.userId, country, method, departedAt, arrivalAt, seenAt, JSON.stringify(clean), now).run();
  return json({ ok: true });
}
