import type { EngineConfig, RestockEvent, RestockStatus, SellOutEvent, Snapshot } from './types.ts';

/** Sort, drop invalid rows, and merge sightings from several providers into one timeline. */
export function normalise(snapshots: Snapshot[]): Snapshot[] {
  return snapshots
    .filter((s) => Number.isFinite(s.t) && Number.isInteger(s.qty) && s.qty >= 0)
    .sort((a, b) => a.t - b.t);
}

/** Quarter-hour (or other cadence) ticks strictly after `from` and at or before `to`. */
export function ticksIn(from: number, to: number, tickMinutes: number): number[] {
  const step = tickMinutes * 60_000;
  const out: number[] = [];
  for (let t = Math.floor(from / step) * step + step; t <= to; t += step) out.push(t);
  return out;
}

function statusFromTicks(n: number): RestockStatus {
  return n === 1 ? 'CONFIRMED' : n === 2 ? 'PROBABLE' : 'UNCONFIRMED';
}

/**
 * Status of a restock seen as "empty at A, stocked at B" when no tick grid is assumed.
 * Exported so the Worker's incremental recorder classifies restocks exactly like the engine.
 */
export function classifyRestockGap(gapMs: number, cfg: EngineConfig): RestockStatus {
  return gapMs > cfg.maxGapMs ? 'UNCONFIRMED' : statusFromWidth(gapMs, cfg);
}

function statusFromWidth(width: number, cfg: EngineConfig): RestockStatus {
  if (width <= cfg.confirmedWithinMs) return 'CONFIRMED';
  if (width <= cfg.probableWithinMs) return 'PROBABLE';
  return 'UNCONFIRMED';
}

// ---- Blips (found 2026-09-25) ----------------------------------------------------------------------
// A shelf sometimes shows a handful of units for a minute and then goes empty again: Japan Xanax
// showed 1 at 08:46 UTC between a real 2,500 restock (08:30) and the next one. Real history had 72 of
// these across 166 shelves, and every one used to be saved as a restock, which cut the empty spell in
// two and taught the models a fake short gap. A fixed "tiny quantity" rule can't work: some shelves
// genuinely restock 1 unit. So a blip is measured against the shelf's own recent restocks.
export const BLIP = {
  /** First sighting below this share of the shelf's usual first sighting = not a restock. */
  fraction: 0.1,
  /** Restock sizes needed before blips can be judged (until then everything counts). */
  minSamples: 3,
  /** How many recent restock sizes to remember per shelf. */
  keep: 5,
} as const;

/** True when `qty` is far below what this shelf normally shows right after a restock. */
export function isBlip(qty: number, recentRestockQtys: readonly number[]): boolean {
  if (recentRestockQtys.length < BLIP.minSamples) return false;
  const sorted = [...recentRestockQtys].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const typical = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return qty < typical * BLIP.fraction;
}

/** Remember a real restock's first-sighting size (newest last, capped). */
export function rememberRestockQty(list: readonly number[] | undefined, qty: number): number[] {
  return [...(list ?? []), qty].slice(-BLIP.keep);
}

/**
 * Finds every empty->stocked transition. A transition whose surrounding sightings
 * are further apart than maxGapMs is still recorded, but as UNCONFIRMED, because
 * we can't see what the shelf did during the gap.
 */
export function detectEvents(input: Snapshot[], cfg: EngineConfig): { restocks: RestockEvent[]; sellOuts: SellOutEvent[] } {
  const snaps = normalise(input);
  const restocks: RestockEvent[] = [];
  const sellOuts: SellOutEvent[] = [];
  let currentSellOut: SellOutEvent | null = null;
  let restockQtys: number[] = [];
  let inBlip = false;

  for (let i = 1; i < snaps.length; i++) {
    const prev = snaps[i - 1]!;
    const cur = snaps[i]!;
    if (prev.qty > 0 && cur.qty === 0) {
      // The shelf emptying again after a blip continues the spell the blip interrupted.
      if (inBlip && currentSellOut) {
        inBlip = false;
        continue;
      }
      inBlip = false;
      currentSellOut = { lastStockedAt: prev.t, firstEmptyAt: cur.t, at: cur.t };
      sellOuts.push(currentSellOut);
    } else if ((prev.qty === 0 && cur.qty > 0) || (inBlip && cur.qty > prev.qty)) {
      // Same rules as the live recorder: not judged after a data gap; a blip can grow into a restock.
      if (cur.t - prev.t <= cfg.maxGapMs && isBlip(cur.qty, restockQtys)) {
        inBlip = true;
        continue;
      }
      inBlip = false;
      restockQtys = rememberRestockQty(restockQtys, cur.qty);
      const gap = cur.t - prev.t;
      let at: number;
      let candidateTicks: number | null = null;
      let tickConsistent = true;
      let status: RestockStatus;
      if (cfg.tickMinutes) {
        const ticks = ticksIn(prev.t, cur.t, cfg.tickMinutes);
        candidateTicks = ticks.length;
        tickConsistent = ticks.length > 0;
        // Earliest candidate: the shelf was empty at prev.t, so the first tick after it is
        // the first moment a restock could have happened.
        at = ticks[0] ?? cur.t;
        status = tickConsistent ? statusFromTicks(ticks.length) : statusFromWidth(gap, cfg);
      } else {
        // Middle of the bracket: unbiased when we know nothing about timing inside it.
        at = prev.t + Math.round(gap / 2);
        status = statusFromWidth(gap, cfg);
      }
      if (gap > cfg.maxGapMs) status = 'UNCONFIRMED';
      restocks.push({
        lastEmptyAt: prev.t,
        firstStockedAt: cur.t,
        at,
        soldOutAt: currentSellOut?.at ?? Number.NaN,
        candidateTicks,
        status,
        tickConsistent,
      });
      currentSellOut = null;
    }
  }
  return { restocks, sellOuts };
}

/** The empty spell in progress at `asOf`, or null if the shelf is stocked (or unknown). */
export function currentState(input: Snapshot[], asOf: number): { empty: boolean; since: number; lastSeenAt: number } | null {
  const snaps = normalise(input).filter((s) => s.t <= asOf);
  const last = snaps.at(-1);
  if (!last) return null;
  if (last.qty > 0) return { empty: false, since: last.t, lastSeenAt: last.t };
  let since = last.t;
  for (let i = snaps.length - 1; i >= 0 && snaps[i]!.qty === 0; i--) since = snaps[i]!.t;
  return { empty: true, since, lastSeenAt: last.t };
}
