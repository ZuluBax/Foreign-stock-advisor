// Creates the country channels in the TFSFA Discord server (owner, 2026-10-16): a "🌍 Countries" category
// with one text channel per country (#🇯🇵-japan …), named so the bot knows the country from the channel
// (worker/src/discord/channels.ts). Safe to run again: anything that already exists is left alone.
//
//   npm run discord:channels            (creates what's missing)
//   npm run discord:channels -- --dry-run   (only shows what it would do)
//
// Needs, in the gitignored root .env: DISCORD_BOT_TOKEN and DISCORD_GUILD_ID (right-click the server icon →
// Copy Server ID). The bot needs the "Manage Channels" permission: the invite link in docs/discord-plan.md
// asks for it. You can take it away again afterwards (Server Settings → Roles → the bot's role).

import { DESTINATION_LIST } from '../worker/src/discord/commands.ts';
import { channelName, countryFromChannel } from '../worker/src/discord/channels.ts';

const API = 'https://discord.com/api/v10';
const CATEGORY_NAME = '🌍 Countries';
// Discord channel types.
const TEXT = 0;
const CATEGORY = 4;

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
    return JSON.parse(text) as T;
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
    if (already) {
      console.log(`✓ #${already.name} already there (${d.name})`);
      continue;
    }
    const name = channelName(d);
    if (dryRun) {
      console.log(`+ would create #${name}`);
      continue;
    }
    await discord<Channel>('POST', `/guilds/${guild}/channels`, {
      name,
      type: TEXT,
      parent_id: category?.id,
      topic: `${d.flag} ${d.name} trips. Type /restock or /stock here and I'll use ${d.name} for you. Answers are private.`,
    });
    created++;
    console.log(`+ Created #${name}`);
  }

  console.log(dryRun ? 'Dry run: nothing was changed.' : `✅ Done: ${created} channel${created === 1 ? '' : 's'} created.`);
} catch (err) {
  if (!(err instanceof Stopped)) throw err;
  process.exitCode = 1;
}
