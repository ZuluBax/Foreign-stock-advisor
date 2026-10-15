// Slash command definitions — the one list both the bot and the register script (which tells Discord
// about them) use. Labels come from the userscript's own lists so they can't drift.
// https://discord.com/developers/docs/interactions/application-commands
//
// Travel type and travel book are NOT commands: players pick them as roles (playerRoles.ts).

import { TRAVEL_METHODS } from '../../../userscript/src/config/destinations.js';

export const OptionType = { STRING: 3, INTEGER: 4, BOOLEAN: 5 } as const;

export const COMMANDS = [{ name: 'me', description: 'See the travel type and travel book the bot uses for you.' }] as const;

export const methodLabel = (id: string) => (TRAVEL_METHODS as Record<string, { label: string }>)[id]?.label ?? id;
