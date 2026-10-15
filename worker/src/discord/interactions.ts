// POST /discord/interactions — Discord's slash commands arrive here (HTTP interactions, no gateway
// connection), so the bot runs on this same free Worker. Plan: docs/discord-plan.md.
//
// Discord gives us 3 seconds to answer. Anything slower must send a deferred reply first.

import type { Env } from '../env';
import { HttpError, json } from '../lib/http';
import { verifyDiscordSignature } from './verify';
import { forgetCommand, settingsCommand, type CommandOption } from './settings';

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

  if (interaction.type === InteractionType.APPLICATION_COMMAND) {
    // Community server only (owner, 2026-10-15): commands in DMs have no member/roles to check.
    if (!interaction.member) return privateReply('Use me in the TFSFA Discord server.');
    // Verified-only once YATA verification works; unset = open (invite-only private beta).
    const verifiedRole = env.DISCORD_VERIFIED_ROLE_ID;
    if (verifiedRole && !(interaction.member.roles ?? []).includes(verifiedRole)) {
      return privateReply('Verify with the YATA bot in #verify first, then try again.');
    }
    const userId = interaction.member.user?.id;
    if (!userId) throw new HttpError(400, 'no_user', 'Interaction has no user.');
    const name = interaction.data?.name ?? '?';
    const options = interaction.data?.options ?? [];
    if (name === 'settings') return privateReply(await settingsCommand(env.DB, userId, options));
    if (name === 'forget') return privateReply(await forgetCommand(env.DB, userId));
    return privateReply(`\`/${name}\` isn't ready yet. Coming soon!`);
  }

  throw new HttpError(400, 'unknown_interaction', 'Unsupported interaction type.');
}
