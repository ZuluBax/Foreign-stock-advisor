// How a player flies, read from the roles they picked in Discord's Onboarding / "Channels & Roles"
// (owner, 2026-10-15: roles with emoji instead of a /settings command, so players can't get lost).
// Discord sends the member's role ids with every command, so this costs no API call and we store
// nothing about the player.

import type { Env } from '../env';
import { methodLabel } from './commands';

export interface PlayerTravel {
  method: string;
  travelBook: boolean;
  /** False when the player has no travel role: we fall back to Standard and tell them how to pick. */
  methodChosen: boolean;
}

// Fastest first: if a player somehow holds two travel roles, assume they'd use the faster one
// (onboarding is single-choice, so this only happens when a mod adds roles by hand).
const METHOD_ROLE_VARS = [
  ['business', 'DISCORD_ROLE_BUSINESS'],
  ['private', 'DISCORD_ROLE_PRIVATE'],
  ['airstrip', 'DISCORD_ROLE_AIRSTRIP'],
  ['standard', 'DISCORD_ROLE_STANDARD'],
] as const;

export function travelFromRoles(env: Env, roles: string[]): PlayerTravel {
  const has = (id: string | undefined) => Boolean(id) && roles.includes(id!);
  const found = METHOD_ROLE_VARS.find(([, v]) => has(env[v]));
  return { method: found?.[0] ?? 'standard', travelBook: has(env.DISCORD_ROLE_BOOK), methodChosen: Boolean(found) };
}

const PICK_HINT = 'Pick how you fly in **Channels & Roles** (top of the channel list).';

/** /me — what the bot sees, so a confused player can check their roles. */
export function describeTravel(t: PlayerTravel): string {
  return [
    `✈️ Travel: **${methodLabel(t.method)}**${t.methodChosen ? '' : ' (no travel role yet, so using Standard)'}`,
    `📘 Travel book: **${t.travelBook ? 'yes' : 'no'}**`,
    '',
    t.methodChosen ? 'Change these in **Channels & Roles** (top of the channel list).' : PICK_HINT,
  ].join('\n');
}
