// Walk-forward backtest. At each evaluation time we ask every predictor for the next
// restock using ONLY data visible at that moment, then score it against the restock
// that actually happened. Published third-party predictions are scored the same way,
// using what they had published at that moment.

import { currentState, detectEvents } from './events.ts';
import { MODELS } from './models.ts';
import { median } from './stats.ts';
import type { EngineConfig, Prediction, Snapshot } from './types.ts';

export interface PublishedPrediction {
  source: string;
  /** When we saw it published. */
  asOf: number;
  predicted: number;
}

export interface EvalRow {
  asOf: number;
  actual: number;
  leadMs: number; // actual - asOf
  predictor: string;
  predicted: number;
  earliest: number;
  latest: number;
}

export interface BacktestOptions {
  cfg: EngineConfig;
  /** Evaluate every N ms while the shelf is empty. */
  stepMs: number;
  /** A published prediction older than this at asOf is treated as unavailable. */
  publishedMaxAgeMs: number;
  models?: string[];
}

export function backtest(snapshots: Snapshot[], published: PublishedPrediction[], opts: BacktestOptions): EvalRow[] {
  const { cfg } = opts;
  const truth = detectEvents(snapshots, cfg).restocks.filter((r) => r.status !== 'UNCONFIRMED');
  const models = opts.models ?? Object.keys(MODELS);
  const pubBySource = new Map<string, PublishedPrediction[]>();
  for (const p of [...published].sort((a, b) => a.asOf - b.asOf)) {
    pubBySource.set(p.source, [...(pubBySource.get(p.source) ?? []), p]);
  }
  const rows: EvalRow[] = [];

  for (const r of truth) {
    if (!Number.isFinite(r.soldOutAt)) continue;
    // Evaluate from sell-out until the last moment we still saw the shelf empty.
    for (let asOf = r.soldOutAt; asOf <= r.lastEmptyAt; asOf += opts.stepMs) {
      const state = currentState(snapshots, asOf);
      if (!state?.empty) continue;
      const base = { asOf, actual: r.at, leadMs: r.at - asOf };
      for (const name of models) {
        const p: Prediction | null = MODELS[name]!({ snapshots, asOf, cfg });
        if (p) rows.push({ ...base, predictor: name, predicted: p.optimal, earliest: p.earliest, latest: p.latest });
      }
      for (const [source, list] of pubBySource) {
        const latest = lastAtOrBefore(list, asOf);
        if (latest && asOf - latest.asOf <= opts.publishedMaxAgeMs) {
          rows.push({ ...base, predictor: `published:${source}`, predicted: latest.predicted, earliest: latest.predicted, latest: latest.predicted });
        }
      }
    }
  }
  return rows;
}

function lastAtOrBefore(list: PublishedPrediction[], t: number): PublishedPrediction | null {
  let lo = 0;
  let hi = list.length - 1;
  let found: PublishedPrediction | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.asOf <= t) {
      found = list[mid]!;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

const MIN = 60_000;

export interface Score {
  predictor: string;
  n: number;
  within2m: number;
  within5m: number;
  within10m: number;
  within15m: number;
  meanAbsErrorMin: number;
  medianAbsErrorMin: number;
  /** Actual restock fell inside the predicted window. Point predictors count only exact hits. */
  windowCoverage: number;
  medianWindowMin: number;
  /** Fly to arrive at `predicted`: you were there before the restock (didn't miss it). */
  arrivedInTime: number;
  /** ...and waited 15 minutes or less. The number that matters for a flight planner. */
  goodArrival: number;
}

export function score(rows: EvalRow[]): Score[] {
  const by = new Map<string, EvalRow[]>();
  for (const r of rows) by.set(r.predictor, [...(by.get(r.predictor) ?? []), r]);
  return [...by].map(([predictor, rs]) => {
    const abs = rs.map((r) => Math.abs(r.actual - r.predicted));
    const frac = (f: (r: EvalRow) => boolean) => rs.filter(f).length / rs.length;
    return {
      predictor,
      n: rs.length,
      within2m: frac((r) => Math.abs(r.actual - r.predicted) <= 2 * MIN),
      within5m: frac((r) => Math.abs(r.actual - r.predicted) <= 5 * MIN),
      within10m: frac((r) => Math.abs(r.actual - r.predicted) <= 10 * MIN),
      within15m: frac((r) => Math.abs(r.actual - r.predicted) <= 15 * MIN),
      meanAbsErrorMin: abs.reduce((a, b) => a + b, 0) / abs.length / MIN,
      medianAbsErrorMin: median(abs) / MIN,
      windowCoverage: frac((r) => r.earliest <= r.actual && r.actual <= r.latest),
      medianWindowMin: median(rs.map((r) => r.latest - r.earliest)) / MIN,
      arrivedInTime: frac((r) => r.predicted <= r.actual),
      goodArrival: frac((r) => r.predicted <= r.actual && r.actual - r.predicted <= 15 * MIN),
    };
  });
}

/** Keep only evaluation times where every listed predictor answered — the fair head-to-head. */
export function commonRows(rows: EvalRow[], predictors: string[]): EvalRow[] {
  const count = new Map<number, Set<string>>();
  for (const r of rows) if (predictors.includes(r.predictor)) count.set(r.asOf, (count.get(r.asOf) ?? new Set()).add(r.predictor));
  const ok = new Set([...count].filter(([, s]) => s.size === predictors.length).map(([t]) => t));
  return rows.filter((r) => ok.has(r.asOf) && predictors.includes(r.predictor));
}

export const LEAD_BUCKETS: [string, number, number][] = [
  ['<30m', 0, 30 * MIN],
  ['30m–2h', 30 * MIN, 120 * MIN],
  ['2h–4h', 120 * MIN, 240 * MIN],
  ['4h+', 240 * MIN, Infinity],
];

export function byLead(rows: EvalRow[]) {
  return LEAD_BUCKETS.map(([label, lo, hi]) => ({ label, scores: score(rows.filter((r) => r.leadMs >= lo && r.leadMs < hi)) }));
}
