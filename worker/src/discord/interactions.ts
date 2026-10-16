// POST /discord/interactions — Discord's slash commands arrive here (HTTP interactions, no gateway
// connection), so the bot runs on this same free Worker. Plan: docs/discord-plan.md.
//
// Discord gives us 3 seconds to answer. Anything slower must send a deferred reply first.

import type { Env } from '../env';
import { HttpError, json } from '../lib/http';
import { verifyDiscordSignature } from './verify';
import { describeTravel, travelFromRoles, type PlayerTravel } from './playerRoles';
import { accuracyAnswer, bestTripsAnswer, itemChoices, restockReply, stockAnswer } from './answers';
import { COUNTED_COMMANDS, countUse, dailyLimit, isUnlimited, leftNote, limitReached, usedToday, type Member } from './usage';
import { MAX_ACTIVE, activeCount, canRemind, parseRemindId, remindButton, reminderSetNote, saveReminder } from './reminders';
import { clip } from './format';
import { countryFromChannel } from './channels';
import { destination } from './commands';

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
export const InteractionType = { PING: 1, APPLICATION_COMMAND: 2, MESSAGE_COMPONENT: 3, AUTOCOMPLETE: 4 } as const;
export const ResponseType = { PONG: 1, CHANNEL_MESSAGE: 4, UPDATE_MESSAGE: 7, AUTOCOMPLETE_RESULT: 8 } as const;
/** Message flag: only the player who ran the command sees the reply. */
export const EPHEMERAL = 64;

// Real interactions are a few KB; a much larger body is not from Discord.
const MAX_BODY_BYTES = 64 * 1024;

interface Interaction {
  type: number;
  /** Commands: name + options. Buttons: custom_id. */
  data?: { name?: string; options?: CommandOption[]; custom_id?: string };
  /** Present in a server; absent in DMs. */
  member?: Member;
  user?: { id: string };
  /** Where it was used. Discord sends the channel's name, which picks the country in a country channel. */
  channel?: { name?: string };
  /** Buttons: the message the button is on. */
  message?: { content?: string };
}

/** A private reply to the player who ran the command. */
export const privateReply = (content: string, components?: unknown[]) =>
  json({ type: ResponseType.CHANNEL_MESSAGE, data: { content, flags: EPHEMERAL, ...(components ? { components } : {}) } });

/** Why a member can't use the bot here, or null when they can. */
function turnedAway(env: Env, member: Member | undefined): string | null {
  // Community server only (owner, 2026-10-15): commands in DMs have no member/roles to check.
  if (!member?.user?.id) return 'Use me in the TFSFA Discord server.';
  // Verified-only once YATA verification works; unset = open (invite-only private beta).
  const verifiedRole = env.DISCORD_VERIFIED_ROLE_ID;
  if (verifiedRole && !(member.roles ?? []).includes(verifiedRole)) return 'Verify with the YATA bot in #verify first, then try again.';
  return null;
}

interface Allowance {
  /** Counts this request, returning today's new total (null = unlimited or the count failed). */
  spend: () => Promise<number | null>;
  limit: number;
}

/** The daily limit (usage.ts): a refusal message, or an allowance to spend once the work succeeds. */
async function checkAllowance(env: Env, member: Member): Promise<{ refusal: string } | Allowance> {
  const limit = dailyLimit(env);
  const id = member.user!.id;
  if (isUnlimited(env, member)) return { spend: async () => null, limit };
  try {
    if ((await usedToday(env, id)) >= limit) return { refusal: limitReached(limit) };
  } catch (err) {
    // Fail open: a counting problem must not take the whole bot down.
    console.warn('discord usage read failed', err instanceof Error ? err.message : String(err));
  }
  return {
    limit,
    spend: async () => {
      try {
        return await countUse(env, id);
      } catch (err) {
        console.warn('discord usage write failed', err instanceof Error ? err.message : String(err));
        return null;
      }
    },
  };
}

const withLeftNote = (content: string, used: number | null, limit: number) => {
  const note = used === null ? null : leftNote(used, limit);
  return note ? `${clip(content, 2000 - note.length - 1)}\n${note}` : content;
};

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
      if (interaction.data?.name === 'restock') {
        choices = await itemChoices(env, optionText(options, 'country') ?? countryFromChannel(interaction.channel?.name) ?? undefined, typed);
      }
    } catch (err) {
      console.warn('discord autocomplete failed', err instanceof Error ? err.message : String(err));
    }
    return json({ type: ResponseType.AUTOCOMPLETE_RESULT, data: { choices } });
  }

  if (interaction.type === InteractionType.MESSAGE_COMPONENT) return remindPressed(env, interaction);

  if (interaction.type === InteractionType.APPLICATION_COMMAND) {
    const away = turnedAway(env, interaction.member);
    if (away) return privateReply(away);
    const member = interaction.member!;
    const travel = travelFromRoles(env, member.roles ?? []);
    const name = interaction.data?.name ?? '?';
    const options = interaction.data?.options ?? [];
    // An item picked from the every-country list arrives as "jap:206" and brings its country with it.
    const picked = pickedItem(optionText(options, 'item'));
    const item = picked ? String(picked.itemId) : (optionText(options, 'item') ?? '');
    const country = optionText(options, 'country') ?? picked?.country ?? countryFromChannel(interaction.channel?.name) ?? '';
    if (NEEDS_COUNTRY.has(name) && !country) return privateReply(WHICH_COUNTRY);
    try {
      if (!COUNTED_COMMANDS.has(name)) return privateReply(await freeAnswer(name, env, travel));
      const allowance = await checkAllowance(env, member);
      if ('refusal' in allowance) return privateReply(allowance.refusal);
      const reply = await countedAnswer(name, env, travel, country, item);
      // Counted only once the answer worked: a feed outage doesn't eat a player's requests.
      const used = await allowance.spend();
      const offer = env.DISCORD_BOT_TOKEN && reply.itemId !== undefined && canRemind(reply.remindAt) ? remindButton(country, reply.itemId, reply.remindAt) : undefined;
      return privateReply(withLeftNote(reply.text, used, allowance.limit), offer);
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

const NEEDS_COUNTRY: ReadonlySet<string> = new Set(['restock', 'stock']);
const WHICH_COUNTRY = "🌍 Which country? Pick one in `country`, or use me in a country channel (like **#🇯🇵-japan**) and I'll know.";

/** "jap:206" (autocomplete outside a country channel) → its country and item; anything else → null. */
function pickedItem(value: string | undefined): { country: string; itemId: number } | null {
  const m = /^([a-z]{3}):(\d+)$/.exec(value ?? '');
  return m && destination(m[1]!) ? { country: m[1]!, itemId: Number(m[2]) } : null;
}

async function freeAnswer(name: string, env: Env, travel: PlayerTravel): Promise<string> {
  switch (name) {
    case 'me':
      return describeTravel(travel);
    case 'accuracy':
      return accuracyAnswer(env);
    default:
      return `\`/${name}\` isn't a command I know.`;
  }
}

async function countedAnswer(name: string, env: Env, travel: PlayerTravel, country: string, item: string): Promise<{ text: string; remindAt: number | null; itemId?: number }> {
  switch (name) {
    case 'restock':
      return restockReply(env, travel, country, item);
    case 'stock':
      return { text: await stockAnswer(env, country), remindAt: null };
    default:
      return { text: await bestTripsAnswer(env, travel), remindAt: null };
  }
}

/** "⏰ Remind me" pressed: save the reminder and turn the button into "Reminder set". */
async function remindPressed(env: Env, interaction: Interaction): Promise<Response> {
  const away = turnedAway(env, interaction.member);
  if (away) return privateReply(away);
  const member = interaction.member!;
  const id = member.user!.id;
  const req = parseRemindId(interaction.data?.custom_id);
  if (!req) return privateReply("❌ I don't know that button. Run `/restock` again.");
  if (!env.DISCORD_BOT_TOKEN) return privateReply('⏰ Reminders are switched off right now.');
  const now = Date.now();
  if (!canRemind(req.remindAt, now)) {
    return privateReply(req.remindAt > now ? '❌ That reminder time is too far ahead.' : '⏳ That leave time is now or already past. Run `/restock` again for a fresh plan.');
  }
  try {
    if ((await activeCount(env, id, req)) >= MAX_ACTIVE) {
      return privateReply(`⏰ You already have **${MAX_ACTIVE}** reminders waiting. One has to be sent before you can set another.`);
    }
    const allowance = await checkAllowance(env, member);
    if ('refusal' in allowance) return privateReply(allowance.refusal);
    await saveReminder(env, id, travelFromRoles(env, member.roles ?? []), req, now);
    const used = await allowance.spend();
    const content = withLeftNote(`${interaction.message?.content ?? ''}\n\n${reminderSetNote(req.remindAt)}`, used, allowance.limit);
    return json({ type: ResponseType.UPDATE_MESSAGE, data: { content: clip(content), components: remindButton(req.country, req.itemId, req.remindAt, true) } });
  } catch (err) {
    console.error('discord reminder failed', err instanceof Error ? err.stack : String(err));
    return privateReply("❌ I couldn't save that reminder. Try again in a minute.");
  }
}
