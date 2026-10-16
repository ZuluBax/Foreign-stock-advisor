// Daily request limit per player (owner, 2026-10-16: 20 a day, reset at 00:00 TCT). Paying for more
// waits on Torn staff's answer about payments, so for now the limit only stops heavy use and keeps
// the Free-plan budget safe (docs/discord-plan.md, "Free-tier budget").
//
// Counted: answers that cost real work (/restock, /stock, /besttrips) and pressing "Remind me".
// Free: /me and /accuracy (a confused player must always be able to check their roles) and the
// item suggestions while typing.

import type { Env } from '../env';
import { hmacSha256Hex } from '../lib/crypto';
import { when } from './format';

export const DEFAULT_DAILY_LIMIT = 20;
/** Below this many left, counted answers say how many are left so the limit is never a surprise. */
const WARN_WHEN_LEFT = 5;
// Discord permission bit: server admins (the owner) are never limited.
const ADMINISTRATOR = 1n << 3n;

export const COUNTED_COMMANDS: ReadonlySet<string> = new Set(['restock', 'stock', 'besttrips']);

export interface Member {
  roles?: string[];
  permissions?: string;
  user?: { id: string };
}

export function dailyLimit(env: Env): number {
  const n = Number(env.DISCORD_DAILY_LIMIT);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_DAILY_LIMIT;
}

/** TCT (= UTC) calendar day. */
export const dayKey = (now: number) => new Date(now).toISOString().slice(0, 10);

export const nextResetAt = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
};

/** Admins and the roles in DISCORD_UNLIMITED_ROLE_IDS (mods) have no limit. */
export function isUnlimited(env: Env, member: Member): boolean {
  try {
    if (member.permissions && (BigInt(member.permissions) & ADMINISTRATOR) === ADMINISTRATOR) return true;
  } catch {
    // Not a number: treat as no special permissions.
  }
  const unlimited = (env.DISCORD_UNLIMITED_ROLE_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return unlimited.some((id) => member.roles?.includes(id));
}

// The raw Discord id is never stored for the limit. Prefixed so this hash can't match any other
// HMAC made with the same pepper (Torn API key hashes).
const userHash = async (env: Env, discordUserId: string) => (await hmacSha256Hex(env.API_KEY_PEPPER, `discord-usage:${discordUserId}`)).slice(0, 32);

export async function usedToday(env: Env, discordUserId: string, now = Date.now()): Promise<number> {
  const row = await env.DB.prepare('SELECT count FROM discord_usage WHERE user_hash = ? AND day = ?')
    .bind(await userHash(env, discordUserId), dayKey(now))
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** Adds one use and returns today's new total. One D1 row written. */
export async function countUse(env: Env, discordUserId: string, now = Date.now()): Promise<number> {
  const row = await env.DB.prepare(
    `INSERT INTO discord_usage (user_hash, day, count) VALUES (?, ?, 1)
     ON CONFLICT (user_hash, day) DO UPDATE SET count = count + 1 RETURNING count`,
  )
    .bind(await userHash(env, discordUserId), dayKey(now))
    .first<{ count: number }>();
  return row?.count ?? 1;
}

/** Deletes counts from earlier days. Returns how many rows went. */
export async function deleteOldUsage(env: Env, now = Date.now()): Promise<number> {
  const res = await env.DB.prepare('DELETE FROM discord_usage WHERE day < ?').bind(dayKey(now)).run();
  return res.meta?.changes ?? 0;
}

export const limitReached = (limit: number, now = Date.now()) =>
  [
    `🚦 You've used all **${limit}** of today's requests.`,
    `They reset at ${when(nextResetAt(now))}.`,
    '-# `/me` and `/accuracy` are always free.',
  ].join('\n');

/** "-# 3 of 20 requests left today." once a player is close to the limit, else null. */
export function leftNote(used: number, limit: number): string | null {
  const left = Math.max(0, limit - used);
  return left <= WARN_WHEN_LEFT ? `-# ${left} of ${limit} requests left today.` : null;
}
