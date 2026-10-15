// Slash command definitions — the one list both the bot and the register script (which tells Discord
// about them) use. Labels come from the userscript's own lists so they can't drift.
// https://discord.com/developers/docs/interactions/application-commands
//
// Travel type and travel book are NOT commands: players pick them as roles (playerRoles.ts).

import { DESTINATIONS, TRAVEL_METHODS } from '../../../userscript/src/config/destinations.js';

export const OptionType = { STRING: 3, INTEGER: 4, BOOLEAN: 5 } as const;

export interface Destination {
  id: string;
  name: string;
  flag: string;
}
export const DESTINATION_LIST = DESTINATIONS as readonly Destination[];
export const destination = (id: string) => DESTINATION_LIST.find((d) => d.id === id) ?? null;

// 11 countries fit Discord's fixed choices (max 25), so no autocomplete needed for country.
const countryOption = {
  type: OptionType.STRING,
  name: 'country',
  description: 'Which country',
  required: true,
  choices: DESTINATION_LIST.map((d) => ({ name: `${d.flag} ${d.name}`, value: d.id })),
};

export const COMMANDS = [
  {
    name: 'restock',
    description: 'When an item restocks and when YOU should leave Torn to land just after it.',
    options: [
      countryOption,
      // Autocomplete from that country's shelves; the value is the item id (or typed text, matched by name).
      { type: OptionType.STRING, name: 'item', description: 'Item (start typing)', required: true, autocomplete: true },
    ],
  },
  { name: 'stock', description: "What's on the shelves in a country right now.", options: [countryOption] },
  { name: 'besttrips', description: 'Most profitable trips if you leave right now, for your travel type.' },
  { name: 'accuracy', description: 'How often our restock predictions have been right.' },
  { name: 'me', description: 'See the travel type and travel book the bot uses for you.' },
] as const;

export const methodLabel = (id: string) => (TRAVEL_METHODS as Record<string, { label: string }>)[id]?.label ?? id;
