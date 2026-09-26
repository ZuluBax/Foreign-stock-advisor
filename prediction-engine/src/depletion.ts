// How long stock lasts after a restock, and the chance some is still there when you land.
// Owner request 2026-09-26 (idea from Torn Travel Companion): on Tourism Day Japan Xanax restocks sold out
// in about a minute (13:32 and 15:43 TCT), so "will there be any left when I land?" matters as much as
// "when does it restock?". Uses only restock history we already keep (shelf_stats), no new storage.
//
// Precision: sell-outs are seen through the feed's ~1-minute updates, so a "1 min" life is really 0.5–2 min.

import { realRestocks } from './accuracy.ts';

export const DEPLETION = {
  /** Newest lives used: sell speed changes (events, player numbers), so old ones mislead. */
  recent: 10,
  /** Fewer lives than this: no chance shown. */
  minSamples: 5,
  /** Each older life counts this much less than the one after it. Tourism Day 2026-09-26: Japan Xanax
   *  lives went 9.9, 12.6 … 4.8, 6.3, 1.5 min; an even average of 10 still said 90% at +3 min. */
  decay: 0.7,
} as const;

type KnownRestock = { at: number; emptyMs: number | null };

/**
 * Minutes the stock lasted after each restock, oldest first. A restock's life ends at the next
 * sell-out, which is the next real restock's time minus its empty wait. Fake restocks (a false 0 in
 * the feed) are dropped first, otherwise the false 0 would look like a sell-out.
 */
export function shelfLives(restocks: KnownRestock[], currentEmptySince: number | null = null): number[] {
  const real = realRestocks(restocks);
  const out: number[] = [];
  for (let i = 0; i + 1 < real.length; i++) {
    const next = real[i + 1]!;
    if (next.emptyMs === null) continue; // sell-out not seen: unknown life
    const minutes = (next.at - next.emptyMs - real[i]!.at) / 60_000;
    if (minutes > 0 && minutes < 24 * 60) out.push(Math.round(minutes * 10) / 10);
  }
  // The newest restock has already sold out when the shelf is empty now: its life is known too, and
  // it's the most telling one (it would otherwise wait for the NEXT restock to count).
  const last = real.at(-1);
  if (last && currentEmptySince !== null && currentEmptySince > last.at) {
    const minutes = (currentEmptySince - last.at) / 60_000;
    if (minutes < 24 * 60) out.push(Math.round(minutes * 10) / 10);
  }
  return out;
}

/**
 * Chance there is still stock `afterMin` minutes after a restock, from recent lives (newest count most). With
 * `alreadyMin`, only lives that got at least that far count (the shelf is in stock now, `alreadyMin`
 * after its restock). Null when there isn't enough history to say.
 */
export function chanceStillStocked(lives: number[], afterMin: number, alreadyMin = 0): { chance: number; samples: number } | null {
  const recent = lives.slice(-DEPLETION.recent);
  // Newest weighs 1, the one before DEPLETION.decay, and so on.
  const weighted = recent.map((m, i) => ({ m, w: DEPLETION.decay ** (recent.length - 1 - i) })).filter((x) => x.m > alreadyMin);
  if (weighted.length < DEPLETION.minSamples) return null;
  const total = weighted.reduce((a, x) => a + x.w, 0);
  const kept = weighted.filter((x) => x.m > afterMin).reduce((a, x) => a + x.w, 0);
  return { chance: kept / total, samples: weighted.length };
}

/**
 * Share of the time this shelf had stock, over its recent restock cycles (restock -> sell-out -> next
 * restock). A huge profit on an item that's almost never there is a trap (idea from Torn Travel
 * Companion's "in stock X% of the time"). Null with fewer than DEPLETION.minSamples full cycles.
 */
export function inStockShare(restocks: KnownRestock[]): { share: number; cycles: number } | null {
  const real = realRestocks(restocks);
  let stocked = 0;
  let total = 0;
  let cycles = 0;
  for (let i = 0; i + 1 < real.length; i++) {
    const next = real[i + 1]!;
    if (next.emptyMs === null) continue;
    const cycle = next.at - real[i]!.at;
    const life = cycle - next.emptyMs;
    if (cycle <= 0 || life <= 0 || cycle > 24 * 60 * 60_000) continue;
    stocked += life;
    total += cycle;
    cycles++;
  }
  return cycles >= DEPLETION.minSamples ? { share: stocked / total, cycles } : null;
}
