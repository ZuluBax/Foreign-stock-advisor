// Slash command definitions — the one list both the bot (to read options) and the register script
// (to tell Discord about them) use. Choices come from the userscript's own lists so they can't drift.
// https://discord.com/developers/docs/interactions/application-commands

import { TRAVEL_METHODS } from '../../../userscript/src/config/destinations.js';
import { FEE_OPTIONS } from '../../../userscript/src/util/profit.js';

export const OptionType = { STRING: 3, INTEGER: 4, BOOLEAN: 5 } as const;

export const MAX_CAPACITY = 500; // same range as the userscript's parseCapacity

const methodChoices = Object.entries(TRAVEL_METHODS as Record<string, { label: string }>).map(([value, m]) => ({ name: m.label, value }));
const feeChoices = FEE_OPTIONS.map((o) => ({ name: o.label, value: o.id }));

export const COMMANDS = [
  {
    name: 'settings',
    description: 'Your flight details for leave times and profit. Run with nothing to see them.',
    options: [
      { type: OptionType.STRING, name: 'travel', description: 'How you fly', choices: methodChoices },
      { type: OptionType.BOOLEAN, name: 'book', description: 'Do you have a travel book (faster flights)?' },
      { type: OptionType.INTEGER, name: 'carry', description: 'Items you carry per trip', min_value: 1, max_value: MAX_CAPACITY },
      { type: OptionType.STRING, name: 'fee', description: 'Selling fee for profit per trip', choices: feeChoices },
    ],
  },
  { name: 'forget', description: 'Delete your saved settings.' },
] as const;

export const METHOD_IDS = new Set(Object.keys(TRAVEL_METHODS));
export const FEE_IDS = new Set(FEE_OPTIONS.map((o) => o.id));
export const methodLabel = (id: string) => (TRAVEL_METHODS as Record<string, { label: string }>)[id]?.label ?? id;
export const feeLabel = (id: string) => FEE_OPTIONS.find((o) => o.id === id)?.label ?? id;
