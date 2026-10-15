// POST /discord/interactions — Discord's slash commands arrive here (HTTP interactions, no gateway
// connection), so the bot runs on this same free Worker. Plan: docs/discord-plan.md.
//
// Discord gives us 3 seconds to answer. Anything slower must send a deferred reply first.

import type { Env } from '../env';
import { HttpError, json } from '../lib/http';
import { verifyDiscordSignature } from './verify';
import { describeTravel, travelFromRoles, type PlayerTravel } from './playerRoles';
import { accuracyAnswer, bestTripsAnswer, itemChoices, restockAnswer, stockAnswer } from './answers';

export interface CommandOption {
  name: string;
  value?: unknown;
  /** Autocomplete: the option the player is typing in. */
  focused?: boolean;
}

const optionText = (options: CommandOption[], name: string) => {
  const v = options.find((o) => o.name === name)?.value;
  return typeof v === 'string' ? v : undefined;
};

// https://discord.com/developers/docs/interactions/receiving-and-responding
export const InteractionType = { PING: 1, APPLICATION_COMMAND: 2, AUTOCOMPLETE: 4 } as const;
export const ResponseType = { PONG: 1, CHANNEL_MESSAGE: 4, AUTOCOMPLETE_RESULT: 8 } as const;
/** Message flag: only the player who ran the command sees the reply. */
export const EPHEMERAL = 64;

// Real interactions are a few KB; a much larger body is not from Discord.
const MAX_BODY_BYTES = 64 * 1024;

interface Interaction {
  type: number;
  data?: { name?: string; options?: CommandOption[] };
  /** Present in a server; absent in DMs. */
  member?: { roles?: string[]; user?: { id: string } };
  user?: { id: string };
}

/** A private reply to the player who ran the command. */
export const privateReply = (content: string) => json({ type: ResponseType.CHANNEL_MESSAGE, data: { content, flags: EPHEMERAL } });

export async function handleDiscordInteraction(req: Request, env: Env): Promise<Response> {
  if (!env.DISCORD_PUBLIC_KEY) throw new HttpError(503, 'discord_off', 'Discord bot is not configured.');
  const body = await req.text();
  if (body.length > MAX_BODY_BYTES) throw new HttpError(413, 'body_too_large', 'Request body too large');
  const ok = await verifyDiscordSignature(env.DISCORD_PUBLIC_KEY, req.headers.get('X-Signature-Ed25519'), req.headers.get('X-Signature-Timestamp'), body);
  if (!ok) throw new HttpError(401, 'bad_signature', 'Invalid request signature.');

  let interaction: Interaction;
  try {
    interaction = JSON.parse(body) as Interaction;
  } catch {
    throw new HttpError(400, 'bad_json', 'Body is not valid JSON');
  }

  if (interaction.type === InteractionType.PING) return json({ type: ResponseType.PONG });

  // Item suggestions while typing. No role gate: it reveals only item names. If the stock data is
  // unavailable, an empty list is better than Discord's "loading options failed".
  if (interaction.type === InteractionType.AUTOCOMPLETE) {
    const options = interaction.data?.options ?? [];
    const typed = String(options.find((o) => o.focused)?.value ?? '');
    let choices: { name: string; value: string }[] = [];
    try {
      if (interaction.data?.name === 'restock') choices = await itemChoices(env, optionText(options, 'country'), typed);
    } catch (err) {
      console.warn('discord autocomplete failed', err instanceof Error ? err.message : String(err));
    }
    return json({ type: ResponseType.AUTOCOMPLETE_RESULT, data: { choices } });
  }

  if (interaction.type === InteractionType.APPLICATION_COMMAND) {
    // Community server only (owner, 2026-10-15): commands in DMs have no member/roles to check.
    if (!interaction.member) return privateReply('Use me in the TFSFA Discord server.');
    // Verified-only once YATA verification works; unset = open (invite-only private beta).
    const roles = interaction.member.roles ?? [];
    const verifiedRole = env.DISCORD_VERIFIED_ROLE_ID;
    if (verifiedRole && !roles.includes(verifiedRole)) {
      return privateReply('Verify with the YATA bot in #verify first, then try again.');
    }
    const travel = travelFromRoles(env, roles);
    const name = interaction.data?.name ?? '?';
    const options = interaction.data?.options ?? [];
    const country = optionText(options, 'country') ?? '';
    try {
      return privateReply(await answer(name, env, travel, country, optionText(options, 'item') ?? ''));
    } catch (err) {
      // Without a reply Discord shows only "This interaction failed". No data yet (503) is normal
      // right after a recorder outage; anything else is logged for the admin.
      const noData = err instanceof HttpError && err.status === 503;
      if (!noData) console.error('discord command failed', { name, err: err instanceof Error ? err.stack : String(err) });
      return privateReply(noData ? '⏳ Stock data is unavailable right now (the feed may be down). Try again in a few minutes.' : '❌ Something went wrong. Try again in a minute.');
    }
  }

  throw new HttpError(400, 'unknown_interaction', 'Unsupported interaction type.');
}

async function answer(name: string, env: Env, travel: PlayerTravel, country: string, item: string): Promise<string> {
  switch (name) {
    case 'me':
      return describeTravel(travel);
    case 'restock':
      return restockAnswer(env, travel, country, item);
    case 'stock':
      return stockAnswer(env, country);
    case 'besttrips':
      return bestTripsAnswer(env, travel);
    case 'accuracy':
      return accuracyAnswer(env);
    default:
      return `\`/${name}\` isn't a command I know.`;
  }
}
