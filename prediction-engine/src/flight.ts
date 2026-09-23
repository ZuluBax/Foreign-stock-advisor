// Turns a restock prediction into "when should I leave Torn". All times UTC ms.

import type { Prediction } from './types.ts';

export type FlightState = 'WAIT' | 'FLIGHT_WINDOW_OPEN' | 'LATE' | 'LOW_CONFIDENCE' | 'IN_STOCK';
export type Confidence = 'HIGH' | 'MEDIUM' | 'LOW';

export interface FlightPlan {
  state: FlightState;
  confidence: Confidence;
  flightMinutes: number;
  departEarliest: number | null;
  departOptimal: number | null;
  departLatest: number | null;
  /** Arrival if you leave now. */
  arriveIfLeaveNow: number;
  /** Arrival if you leave at departOptimal. */
  expectedArrival: number | null;
  /** Minutes until departOptimal (0 once it has passed). */
  minutesUntilDeparture: number | null;
  /** Leaving now lands after the predicted optimal time: someone may beat you to the stock. */
  lateRisk: boolean;
  /** Plain-English reasons for the confidence label, shown to the player. */
  reasons: string[];
}

/**
 * Transparent rule-of-thumb until enough predictions have been scored; then this is replaced by
 * measured accuracy ("89% within ±5 min"). Deliberately never shows a made-up percentage.
 */
export function confidenceFor(p: Prediction | null): { confidence: Confidence; reasons: string[] } {
  if (!p) return { confidence: 'LOW', reasons: ['No restock history for this item here yet.'] };
  const widthMin = (p.latest - p.earliest) / 60_000;
  const reasons = [`Based on ${p.sampleSize} past restock${p.sampleSize === 1 ? '' : 's'}.`, `Likely window is ${Math.round(widthMin)} min wide.`];
  if (p.sampleSize < 5) return { confidence: 'LOW', reasons: [...reasons, 'Fewer than 5 past restocks.'] };
  if (p.sampleSize < 20 || widthMin > 60) return { confidence: 'MEDIUM', reasons };
  return { confidence: 'HIGH', reasons };
}

export function planFlight(opts: {
  prediction: Prediction | null;
  flightMinutes: number;
  now: number;
  inStock?: boolean;
  /** Measured confidence from the server (see accuracy.ts); falls back to the rule of thumb. */
  confidence?: { confidence: Confidence; reasons: string[] } | null;
}): FlightPlan {
  const { prediction: p, flightMinutes, now } = opts;
  if (!Number.isFinite(flightMinutes) || flightMinutes <= 0) throw new RangeError('flightMinutes must be positive');
  const flightMs = flightMinutes * 60_000;
  const { confidence, reasons } = opts.confidence ?? confidenceFor(p);
  const base = { flightMinutes, arriveIfLeaveNow: now + flightMs, confidence, reasons };

  if (opts.inStock) {
    return { ...base, state: 'IN_STOCK', departEarliest: null, departOptimal: null, departLatest: null, expectedArrival: null, minutesUntilDeparture: null, lateRisk: false };
  }
  if (!p || confidence === 'LOW') {
    return {
      ...base,
      state: 'LOW_CONFIDENCE',
      departEarliest: p ? p.earliest - flightMs : null,
      departOptimal: p ? p.optimal - flightMs : null,
      departLatest: p ? p.latest - flightMs : null,
      expectedArrival: p?.optimal ?? null,
      minutesUntilDeparture: p ? Math.max(0, Math.round((p.optimal - flightMs - now) / 60_000)) : null,
      lateRisk: false,
    };
  }
  const departEarliest = p.earliest - flightMs;
  const departOptimal = p.optimal - flightMs;
  const departLatest = p.latest - flightMs;
  const state: FlightState = now < departEarliest ? 'WAIT' : now <= departLatest ? 'FLIGHT_WINDOW_OPEN' : 'LATE';
  return {
    ...base,
    state,
    departEarliest,
    departOptimal,
    departLatest,
    expectedArrival: p.optimal,
    minutesUntilDeparture: Math.max(0, Math.round((departOptimal - now) / 60_000)),
    lateRisk: now > departOptimal,
  };
}

/** How regular a shelf's restocks are: the typical gap between restocks, and how much it wobbles. */
export interface RestockCycle {
  /** Median minutes from one restock to the next. */
  medianMinutes: number;
  /** Half the spread of recent gaps, in minutes (min 5, max 30): how much to widen each step ahead. */
  spreadMinutes: number;
}

/**
 * Typical restock-to-restock gap from restock times (UTC ms, oldest first). Uses the last 10 gaps;
 * needs at least 2. Median, so one missed restock (a doubled gap) doesn't drag it.
 */
export function restockCycle(restockTimes: number[]): RestockCycle | null {
  const gaps: number[] = [];
  for (let i = 1; i < restockTimes.length; i++) gaps.push((restockTimes[i]! - restockTimes[i - 1]!) / 60_000);
  const recent = gaps.filter((g) => g > 0 && g < 24 * 60).slice(-10);
  if (recent.length < 2) return null;
  const sorted = [...recent].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const medianMinutes = Math.round(sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2);
  const spreadMinutes = Math.min(30, Math.max(5, Math.round((sorted.at(-1)! - sorted[0]!) / 2)));
  return { medianMinutes, spreadMinutes };
}

export interface LaterChance {
  /** How many restocks after the predicted one (1 = the one after next). */
  restocksAhead: number;
  optimal: number;
  earliest: number;
  latest: number;
  departOptimal: number;
  departEarliest: number;
  departLatest: number;
}

/**
 * When the flight is longer than the gap between restocks, the leave time for the NEXT restock can
 * already be over by the time the shelf sells out (seen live 2026-09-23: Japan Xanax, ~2h10m gaps,
 * 2h38m Airstrip flight). This projects forward whole restock gaps to the first restock you can
 * still reach by leaving at its best time, widening the window by the gap's wobble for every step.
 * Null when the predicted restock is still reachable, or there is no regular cycle to go on.
 * Looks at most MAX_AHEAD restocks ahead: further than that isn't worth showing.
 */
export function nextReachableRestock(opts: { prediction: Prediction | null; cycle: RestockCycle | null; flightMinutes: number; now: number }): LaterChance | null {
  const { prediction: p, cycle, flightMinutes, now } = opts;
  if (!p || !cycle) return null;
  const flightMs = flightMinutes * 60_000;
  if (p.optimal - flightMs >= now) return null; // leaving at the best time is still possible
  const MAX_AHEAD = 3;
  for (let k = 1; k <= MAX_AHEAD; k++) {
    const shift = k * cycle.medianMinutes * 60_000;
    const widen = k * cycle.spreadMinutes * 60_000;
    const optimal = p.optimal + shift;
    if (optimal - flightMs < now) continue;
    const earliest = p.earliest + shift - widen;
    const latest = p.latest + shift + widen;
    return {
      restocksAhead: k,
      optimal,
      earliest,
      latest,
      departOptimal: optimal - flightMs,
      departEarliest: earliest - flightMs,
      departLatest: latest - flightMs,
    };
  }
  return null;
}
