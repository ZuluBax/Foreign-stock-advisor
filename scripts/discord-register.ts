// Tells Discord which slash commands the bot has (names, options, choices), from the same list the
// bot uses (worker/src/discord/commands.ts). Run once, and again whenever a command changes:
//
//   npm run discord:register
//
// Needs the bot token in a gitignored .env file in the project root (never in git, never in chat):
//   DISCORD_BOT_TOKEN=...
// Optional: DISCORD_GUILD_ID=<server id> registers for that server only, which shows up instantly;
// without it the commands are global and can take up to an hour to appear.

import { COMMANDS } from '../worker/src/discord/commands.ts';

// Not secret: Developer Portal → General Information (owner, 2026-10-15).
const APPLICATION_ID = '1560361445181628426';

const token = process.env.DISCORD_BOT_TOKEN?.trim();
if (!token) {
  console.error('❌ No DISCORD_BOT_TOKEN. Put DISCORD_BOT_TOKEN=... in the .env file in the project root (it is gitignored).');
  process.exit(1);
}
const guild = process.env.DISCORD_GUILD_ID?.trim();
const url = guild
  ? `https://discord.com/api/v10/applications/${APPLICATION_ID}/guilds/${guild}/commands`
  : `https://discord.com/api/v10/applications/${APPLICATION_ID}/commands`;

// PUT replaces the whole list: commands removed from COMMANDS disappear from Discord too.
const res = await fetch(url, {
  method: 'PUT',
  headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (tfsfa, 1.0)' },
  body: JSON.stringify(COMMANDS),
});
const text = await res.text();
if (!res.ok) {
  console.error(`❌ Discord answered ${res.status}: ${text.slice(0, 500)}`);
  if (res.status === 401) console.error('   The token is wrong or was reset. Copy a fresh one: Developer Portal → Bot → Reset Token.');
  if (res.status === 403 && guild) console.error('   Is the bot added to that server yet? Use the invite link first.');
  process.exit(1);
}
const saved = JSON.parse(text) as { name: string }[];
console.log(`✅ Registered ${saved.length} commands ${guild ? `in server ${guild} (live now)` : 'globally (can take up to an hour to show)'}: ${saved.map((c) => `/${c.name}`).join(', ')}`);
