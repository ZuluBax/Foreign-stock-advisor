// "⏰ Remind me" (owner, 2026-10-16): a button under a /restock "Leave at" answer. Pressing it saves a
// reminder; the reminder cron DMs the player at the START of their leave window with a FRESH answer,
// so a prediction that moved since they asked still gives the right time.
//
// Limits keep this inside the Free plan: pressing counts as one daily request (usage.ts), at most
// MAX_ACTIVE waiting per player, and at most SEND_PER_RUN DMs a minute.

import type { Env } from '../env';
import { destination } from './commands';
import { when } from './format';
import { restockReply } from './answers';
import { deleteOldUsage } from './usage';
import type { PlayerTravel } from './playerRoles';
import type { SendDm } from './rest';
import { MAX_WAIT_CHOICES } from '../../../userscript/src/util/waitAim.js';

/** Its own cron trigger, so DMs get their own invocation and CPU budget apart from the feed recorder. */
export const REMINDER_CRON = '*/1 * * * *';

export const MAX_ACTIVE = 3;
// A leave window closer than this isn't worth a reminder: the answer already says go soon.
const MIN_LEAD_MS = 2 * 60_000;
const MAX_AHEAD_MS = 24 * 3_600_000;
// A DM this late is useless (the leave window is ~4 min wide), so stop retrying.
const GIVE_UP_AFTER_MS = 15 * 60_000;
// 2 Discord calls per DM; keeps a run well under Discord's rate limits and the Worker subrequest cap.
const SEND_PER_RUN = 10;
// Once a day at 00:05 TCT, clear yesterday's request counts.
const CLEANUP_MINUTE_OF_DAY = 5;

const ID_PREFIX = 'remind';
export const ComponentType = { ACTION_ROW: 1, BUTTON: 2 } as const;
const SECONDARY = 2;

/** True when a reminder for this time can be offered at all. */
export const canRemind = (remindAt: number | null, now = Date.now()): remindAt is number =>
  remindAt !== null && remindAt - now >= MIN_LEAD_MS && remindAt - now <= MAX_AHEAD_MS;

/**
 * The button row under an answer. custom_id carries everything needed, so pressing needs no lookup.
 * With a "Max wait abroad" the wait is a 5th part; without one the id keeps the old 4-part form.
 */
export function remindButton(country: string, itemId: number, remindAt: number, set = false, maxWaitMin = 0) {
  return [
    {
      type: ComponentType.ACTION_ROW,
      components: [
        {
          type: ComponentType.BUTTON,
          style: SECONDARY,
          emoji: { name: '⏰' },
          label: set ? 'Reminder set' : 'Remind me',
          custom_id: `${ID_PREFIX}:${country}:${itemId}:${Math.round(remindAt / 1000)}${maxWaitMin ? `:${maxWaitMin}` : ''}`,
          disabled: set,
        },
      ],
    },
  ];
}

export interface RemindRequest {
  country: string;
  itemId: number;
  remindAt: number;
  /** The answer's "Max wait abroad" (0 = don't wait; buttons from before 2026-11-17 have none). */
  maxWaitMin: number;
}

/** Reads a button's custom_id; null for anything that isn't a valid remind button. */
export function parseRemindId(customId: string | undefined): RemindRequest | null {
  const parts = (customId ?? '').split(':');
  if ((parts.length !== 4 && parts.length !== 5) || parts[0] !== ID_PREFIX || !destination(parts[1]!)) return null;
  const itemId = Number(parts[2]);
  const sec = Number(parts[3]);
  const maxWaitMin = parts.length === 5 ? Number(parts[4]) : 0;
  if (!Number.isInteger(itemId) || itemId <= 0 || !Number.isInteger(sec)) return null;
  if (!(MAX_WAIT_CHOICES as readonly number[]).includes(maxWaitMin)) return null;
  return { country: parts[1]!, itemId, remindAt: sec * 1000, maxWaitMin };
}

export async function activeCount(env: Env, discordUserId: string, except?: { country: string; itemId: number }): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM discord_reminders WHERE discord_user_id = ? AND NOT (country = ? AND torn_item_id = ?)',
  )
    .bind(discordUserId, except?.country ?? '', except?.itemId ?? -1)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Saves (or moves) the player's reminder for this shelf. */
export async function saveReminder(env: Env, discordUserId: string, travel: PlayerTravel, r: Omit<RemindRequest, 'maxWaitMin'> & { maxWaitMin?: number }, now = Date.now()): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO discord_reminders (discord_user_id, country, torn_item_id, travel_method, travel_book, remind_at, created_at, max_wait_min)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (discord_user_id, country, torn_item_id) DO UPDATE SET
       travel_method = excluded.travel_method, travel_book = excluded.travel_book, remind_at = excluded.remind_at,
       created_at = excluded.created_at, max_wait_min = excluded.max_wait_min`,
  )
    .bind(discordUserId, r.country, r.itemId, travel.method, travel.travelBook ? 1 : 0, r.remindAt, now, r.maxWaitMin ?? 0)
    .run();
}

export const reminderSetNote = (remindAt: number) =>
  `⏰ **Reminder set.** I'll DM you at ${when(remindAt)}.\n-# Only works if DMs from server members are on (server name → Privacy Settings).`;

interface ReminderRow {
  discord_user_id: string;
  country: string;
  torn_item_id: number;
  travel_method: string;
  travel_book: number;
  remind_at: number;
  max_wait_min: number;
}

/**
 * The DM: a header plus the same answer /restock would give right now, or `moveTo` when the fresh
 * prediction puts the leave window later (the restock moved): then we wait instead of DMing early.
 */
async function reminderText(env: Env, r: ReminderRow, now: number): Promise<{ text: string } | { moveTo: number }> {
  const dest = destination(r.country);
  const head = `⏰ **Reminder: your ${dest?.flag ?? ''} ${dest?.name ?? r.country} trip**`;
  try {
    const travel = { method: r.travel_method, travelBook: r.travel_book === 1, methodChosen: true };
    const fresh = await restockReply(env, travel, r.country, String(r.torn_item_id), now, r.max_wait_min ?? 0);
    if (canRemind(fresh.remindAt, now)) return { moveTo: fresh.remindAt };
    return { text: `${head}\n${fresh.text}`.slice(0, 2000) };
  } catch (err) {
    // Data down: the planned time is still the best we have.
    console.warn('reminder refresh failed', err instanceof Error ? err.message : String(err));
    return { text: `${head}\nYour leave window starts now (planned ${when(r.remind_at)}). I couldn't refresh the prediction, so check \`/restock\` before you go.` };
  }
}

const deleteReminder = (env: Env, r: ReminderRow) =>
  env.DB.prepare('DELETE FROM discord_reminders WHERE discord_user_id = ? AND country = ? AND torn_item_id = ?')
    .bind(r.discord_user_id, r.country, r.torn_item_id)
    .run();

export interface ReminderRunStats {
  sent: number;
  blocked: number;
  retry: number;
  expired: number;
  /** The restock moved later, so the reminder was moved instead of sent. */
  moved: number;
  usageDeleted: number;
}

/** Every minute: DM the players whose leave window has started. */
export async function sendDueReminders(env: Env, send: SendDm | null, now = Date.now()): Promise<ReminderRunStats> {
  const stats: ReminderRunStats = { sent: 0, blocked: 0, retry: 0, expired: 0, moved: 0, usageDeleted: 0 };
  if (Math.floor(now / 60_000) % 1440 === CLEANUP_MINUTE_OF_DAY) stats.usageDeleted = await deleteOldUsage(env, now);

  // Too late to be useful: drop without sending (covers a long Discord or Worker outage).
  const expired = await env.DB.prepare('DELETE FROM discord_reminders WHERE remind_at < ?').bind(now - GIVE_UP_AFTER_MS).run();
  stats.expired = expired.meta?.changes ?? 0;
  if (!send) return stats; // no bot token: buttons aren't offered, nothing to send

  const { results } = await env.DB.prepare('SELECT * FROM discord_reminders WHERE remind_at <= ? ORDER BY remind_at LIMIT ?')
    .bind(now, SEND_PER_RUN)
    .all<ReminderRow>();
  for (const r of results) {
    let outcome;
    try {
      const msg = await reminderText(env, r, now);
      if ('moveTo' in msg) {
        await env.DB.prepare('UPDATE discord_reminders SET remind_at = ? WHERE discord_user_id = ? AND country = ? AND torn_item_id = ?')
          .bind(msg.moveTo, r.discord_user_id, r.country, r.torn_item_id)
          .run();
        stats.moved++;
        continue;
      }
      outcome = await send(r.discord_user_id, msg.text);
    } catch (err) {
      console.warn('reminder DM network error', err instanceof Error ? err.message : String(err));
      outcome = 'retry' as const;
    }
    stats[outcome === 'sent' ? 'sent' : outcome]++;
    if (outcome === 'retry') break; // rate-limited or Discord trouble: try the rest next minute
    await deleteReminder(env, r);
  }
  return stats;
}
