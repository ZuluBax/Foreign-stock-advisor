// The read-only #📖-commands channel's message (owner, 2026-10-16): every command a player can use.
// Posted and kept up to date by scripts/discord-channels.ts; a test checks every command in COMMANDS
// is mentioned, so a new command can't be left out.

export const GUIDE_CHANNEL_NAME = '📖-commands';

export function guideText(dailyLimit: number): string {
  return [
    '📖 **How to use FSA**',
    'Type `/` in any country channel and pick a command. Only you see the answer.',
    '',
    '🔮 `/restock`: when an item restocks, and when **you** should leave Torn to land just after it. In a country channel, just pick the item.',
    "⏰ **Remind me**: press it under a \"Leave at\" answer and I'll DM you when it's time to fly.",
    "🛒 `/stock`: what's on the shelves in a country right now, best profit first.",
    '✈️ `/besttrips`: the most profitable trips if you leave right now.',
    '⏱ Add `wait` to `/restock` or `/besttrips` (up to 20 min) to land a little before the restock and wait there: stock found more often, but you stand abroad with cash.',
    '🙋 `/me`: how the bot thinks you fly. Wrong? Change it in **Channels & Roles**.',
    '📊 `/accuracy`: how often the restock guesses have been right.',
    '',
    '**Good to know**',
    '• Pick how you fly (and 📘 travel book) in **Channels & Roles**, so leave times match your plane.',
    '• Times show in TCT and in your own time, with a live countdown.',
    `• ${dailyLimit} requests a day, refilled at 00:00 TCT. \`/me\` and \`/accuracy\` are free.`,
    '• For Remind me, allow DMs: server name → Privacy Settings → Direct Messages.',
    '• Estimates can be wrong. Only carry the cash you need abroad: you can be mugged.',
    '• Privacy: the bot keeps only a scrambled daily request count and your pending reminders (deleted once sent). Details: <https://github.com/ZuluBax/Foreign-stock-advisor/blob/main/docs/PRIVACY.md>',
  ].join('\n');
}
