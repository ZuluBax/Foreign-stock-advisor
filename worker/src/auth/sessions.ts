import type { Env } from '../env';
import { HttpError } from '../lib/http';
import { hmacSha256Hex, randomToken, sha256Hex } from '../lib/crypto';
import { fetchTornIdentity } from './tornClient';

const DAY_MS = 86_400_000;
const API_KEY_RE = /^[A-Za-z0-9]{16}$/;

export interface AuthedUser {
  userId: number;
  tornUserId: number;
  isAdmin: boolean;
}

/**
 * Everything is free for everyone (owner decision 2026-10-07: Premium removed). Userscripts up to
 * v0.25.x still hide features unless they see this, so sign-in answers keep sending it.
 * Safe to drop once GreasyFork installs are all on v0.26+.
 */
export const LEGACY_PLAN = { subscriptionStatus: 'premium', subscriptionExpiresAt: null, promo: false } as const;

const inList = (list: string | undefined, tornUserId: number) =>
  (list ?? '').split(',').map((x) => Number(x.trim())).includes(tornUserId);

/** Admins (ADMIN_TORN_IDS) may read /api/admin/summary. */
export const isAdmin = (env: Env, tornUserId: number) => inList(env.ADMIN_TORN_IDS, tornUserId);

function requirePepper(env: Env): string {
  // Fail closed: without a pepper we'd be storing weak hashes.
  if (!env.API_KEY_PEPPER || env.API_KEY_PEPPER.length < 32) {
    throw new HttpError(500, 'server_misconfigured', 'Server is not configured.');
  }
  return env.API_KEY_PEPPER;
}

/**
 * Validates a Torn API key with Torn, upserts the user, stores only a keyed hash of
 * the key, and issues a session token. The raw key is never persisted.
 */
export async function exchangeApiKey(env: Env, apiKey: unknown, now = Date.now(), fetcher: typeof fetch = fetch) {
  if (typeof apiKey !== 'string' || !API_KEY_RE.test(apiKey)) {
    throw new HttpError(400, 'bad_key_format', 'A Torn API key is 16 letters/numbers.');
  }
  const pepper = requirePepper(env);
  const identity = await fetchTornIdentity(env.TORN_API_BASE, apiKey, fetcher);
  const keyHash = await hmacSha256Hex(pepper, apiKey);

  const user = await env.DB.prepare(
    `INSERT INTO users (torn_user_id, created_at, last_seen_at) VALUES (?1, ?2, ?2)
     ON CONFLICT (torn_user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at
     RETURNING id`,
  )
    .bind(identity.tornUserId, now)
    .first<{ id: number }>();
  if (!user) throw new HttpError(500, 'db_error', 'Could not save account.');

  const token = randomToken();
  const ttlDays = Number(env.SESSION_TTL_DAYS) || 30;
  await env.DB.batch([
    // A key that moved owners (regenerated/reassigned) follows its new owner.
    env.DB.prepare(
      `INSERT INTO api_keys (user_id, key_hash, created_at, last_used_at) VALUES (?1, ?2, ?3, ?3)
       ON CONFLICT (key_hash) DO UPDATE SET user_id = excluded.user_id, last_used_at = excluded.last_used_at, revoked_at = NULL`,
    ).bind(user.id, keyHash, now),
    env.DB.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_used_at) VALUES (?1, ?2, ?3, ?4, ?3)`).bind(
      await sha256Hex(token),
      user.id,
      now,
      now + ttlDays * DAY_MS,
    ),
  ]);

  return { token, user: { tornUserId: identity.tornUserId, ...LEGACY_PLAN, isAdmin: isAdmin(env, identity.tornUserId) } };
}

/** Resolves `Authorization: Bearer <token>` to a user, or throws 401. */
export async function authenticate(env: Env, req: Request, now = Date.now()): Promise<AuthedUser> {
  const header = req.headers.get('Authorization') ?? '';
  const match = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(header);
  if (!match) throw new HttpError(401, 'unauthorized', 'Sign in required.');
  const tokenHash = await sha256Hex(match[1]!);
  const row = await env.DB.prepare(
    `SELECT s.user_id, s.expires_at, s.last_used_at, u.torn_user_id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
  )
    .bind(tokenHash)
    .first<{ user_id: number; expires_at: number; last_used_at: number; torn_user_id: number }>();
  if (!row || row.expires_at <= now) throw new HttpError(401, 'unauthorized', 'Session expired. Sign in again.');

  // Throttle bookkeeping writes to once a minute per session.
  if (now - row.last_used_at > 60_000) {
    await env.DB.batch([
      env.DB.prepare(`UPDATE sessions SET last_used_at = ? WHERE token_hash = ?`).bind(now, tokenHash),
      env.DB.prepare(`UPDATE users SET last_seen_at = ? WHERE id = ?`).bind(now, row.user_id),
    ]);
  }
  return { userId: row.user_id, tornUserId: row.torn_user_id, isAdmin: isAdmin(env, row.torn_user_id) };
}
