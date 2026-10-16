// Every "something's not right" reply a player can see, in one place (owner, 2026-10-16: Torn-themed).
// Shape: a bold Torn joke, then the plain sentence that says what to do. Keep the plain part; the joke
// is the optional bit. Tests match on the plain part.

export const MSG = {
  notInServer: "✈️ **Flying solo?** I only work inside the TFSFA Discord server. Use me there.",
  notVerified: '🛂 **Passport control.** Verify with the YATA bot in #verify first, then try again.',
  feedDown: '🏥 **The stock feed is in hospital.** Stock data is unavailable right now. Try again in a few minutes.',
  crashed: '💥 **I got mugged in an alley.** Something went wrong on my side. Try again in a minute.',
  whichCountry:
    "🌍 **The Travel Agency needs a destination.** Which country? Pick one in `country`, or use me in a country channel (like **#🇯🇵-japan**) and I'll know.",
  unknownCommand: (name: string) => `🤷 **Even Chedburn doesn't know that one.** \`/${name}\` isn't a command I know.`,

  unknownCountry: "🗺️ **That's not on the Travel Agency's board.** Unknown country.",
  notSoldThere: (country: string, typed: string) =>
    `🛒 **Wrong shop.** ${country} doesn't sell "${typed}". Pick an item from the list as you type.`,
  noFlight: (country: string) => `🛬 **No flights to ${country} today.** I have no flight time for it.`,
  noItemData: (item: string, country: string) => `🔭 **Nobody's watched this shelf yet.** No data for ${item} in ${country} yet.`,
  noStockData: (country: string) => `🔭 **Nobody's reported from ${country} yet.** No stock data for it yet.`,
  noAccuracy: '📊 **Still counting.** Not enough restocks checked yet to show accuracy.',

  badButton: "🗝️ **That key doesn't fit.** I don't know that button. Run `/restock` again.",
  remindersOff: '⏰ **The alarm clock is in jail.** Reminders are switched off right now.',
  remindTooFar: "🔮 **Even the fortune teller can't see that far.** That reminder time is too far ahead.",
  remindStale: '🛫 **That plane has left.** That leave time is now or already past. Run `/restock` again for a fresh plan.',
  remindTooMany: (max: number) =>
    `🎒 **Your pockets are full.** You already have **${max}** reminders waiting. One has to be sent before you can set another.`,
  remindSaveFailed: "💥 **Your reminder got mugged on the way.** I couldn't save it. Try again in a minute.",

  /** The daily limit: Torn players know energy refills, so it's "out of energy". */
  limitReached: (limit: number, refillAt: string) =>
    `⚡ **Out of energy.** You've used all **${limit}** of today's requests. They refill at ${refillAt}.`,
} as const;
