// POST /api/sightings — a signed-in player's userscript saw a shelf restock on the shop page it has open
// (see migration 0007 and collector/sightings.ts). The body comes from a userscript anyone can edit, so
// everything is checked here, and the recorder only trusts a sighting the feed agrees with.

import type { Env } from '../env';
import type { AuthedUser } from '../auth/sessions';
import { HttpError, json } from '../lib/http';
import { SIGHTING } from '../collector/sightings';

const COUNTRIES = new Set(['mex', 'cay', 'can', 'haw', 'uni', 'arg', 'swi', 'jap', 'chi', 'uae', 'sou']);
// A player standing in one shop sees a handful of restocks per visit; this is generous headroom.
const MAX_PER_DAY = 200;
// Queued sightings are retried briefly; older than this and the recorder has moved on anyway.
const MAX_AGE_MS = SIGHTING.lookbackMs;
// The same restock sent twice (a retry after a network blip) is not stored twice.
const SAME_RESTOCK_MS = 10 * 60_000;

const bad = (msg: string) => new HttpError(400, 'bad_sighting', msg);
const isInt = (v: unknown): v is number => Number.isInteger(v);

export async function reportSighting(env: Env, user: AuthedUser, body: Record<string, unknown>, now = Date.now()): Promise<Response> {
  const { country, itemId, emptyAt, stockedAt, qty } = body;
  if (typeof country !== 'string' || !COUNTRIES.has(country)) throw bad('country must be a destination id like "jap".');
  if (!isInt(itemId) || itemId <= 0 || itemId > 1e6) throw bad('itemId must be a Torn item id.');
  if (!isInt(stockedAt) || stockedAt > now + 120_000 || stockedAt < now - MAX_AGE_MS) throw bad('stockedAt must be within the last 30 minutes.');
  if (!isInt(emptyAt) || emptyAt >= stockedAt || stockedAt - emptyAt > 2 * SIGHTING.maxWidthMs) throw bad('emptyAt must be shortly before stockedAt.');
  if (!isInt(qty) || qty <= 0 || qty > 1e6) throw bad('qty must be a positive whole number.');

  const recent = await env.DB.prepare(
    `SELECT COUNT(*) AS n,
            SUM(CASE WHEN country = ?2 AND torn_item_id = ?3 AND ABS(stocked_at - ?4) < ?5 THEN 1 ELSE 0 END) AS same
     FROM restock_sightings WHERE user_id = ?1 AND created_at > ?6`,
  ).bind(user.userId, country, itemId, stockedAt, SAME_RESTOCK_MS, now - 86_400_000).first<{ n: number; same: number | null }>();
  if ((recent?.same ?? 0) > 0) return json({ ok: true, duplicate: true });
  if ((recent?.n ?? 0) >= MAX_PER_DAY) throw new HttpError(429, 'too_many_sightings', 'Too many restock sightings today.');

  await env.DB.prepare(
    `INSERT INTO restock_sightings (user_id, country, torn_item_id, empty_at, stocked_at, qty, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(user.userId, country, itemId, emptyAt, stockedAt, qty, now).run();
  return json({ ok: true });
}
