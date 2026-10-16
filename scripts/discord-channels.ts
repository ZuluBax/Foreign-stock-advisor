// Creates the country channels in the FSA Discord server (owner, 2026-10-16): a "🌍 Countries" category
// with a read-only #📖-commands guide on top and one text channel per country (#🇯🇵-japan …), named so the
// bot knows the country from the channel (worker/src/discord/channels.ts). Safe to run again: anything that
// already exists is left alone, and the guide message is updated if its text changed (worker/src/discord/guide.ts).
//
//   npm run discord:channels            (creates what's missing)
//   npm run discord:channels -- --dry-run   (only shows what it would do)
//
// Needs, in the gitignored root .env: DISCORD_BOT_TOKEN and DISCORD_GUILD_ID (right-click the server icon →
// Copy Server ID). The bot needs the "Manage Channels" permission: the invite link in docs/discord-plan.md
// asks for it. You can take it away again afterwards (Server Settings → Roles → the bot's role).

import { DESTINATION_LIST } from '../worker/src/discord/commands.ts';
import { channelName, countryFromChannel } from '../worker/src/discord/channels.ts';
import { GUIDE_CHANNEL_NAME, guideText } from '../worker/src/discord/guide.ts';
import { readFileSync } from 'node:fs';

const API = 'https://discord.com/api/v10';
const CATEGORY_NAME = '🌍 Countries';
// Discord channel types.
const TEXT = 0;
const CATEGORY = 4;
// Discord permission bits (https://discord.com/developers/docs/topics/permissions).
const VIEW_CHANNEL = 1n << 10n;
const SEND_MESSAGES = 1n << 11n;
const READ_MESSAGE_HISTORY = 1n << 16n;
const CREATE_PUBLIC_THREADS = 1n << 35n;
const CREATE_PRIVATE_THREADS = 1n << 36n;
const SEND_MESSAGES_IN_THREADS = 1n << 38n;
// Slash commands still work there (Use Application Commands is a separate permission): answers are private.
const NO_CHAT = SEND_MESSAGES | CREATE_PUBLIC_THREADS | CREATE_PRIVATE_THREADS | SEND_MESSAGES_IN_THREADS;
const BOT_CAN_POST = VIEW_CHANNEL | SEND_MESSAGES | READ_MESSAGE_HISTORY;

// Manage Channels + View Channels + Send Messages + Read Message History. Re-inviting with this link adds them.
const INVITE_URL = `https://discord.com/oauth2/authorize?client_id=1560361445181628426&scope=bot+applications.commands&permissions=${(1n << 4n) | BOT_CAN_POST}`;
const PERMISSION_NAMES: [bigint, string][] = [[VIEW_CHANNEL, 'View Channels'], [SEND_MESSAGES, 'Send Messages'], [READ_MESSAGE_HISTORY, 'Read Message History']];

/** What the bot lacks server-wide (its roles + @everyone) to post in the guide channel. */
async function missingBotPermissions(botId: string): Promise<string[]> {
  const member = await discord<{ roles: string[] }>('GET', `/guilds/${guild}/members/${botId}`);
  const roles = await discord<{ id: string; permissions: string }[]>('GET', `/guilds/${guild}/roles`);
  const ADMINISTRATOR = 1n << 3n;
  let perms = 0n;
  for (const r of roles) if (r.id === guild || member.roles.includes(r.id)) perms |= BigInt(r.permissions);
  if (perms & ADMINISTRATOR) return [];
  return PERMISSION_NAMES.filter(([bit]) => !(perms & bit)).map(([, name]) => name);
}

/** The live limit, read from worker/wrangler.jsonc so the guide always says the real number. */
function dailyLimit(): number {
  const config = readFileSync(new URL('../worker/wrangler.jsonc', import.meta.url), 'utf8');
  return Number(/"DISCORD_DAILY_LIMIT":\s*"(\d+)"/.exec(config)?.[1] ?? 20);
}

const dryRun = process.argv.includes('--dry-run');
const token = process.env.DISCORD_BOT_TOKEN?.trim();
const guild = process.env.DISCORD_GUILD_ID?.trim();
if (!token || !guild) {
  console.error('❌ Put DISCORD_BOT_TOKEN=... and DISCORD_GUILD_ID=... in the .env file in the project root (it is gitignored).');
  process.exit(1);
}

const TORN_ERRORS: Record<number, { title: string; flavour: string; fix: string }> = {
  401: {
    title: '🚔 401: Arrested at the city gates',
    flavour: "Your bot tried to get in with a forged passport. The token is wrong, or it's an old one from before a reset.",
    fix: 'Developer Portal → Bot → Reset Token, then put the new one in .env as DISCORD_BOT_TOKEN.',
  },
  403: {
    title: '🏥 403: Hospitalised by the Faction bouncer',
    flavour: "Your bot walked into the server, but it doesn't have the rank to build anything here. No Manage Channels, no entry.",
    fix: 'Invite the bot again with the link in docs/discord-plan.md (it asks for Manage Channels), then run this again.',
  },
  404: {
    title: '✈️ 404: Lost abroad',
    flavour: "Your bot flew out but there's no server at that address. Either the Server ID is a typo or the bot was never invited.",
    fix: "Right-click the server icon → Copy Server ID, put it in .env as DISCORD_GUILD_ID, and check the bot shows up in the member list.",
  },
};

interface Channel {
  id: string;
  name: string;
  type: number;
  parent_id?: string | null;
  topic?: string | null;
}

async function discord<T>(method: string, path: string, body?: unknown): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (tfsfa, 1.0)' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 429) {
      // Creating channels is rate-limited; Discord says how long to wait.
      const { retry_after = 1 } = (await res.json().catch(() => ({}))) as { retry_after?: number };
      await new Promise((r) => setTimeout(r, Math.ceil(retry_after * 1000) + 250));
      continue;
    }
    const text = await res.text();
    if (!res.ok) {
      // Torn-flavoured headline for the owner; the plain fix underneath is what matters.
      const headline = TORN_ERRORS[res.status];
      if (headline) console.error(`\n${headline.title}\n   ${headline.flavour}\n\n   How to fix: ${headline.fix}\n`);
      console.error(`❌ Discord answered ${res.status} to ${method} ${path}: ${text.slice(0, 300)}`);
      throw new Stopped();
    }
    // Some calls (reordering channels) answer 204 with no body.
    return (text ? JSON.parse(text) : undefined) as T;
  }
  console.error('❌ Discord kept rate-limiting. Wait a minute and run this again (it skips what already exists).');
  throw new Stopped();
}

// Exiting right after a fetch trips a Node-on-Windows assertion, so errors unwind to here and set the exit code instead.
class Stopped extends Error {}

try {
  const existing = await discord<Channel[]>('GET', `/guilds/${guild}/channels`);

  let category = existing.find((c) => c.type === CATEGORY && c.name === CATEGORY_NAME);
  if (category) {
    console.log(`✓ Category "${CATEGORY_NAME}" already there`);
  } else if (dryRun) {
    console.log(`+ would create category "${CATEGORY_NAME}"`);
  } else {
    category = await discord<Channel>('POST', `/guilds/${guild}/channels`, { name: CATEGORY_NAME, type: CATEGORY });
    console.log(`+ Created category "${CATEGORY_NAME}"`);
  }

  let created = 0;
  // Shortest flight first (DESTINATION_LIST order), the same order players see everywhere else.
  for (const d of DESTINATION_LIST) {
    const already = existing.find((c) => c.type === TEXT && countryFromChannel(c.name) === d.id);
    const name = channelName(d);
    const topic = `${d.flag} ${d.name} trips. Type /restock or /stock here and I'll use ${d.name} for you. Answers are private.`;
    // Only our own category's channels get updated (e.g. 🏝️-hawaii → 🇺🇸-hawaii, and its topic): a country
    // channel the owner made elsewhere keeps the name and topic they gave it.
    if (already && (already.name !== name || already.topic !== topic) && category && already.parent_id === category.id) {
      if (dryRun) {
        console.log(`✎ would update #${already.name} → #${name} (name/topic)`);
      } else {
        await discord<Channel>('PATCH', `/channels/${already.id}`, { name, topic });
        console.log(`✎ Updated #${already.name} → #${name} (name/topic)`);
      }
      continue;
    }
    if (already) {
      console.log(`✓ #${already.name} already there (${d.name})`);
      continue;
    }
    if (dryRun) {
      console.log(`+ would create #${name}`);
      continue;
    }
    await discord<Channel>('POST', `/guilds/${guild}/channels`, {
      name,
      type: TEXT,
      parent_id: category?.id,
      topic,
    });
    created++;
    console.log(`+ Created #${name}`);
  }

  // #📖-commands: read-only for players, the bot keeps one guide message in it. The bot can only give itself
  // channel permissions it already holds server-wide, and servers that hide channels from @everyone (YATA
  // verification) leave it without View Channels, so check first and say exactly what to tick.
  const me = await discord<{ id: string }>('GET', '/users/@me');
  const missing = await missingBotPermissions(me.id);
  let guide = existing.find((c) => c.type === TEXT && c.name === GUIDE_CHANNEL_NAME);
  if (missing.length) {
    console.error(`\n🚫 Can't post #${GUIDE_CHANNEL_NAME} yet: the bot's role is missing ${missing.join(', ')}.`);
    console.error('   The bot is standing outside the building with no keycard.');
    console.error(`\n   How to fix: invite the bot again with ${INVITE_URL}`);
    console.error('   (same server, Authorise: it just adds those permissions), then run this again.\n');
    process.exitCode = 1;
  } else if (guide) {
    console.log(`✓ #${GUIDE_CHANNEL_NAME} already there`);
  } else if (dryRun) {
    console.log(`+ would create #${GUIDE_CHANNEL_NAME} (read-only) with the command guide`);
  } else {
    guide = await discord<Channel>('POST', `/guilds/${guild}/channels`, {
      name: GUIDE_CHANNEL_NAME,
      type: TEXT,
      parent_id: category?.id,
      topic: 'Every FSA command. Read-only: ask questions in the country channels.',
      // Overwrites can only be set when creating: changing them later needs Manage Roles, which the bot doesn't have.
      // The @everyone role's id is the server id.
      permission_overwrites: [
        { id: guild, type: 0, deny: String(NO_CHAT) },
        { id: me.id, type: 1, allow: String(BOT_CAN_POST) },
      ],
    });
    created++;
    console.log(`+ Created #${GUIDE_CHANNEL_NAME} (players can read, not chat)`);
  }

  if (guide && !dryRun && !missing.length) {
    const text = guideText(dailyLimit());
    const recent = await discord<{ id: string; author: { id: string }; content: string }[]>('GET', `/channels/${guide.id}/messages?limit=20`);
    const mine = recent.find((m) => m.author.id === me.id);
    if (!mine) {
      await discord('POST', `/channels/${guide.id}/messages`, { content: text, allowed_mentions: { parse: [] } });
      console.log('+ Posted the command guide');
    } else if (mine.content !== text) {
      await discord('PATCH', `/channels/${guide.id}/messages/${mine.id}`, { content: text });
      console.log('✎ Updated the command guide');
    } else {
      console.log('✓ Command guide is up to date');
    }

    // Guide first, then countries by flight time. Positions only order channels within the category.
    const now = await discord<Channel[]>('GET', `/guilds/${guild}/channels`);
    const order = [guide.id, ...DESTINATION_LIST.map((d) => now.find((c) => c.type === TEXT && c.parent_id === guide!.parent_id && countryFromChannel(c.name) === d.id)?.id)]
      .filter((id): id is string => Boolean(id));
    await discord('PATCH', `/guilds/${guild}/channels`, order.map((id, position) => ({ id, position })));
    console.log(`✓ Order: #${GUIDE_CHANNEL_NAME} first, then countries by flight time`);
  }

  console.log(dryRun ? 'Dry run: nothing was changed.' : `✅ Done: ${created} channel${created === 1 ? '' : 's'} created.`);
} catch (err) {
  if (!(err instanceof Stopped)) throw err;
  process.exitCode = 1;
}
