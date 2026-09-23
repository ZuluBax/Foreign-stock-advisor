// Measured accuracy: turns scored predictions (prediction_log rows) into a track record per model,
// picks the model that has actually worked best on a shelf, and derives confidence from that record
// instead of a rule of thumb. Pure functions; the Worker feeds them rows from D1.

import { median } from './stats.ts';
import { confidenceFor, type Confidence } from './flight.ts';
import type { Prediction } from './types.ts';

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
  if (track.scored >= 20 && track.windowHitRate >= 0.8 && track.medianAbsErrorMin <= 5) return { confidence: 'HIGH', reasons, measured: true };
  if (track.windowHitRate >= 0.6) return { confidence: 'MEDIUM', reasons, measured: true };
  return { confidence: 'LOW', reasons, measured: true };
}
