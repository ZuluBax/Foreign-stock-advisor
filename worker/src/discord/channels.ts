// Country channels (owner, 2026-10-16): in #🇯🇵-japan, `/restock` and `/stock` don't ask for the country.
// The country comes from the channel NAME, so the owner never has to copy channel ids into config.
// A renamed channel that loses its country just means the bot asks for the country again.
// Also used by scripts/discord-channels.ts, which creates the channels with exactly these names.

import { DESTINATION_LIST, type Destination } from './commands.ts';

// Extra words players use for a country, beyond its name (matched as whole words).
const ALIASES: Record<string, string[]> = {
  uni: ['uk', 'britain', 'london'],
  cay: ['cayman', 'caymans'],
  uae: ['dubai', 'emirates'],
  arg: ['argentine'],
  swi: ['swiss'],
  jap: ['jp'],
  mex: ['mx'],
};

/** "south-africa" for "South Africa": what Discord makes of a name typed with spaces. */
export const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The channel name the setup script creates: "🇯🇵-japan". */
export const channelName = (d: Destination) => `${d.flag}-${slug(d.name)}`;

/** The country a channel is about, or null. Matches the flag, the name ("south-africa") or an alias. */
export function countryFromChannel(name: string | undefined | null): string | null {
  if (!name) return null;
  const words = `-${slug(name)}-`;
  for (const d of DESTINATION_LIST) {
    if (name.includes(d.flag)) return d.id;
    if (words.includes(`-${slug(d.name)}-`)) return d.id;
    if (ALIASES[d.id]?.some((a) => words.includes(`-${a}-`))) return d.id;
  }
  return null;
}
