// Turns a restock prediction into "when should I leave Torn". All times UTC ms.

import type { Prediction } from './types.ts';

/**
 * Owner's rule (2026-09-24): land 1–4 min AFTER the predicted restock. Landing early means standing
 * around abroad with cash (hospitalised and mugged); landing late risks an empty shelf (Japan Xanax
 * sold out 11–19 min after restocking). So the "leave" window is this short landing window minus the
 * flight, not the (much wider) restock window.
 * aimMin: the "Leave at" / alert time. Owner decision 2026-09-26: aim +1, always. Trigger: Japan Xanax
 * restocked 2,334 at ~13:32 TCT (Tourism Day, double carry) and was gone by 13:33:12 — +3 would have
 * landed to an empty shelf. Known trade-off: the 2026-09-24 backtest (252 predictions made 20+ min ahead)
 * got stock 46% at +1 vs 55% at +3, because a late restock leaves +1 standing abroad; +3 had slack.
 * Since 2026-09-29 (owner: "change to 1" = aim where stock was found most often, capped at +5) each shelf's
 * aim comes with its prediction (p.aim, bestLandingAim in accuracy.ts). aimMin here is the fallback for
 * shelves with too little history: +5. Walk-forward backtest that day (3,424 guesses made 20+ min ahead):
 * got stock +1 39% / per-shelf with +5 fallback 52%; landed before the restock 49% -> 33%; sold out 13% -> 15%.
 * maxAimMin: since 2026-11-15 a shelf whose stock lasts 30+ min may aim up to +10 (LANDING_AIM in accuracy.ts):
 * landing later there costs no stock and means landing before the restock less often.
 * Use landingWindow(p), not these numbers.
 */
export const LANDING_WINDOW = { afterMin: 1, aimMin: 5, byMin: 4, maxAimMin: 10, maxWaitMin: 20 } as const;

/**
 * Where to land for this prediction, in minutes after its optimal: aim at the shelf's measured best
 * (else +1), anywhere from +1 up to +4 (or the aim, when it's later) still counts as "go".
 * A player who chose "Max wait abroad" (2026-11-15) may get an aim BEFORE the restock (down to -maxWaitMin):
 * the go-window then starts at that aim.
 */
export function landingWindow(p: Pick<Prediction, 'aim'> | null | undefined): { afterMin: number; aimMin: number; byMin: number } {
  const measured = p?.aim?.minutes;
  const aimMin = Number.isFinite(measured) ? Math.min(LANDING_WINDOW.maxAimMin, Math.max(-LANDING_WINDOW.maxWaitMin, Math.round(measured!))) : LANDING_WINDOW.aimMin;
  return { afterMin: Math.min(LANDING_WINDOW.afterMin, aimMin), aimMin, byMin: Math.max(LANDING_WINDOW.byMin, aimMin) };
}
const windowMs = (p: Pick<Prediction, 'aim'> | null | undefined) => {
  const w = landingWindow(p);
  return { after: w.afterMin * 60_000, aim: w.aimMin * 60_000, by: w.byMin * 60_000 };
};

export type FlightState ='WAIT' | 'FLIGHT_WINDOW_OPEN' | 'LATE' | 'LOW_CONFIDENCE' | 'IN_STOCK';
export type Confidence = 'HIGH' | 'MEDIUM' | 'LOW';

export interface FlightPlan {
  state: FlightState;
  confidence: Confidence;
  flightMinutes: number;
  /** Leave between these to land 1–4 min after the predicted restock (LANDING_WINDOW). */
  departEarliest: number | null;
  /** "Leave at": land LANDING_WINDOW.aimMin (1) min after the predicted restock. */
  departOptimal: number | null;
  departLatest: number | null;
  /** Arrival if you leave now. */
  arriveIfLeaveNow: number;
  /** Arrival if you leave at departOptimal (LANDING_WINDOW.aimMin after the predicted restock). */
  expectedArrival: number | null;
  /** Minutes until departOptimal (0 once it has passed). */
  minutesUntilDeparture: number | null;
  /** Leaving now lands later than the best time (still fine while the window is open). */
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
  const reasons = [`Based on ${p.sampleSize} past restock${p.sampleSize === 1 ? '' : 's'}.`, `Restock window is ${Math.round(widthMin)} min wide.`];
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
  const { after: LAND_AFTER_MS, aim: LAND_AIM_MS, by: LAND_BY_MS } = windowMs(p);

  if (opts.inStock) {
    return { ...base, state: 'IN_STOCK', departEarliest: null, departOptimal: null, departLatest: null, expectedArrival: null, minutesUntilDeparture: null, lateRisk: false };
  }
  if (!p || confidence === 'LOW') {
    return {
      ...base,
      state: 'LOW_CONFIDENCE',
      departEarliest: p ? p.optimal + LAND_AFTER_MS - flightMs : null,
      departOptimal: p ? p.optimal + LAND_AIM_MS - flightMs : null,
      departLatest: p ? p.optimal + LAND_BY_MS - flightMs : null,
      expectedArrival: p ? p.optimal + LAND_AIM_MS : null,
      minutesUntilDeparture: p ? Math.max(0, Math.round((p.optimal + LAND_AIM_MS - flightMs - now) / 60_000)) : null,
      lateRisk: false,
    };
  }
  const departEarliest = p.optimal + LAND_AFTER_MS - flightMs;
  const departOptimal = p.optimal + LAND_AIM_MS - flightMs;
  const departLatest = p.optimal + LAND_BY_MS - flightMs;
  const state: FlightState = now < departEarliest ? 'WAIT' : now <= departLatest ? 'FLIGHT_WINDOW_OPEN' : 'LATE';
  return {
    ...base,
    state,
    departEarliest,
    departOptimal,
    departLatest,
    expectedArrival: p.optimal + LAND_AIM_MS,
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
  let recent = gaps.filter((g) => g > 0 && g < 24 * 60).slice(-10);
  if (recent.length < 2) return null;
  // A restock bought out between our checks turns two gaps into one ~2x gap, and the spread below
  // (max − min) would take it at face value. Same bounds as ODD_SPELL, when enough gaps remain.
  const mid0 = [...recent].sort((a, b) => a - b)[recent.length >> 1]!;
  const typical = recent.filter((g) => g >= 0.25 * mid0 && g <= 1.7 * mid0);
  if (typical.length >= 2) recent = typical;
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
  /** Leave between departEarliest and departLatest to land 1–4 min after `optimal`; departOptimal lands +aimMin (LANDING_WINDOW). */
  departOptimal: number;
  departEarliest: number;
  departLatest: number;
}

/**
 * When the flight is longer than the gap between restocks, the leave time for the NEXT restock can
 * already be over by the time the shelf sells out (seen live 2026-09-23: Japan Xanax, ~2h10m gaps,
 * 2h38m Airstrip flight). This projects forward whole restock gaps to the first restock you can
 * still land 1–4 min after (LANDING_WINDOW). The restock window widens by the gap's wobble for every
 * step ahead, which is why these are shown as "less certain"; the landing target stays the same.
 * Null when the predicted restock is still reachable, or there is no regular cycle to go on.
 * Looks at most MAX_AHEAD restocks ahead: further than that isn't worth showing.
 */
export function nextReachableRestock(opts: { prediction: Prediction | null; cycle: RestockCycle | null; flightMinutes: number; now: number }): LaterChance | null {
  const { prediction: p, cycle, flightMinutes, now } = opts;
  if (!p || !cycle) return null;
  const flightMs = flightMinutes * 60_000;
  const { after: LAND_AFTER_MS, aim: LAND_AIM_MS, by: LAND_BY_MS } = windowMs(p);
  if (p.optimal + LAND_BY_MS - flightMs >= now) return null; // can still land in the predicted restock's landing window
  const MAX_AHEAD = 3;
  for (let k = 1; k <= MAX_AHEAD; k++) {
    const shift = k * cycle.medianMinutes * 60_000;
    const widen = k * cycle.spreadMinutes * 60_000;
    const optimal = p.optimal + shift;
    if (optimal + LAND_BY_MS - flightMs < now) continue;
    return {
      restocksAhead: k,
      optimal,
      earliest: p.earliest + shift - widen,
      latest: p.latest + shift + widen,
      departOptimal: optimal + LAND_AIM_MS - flightMs,
      departEarliest: optimal + LAND_AFTER_MS - flightMs,
      departLatest: optimal + LAND_BY_MS - flightMs,
    };
  }
  return null;
}
