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
