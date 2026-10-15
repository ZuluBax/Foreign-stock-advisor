// /settings and /forget: a player's flight details, stored against their Discord id only.

import { FEE_IDS, MAX_CAPACITY, METHOD_IDS, feeLabel, methodLabel } from './commands';

export interface PlayerSettings {
  method: string;
  travelBook: boolean;
  capacity: number | null;
  fee: string;
}

export const DEFAULT_SETTINGS: PlayerSettings = { method: 'standard', travelBook: false, capacity: null, fee: 'sale' };

export interface CommandOption {
  name: string;
  value?: unknown;
}

interface Row {
  method: string;
  travel_book: number;
  capacity: number | null;
  fee: string;
}

/** The player's settings, or the defaults when they never set any (so commands work straight away). */
export async function loadSettings(db: D1Database, discordUserId: string): Promise<{ settings: PlayerSettings; saved: boolean }> {
  const row = await db.prepare('SELECT method, travel_book, capacity, fee FROM discord_settings WHERE discord_user_id = ?').bind(discordUserId).first<Row>();
  if (!row) return { settings: { ...DEFAULT_SETTINGS }, saved: false };
  return { settings: { method: row.method, travelBook: row.travel_book === 1, capacity: row.capacity, fee: row.fee }, saved: true };
}

/**
 * Applies the options a player gave on top of what they had. Discord already limits choices and
 * ranges, but anything can be posted to us, so every value is checked again here.
 * Returns the new settings, or an error message for the player.
 */
export function applyOptions(current: PlayerSettings, options: CommandOption[]): PlayerSettings | { error: string } {
  const next = { ...current };
  for (const o of options) {
    if (o.name === 'travel') {
      if (typeof o.value !== 'string' || !METHOD_IDS.has(o.value)) return { error: 'Unknown travel type.' };
      next.method = o.value;
    } else if (o.name === 'book') {
      if (typeof o.value !== 'boolean') return { error: 'Travel book must be yes or no.' };
      next.travelBook = o.value;
    } else if (o.name === 'carry') {
      if (!Number.isInteger(o.value) || (o.value as number) < 1 || (o.value as number) > MAX_CAPACITY) return { error: `Carry must be a whole number from 1 to ${MAX_CAPACITY}.` };
      next.capacity = o.value as number;
    } else if (o.name === 'fee') {
      if (typeof o.value !== 'string' || !FEE_IDS.has(o.value)) return { error: 'Unknown fee option.' };
      next.fee = o.value;
    }
  }
  return next;
}

export async function saveSettings(db: D1Database, discordUserId: string, s: PlayerSettings, now = Date.now()): Promise<void> {
  await db
    .prepare(
      `INSERT INTO discord_settings (discord_user_id, method, travel_book, capacity, fee, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (discord_user_id) DO UPDATE SET method = excluded.method, travel_book = excluded.travel_book,
         capacity = excluded.capacity, fee = excluded.fee, updated_at = excluded.updated_at`,
    )
    .bind(discordUserId, s.method, s.travelBook ? 1 : 0, s.capacity, s.fee, now)
    .run();
}

/** Deletes the player's row. True when there was one. */
export async function forgetSettings(db: D1Database, discordUserId: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM discord_settings WHERE discord_user_id = ?').bind(discordUserId).run();
  return (res.meta.changes ?? 0) > 0;
}

export function describeSettings(s: PlayerSettings): string {
  return [
    `✈️ Travel: **${methodLabel(s.method)}**`,
    `📘 Travel book: **${s.travelBook ? 'yes' : 'no'}**`,
    `🎒 Carry: **${s.capacity ?? 'not set'}**`,
    `💸 Selling fee: **${feeLabel(s.fee)}**`,
  ].join('\n');
}

/** /settings: show (no options) or change. */
export async function settingsCommand(db: D1Database, discordUserId: string, options: CommandOption[]): Promise<string> {
  const { settings, saved } = await loadSettings(db, discordUserId);
  if (options.length === 0) {
    return `${saved ? 'Your settings:' : "You haven't saved settings yet. Using the defaults:"}\n${describeSettings(settings)}\n\nChange them with \`/settings\` and its options.`;
  }
  const next = applyOptions(settings, options);
  if ('error' in next) return `❌ ${next.error}`;
  await saveSettings(db, discordUserId, next);
  return `✅ Saved.\n${describeSettings(next)}`;
}

export async function forgetCommand(db: D1Database, discordUserId: string): Promise<string> {
  return (await forgetSettings(db, discordUserId)) ? '🗑️ Your settings are deleted.' : 'You had no saved settings.';
}
