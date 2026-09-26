// Measured accuracy: turns scored predictions (prediction_log rows) into a track record per model,
// picks the model that has actually worked best on a shelf, and derives confidence from that record
// instead of a rule of thumb. Pure functions; the Worker feeds them rows from D1.

import { median } from './stats.ts';
import { ODD_SPELL } from './models.ts';
import { confidenceFor, type Confidence } from './flight.ts';
import { DEFAULT_CONFIG, type Prediction } from './types.ts';

export interface ScoredRow {
  model: string;
  /** actual - optimal, seconds (negative = restock came early). */
  errorS: number;
  earliest: number;
  latest: number;
  actual: number;
}

export interface ModelTrack {
  model: string;
  scored: number;
  within5m: number;
  /** Share of predictions whose window contained the actual restock. */
  windowHitRate: number;
  windowHits: number;
  medianAbsErrorMin: number;
}

export const MIN_SCORED_TO_CHOOSE = 10;
export const MIN_SCORED_TO_MEASURE = 5;
export const DEFAULT_MODEL = 'empty-conditional';

export function trackRecord(rows: ScoredRow[]): ModelTrack[] {
  const by = new Map<string, ScoredRow[]>();
  for (const r of rows) by.set(r.model, [...(by.get(r.model) ?? []), r]);
  return [...by].map(([model, rs]) => {
    const abs = rs.map((r) => Math.abs(r.errorS));
    const windowHits = rs.filter((r) => r.earliest <= r.actual && r.actual <= r.latest).length;
    return {
      model,
      scored: rs.length,
      within5m: abs.filter((e) => e <= 300).length / rs.length,
      windowHitRate: windowHits / rs.length,
      windowHits,
      medianAbsErrorMin: Math.round((median(abs) / 60) * 10) / 10,
    };
  });
}

/**
 * The model to trust on this shelf: the best measured one, but only among models with enough checked
 * predictions to judge. Until then the default is used. A baseline can win — that's the honest answer.
 */
export function chooseModel(tracks: ModelTrack[], available: string[]): { model: string; reason: string } {
  const judged = tracks.filter((t) => t.scored >= MIN_SCORED_TO_CHOOSE && available.includes(t.model));
  if (judged.length === 0) {
    return { model: available.includes(DEFAULT_MODEL) ? DEFAULT_MODEL : available[0]!, reason: 'default (not enough checked predictions to compare yet)' };
  }
  judged.sort((a, b) => b.within5m - a.within5m || a.medianAbsErrorMin - b.medianAbsErrorMin || b.scored - a.scored);
  const best = judged[0]!;
  return { model: best.model, reason: `best measured here: ${Math.round(best.within5m * 100)}% within ±5 min over ${best.scored} checks` };
}

/**
 * Confidence from how often this model's window has actually been right on this shelf. Falls back to
 * the rule of thumb (clearly labelled) until enough predictions have been checked.
 */
// Labels follow the window's target: a window built to hold the restock 95% of the time is only
// HIGH when it really does ~90%+ (was 80% / 60% when windows targeted 80%, before 2026-09-26).
const HIGH_HIT_RATE = DEFAULT_CONFIG.windowCoverage - 0.05;
const MEDIUM_HIT_RATE = DEFAULT_CONFIG.windowCoverage - 0.2;

export function measuredConfidence(track: ModelTrack | null, prediction: Prediction | null): { confidence: Confidence; reasons: string[]; measured: boolean } {
  if (!prediction) return { ...confidenceFor(null), measured: false };
  if (!track || track.scored < MIN_SCORED_TO_MEASURE) {
    const rule = confidenceFor(prediction);
    return {
      // Never claim more than MEDIUM on theory alone.
      confidence: rule.confidence === 'HIGH' ? 'MEDIUM' : rule.confidence,
      reasons: [...rule.reasons, `Only ${track?.scored ?? 0} predictions checked here so far — not enough to measure yet.`],
      measured: false,
    };
  }
  const reasons = [
    `The predicted window was right ${track.windowHits} of ${track.scored} times here.`,
    `Typical miss: ${track.medianAbsErrorMin} min.`,
  ];
  if (track.scored >= 20 && track.windowHitRate >= HIGH_HIT_RATE && track.medianAbsErrorMin <= 5) return { confidence: 'HIGH', reasons, measured: true };
  if (track.windowHitRate >= MEDIUM_HIT_RATE) return { confidence: 'MEDIUM', reasons, measured: true };
  return { confidence: 'LOW', reasons, measured: true };
}

// ---- Per-shelf bias shift (owner decision 2026-09-24, Xanax only) --------------------------------
// Japan Xanax restocks kept coming EARLY (−5…−15 min), and two long-flight trips that day missed by
// landing after the sell-out. Backtest on clean data (made 20+ min ahead, landing +3): Xanax got stock
// 30% → 40%, sold out 40% → 20% (only 10 cases); across ALL shelves it made things worse (57% → 53%),
// so it is applied only to the items listed in BIAS_SHIFT_ITEMS. The recorder keeps logging and
// scoring the UNSHIFTED model, so the shift is always measured from raw misses (no feedback loop).
export const BIAS_SHIFT = { minRestocks: 3, capMinutes: 15 } as const;

/**
 * How far to move this shelf's prediction: the median miss of `model` here, one miss per restock
 * (the newest prediction made before each). rows must be newest first. 0 until minRestocks restocks
 * are known; capped at ±capMinutes. Negative = move earlier.
 */
export function biasShiftMs(rows: ScoredRow[], model: string): number {
  const perRestock = new Map<number, number>();
  for (const r of rows) if (r.model === model && !perRestock.has(r.actual)) perRestock.set(r.actual, r.errorS);
  if (perRestock.size < BIAS_SHIFT.minRestocks) return 0;
  const cap = BIAS_SHIFT.capMinutes * 60;
  return Math.round(Math.max(-cap, Math.min(cap, median([...perRestock.values()]))) * 1000);
}

/** The prediction moved by shiftMs, never into the past (the shelf is still empty now). */
export function applyBiasShift(p: Prediction, shiftMs: number, now: number): Prediction & { biasShiftMs: number } {
  if (!shiftMs) return { ...p, biasShiftMs: 0 };
  const floor = now + 60_000;
  const optimal = Math.max(p.optimal + shiftMs, floor);
  const earliest = Math.min(Math.max(p.earliest + shiftMs, now), optimal);
  const latest = Math.max(p.latest + shiftMs, optimal);
  return { ...p, optimal, earliest, latest, biasShiftMs: optimal - p.optimal };
}

/** "206,207" -> Set {206, 207}; empty or missing = no shelves shifted. */
export const biasShiftItems = (setting: string | undefined) =>
  new Set((setting ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0));

// ---- Odd spells in scoring (2026-09-26) ------------------------------------------------------------
// A restock whose wait was odd (ODD_SPELL: a false 0 in the feed, or a restock bought out between our
// one-minute checks so two waits look like one) says nothing about how good the guess was: the real
// restock happened, we just couldn't see it. Scores against those are left out of the track record.

type KnownRestock = { at: number; emptyMs: number | null };

/** Restock times whose wait was odd for this shelf (needs ODD_SPELL.minKept known waits). */
export function oddRestockTimes(restocks: KnownRestock[]): Set<number> {
  const waits = restocks.filter((r) => r.emptyMs !== null).map((r) => r.emptyMs!);
  if (waits.length < ODD_SPELL.minKept) return new Set();
  const m = median(waits);
  return new Set(restocks.filter((r) => r.emptyMs !== null && (r.emptyMs < ODD_SPELL.below * m || r.emptyMs > ODD_SPELL.above * m)).map((r) => r.at));
}

/** Scored predictions minus those checked against an odd restock (matched on the exact restock time). */
export function scoredOnRealSpells<T extends { actual: number }>(rows: T[], restocks: KnownRestock[]): T[] {
  const odd = oddRestockTimes(restocks);
  return odd.size ? rows.filter((r) => !odd.has(r.actual)) : rows;
}

/**
 * Restocks without the fake ones (a false 0 in the feed "restocks" a minute later), for the
 * restock-to-restock cycle: a fake one splits one real gap into two short ones.
 */
export function realRestocks<T extends KnownRestock>(restocks: T[]): T[] {
  const waits = restocks.filter((r) => r.emptyMs !== null).map((r) => r.emptyMs!);
  if (waits.length < ODD_SPELL.minKept) return restocks;
  const m = median(waits);
  return restocks.filter((r) => r.emptyMs === null || r.emptyMs >= ODD_SPELL.below * m);
}
