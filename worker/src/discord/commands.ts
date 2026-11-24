// Slash command definitions — the one list both the bot and the register script (which tells Discord
// about them) use. Labels come from the userscript's own lists so they can't drift.
// https://discord.com/developers/docs/interactions/application-commands
//
// Travel type and travel book are NOT commands: players pick them as roles (playerRoles.ts).

import { DESTINATIONS, TRAVEL_METHODS } from '../../../userscript/src/config/destinations.js';
import { MAX_WAIT_CHOICES } from '../../../userscript/src/util/waitAim.js';

export const OptionType = { STRING: 3, INTEGER: 4, BOOLEAN: 5 } as const;

export interface Destination {
  id: string;
  name: string;
  flag: string;
}
// Discord only (owner, 2026-10-16): Hawaii shows the US flag like every other country shows a flag. The
// userscript keeps its 🏝️, because it draws flag pictures itself and has no US one.
export const DESTINATION_LIST: readonly Destination[] = (DESTINATIONS as readonly Destination[]).map((d) =>
  d.id === 'haw' ? { ...d, flag: '🇺🇸' } : d,
);
export const destination = (id: string) => DESTINATION_LIST.find((d) => d.id === id) ?? null;

// 11 countries fit Discord's fixed choices (max 25), so no autocomplete needed for country.
// Optional (owner, 2026-10-16): in a country channel (#🇯🇵-japan, channels.ts) the channel decides.
const countryOption = {
  type: OptionType.STRING,
  name: 'country',
  description: 'Which country (not needed in a country channel)',
  required: false,
  choices: DESTINATION_LIST.map((d) => ({ name: `${d.flag} ${d.name}`, value: d.id })),
};

// "Max wait abroad" (owner 2026-11-17: picked per command, not a role). Same choices as the panel's setting.
const waitOption = {
  type: OptionType.INTEGER,
  name: 'wait',
  description: "Max wait abroad: land a little before the restock and wait (default: don't wait)",
  required: false,
  choices: (MAX_WAIT_CHOICES as readonly number[]).map((m) => ({ name: m === 0 ? "Don't wait (land just after)" : `Up to ${m} min`, value: m })),
};

export const COMMANDS = [
  {
    name: 'restock',
    description: 'When an item restocks and when YOU should leave Torn to land just after it.',
    options: [
      // Item first: Discord requires required options before optional ones. Autocomplete from the
      // country's shelves (value = item id), or from every country outside a country channel (value =
      // "jap:206", so the pick carries its country). Typed text is matched by name.
      { type: OptionType.STRING, name: 'item', description: 'Item (start typing)', required: true, autocomplete: true },
      countryOption,
      waitOption,
    ],
  },
  { name: 'stock', description: "What's on the shelves in a country right now.", options: [countryOption] },
  { name: 'besttrips', description: 'Most profitable trips if you leave right now, for your travel type.', options: [waitOption] },
  { name: 'accuracy', description: 'How often our restock predictions have been right.' },
  { name: 'me', description: 'See the travel type and travel book the bot uses for you.' },
] as const;

export const methodLabel = (id: string) => (TRAVEL_METHODS as Record<string, { label: string }>)[id]?.label ?? id;
