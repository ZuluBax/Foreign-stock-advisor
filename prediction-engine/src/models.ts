// Prediction models. Each is a pure function of (history known at asOf) -> Prediction | null.
// Baselines ("interval-*") mimic the simple timers other tools use, so the benchmark
// can show whether our models actually beat them.

import { currentState, detectEvents } from './events.ts';
import { median, weightedQuantile, type Weighted } from './stats.ts';
import type { EngineConfig, Prediction, RestockEvent, Snapshot } from './types.ts';

export interface ModelInput {
  snapshots: Snapshot[];
  asOf: number;
  cfg: EngineConfig;
}

type Model = (input: ModelInput) => Prediction | null;

function history(input: ModelInput) {
  // Only data visible at asOf may be used — this is what keeps the backtest honest.
  const visible = input.snapshots.filter((s) => s.t <= input.asOf);
  const { restocks } = detectEvents(visible, input.cfg);
  return { visible, restocks: restocks.filter((r) => r.status !== 'UNCONFIRMED') };
}

function ceilTick(t: number, cfg: EngineConfig): number {
  if (!cfg.tickMinutes) return t;
  const step = cfg.tickMinutes * 60_000;
  return Math.ceil(t / step) * step;
}

function point(model: string, asOf: number, t: number, n: number): Prediction {
  return { model, asOf, optimal: t, earliest: t, latest: t, sampleSize: n };
}

function intervals(restocks: RestockEvent[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < restocks.length; i++) out.push(restocks[i]!.at - restocks[i - 1]!.at);
  return out;
}

/** Baseline A: last restock + last restock-to-restock interval. */
export const intervalLast: Model = (input) => {
  const { restocks } = history(input);
  const iv = intervals(restocks);
  if (!iv.length) return null;
  return point('interval-last', input.asOf, restocks.at(-1)!.at + iv.at(-1)!, 1);
};

/** Baseline B: last restock + median interval. */
export const intervalMedian: Model = (input) => {
  const { restocks } = history(input);
  const iv = intervals(restocks);
  if (!iv.length) return null;
  return point('interval-median', input.asOf, restocks.at(-1)!.at + median(iv), iv.length);
};

/**
 * Empty-duration samples: how long the shelf stayed empty after selling out, per past cycle.
 * Unlike restock-to-restock intervals, this doesn't depend on how fast players bought the
 * stock, which varies a lot.
 */
function emptyDurations(restocks: RestockEvent[], asOf: number, halfLifeMs: number | null): Weighted[] {
  return restocks
    .filter((r) => Number.isFinite(r.soldOutAt) && r.at > r.soldOutAt)
    .map((r) => ({ value: r.at - r.soldOutAt, weight: halfLifeMs ? 2 ** (-(asOf - r.at) / halfLifeMs) : 1 }));
}

function fromEmptyDurations(name: string, input: ModelInput, samples: Weighted[], conditional: boolean): Prediction | null {
  const { cfg, asOf } = input;
  const state = currentState(history(input).visible, asOf);
  if (!state?.empty) return null; // these models predict the end of an empty spell only
  const elapsed = asOf - state.since;
  // Conditional: the shelf is still empty now, so cycles that ended sooner are impossible.
  const usable = conditional ? samples.filter((s) => s.value > elapsed) : samples;
  if (usable.length === 0) return null;
  const lo = (1 - cfg.windowCoverage) / 2;
  const q = (p: number) => state.since + weightedQuantile(usable, p);
  const floor = ceilTick(asOf + 1, cfg); // never predict the past
  const optimal = Math.max(ceilTick(q(0.5), cfg), floor);
  return {
    model: name,
    asOf,
    optimal,
    earliest: Math.min(Math.max(ceilTick(q(lo), cfg), floor), optimal),
    latest: Math.max(ceilTick(q(1 - lo), cfg), optimal),
    sampleSize: usable.length,
  };
}

/** Ours 1: sell-out + median empty duration. */
export const emptyMedian: Model = (input) =>
  fromEmptyDurations('empty-median', input, emptyDurations(history(input).restocks, input.asOf, null), false);

/** Ours 2: recency-weighted, conditioned on "still empty now". */
export const emptyConditional: Model = (input) =>
  fromEmptyDurations('empty-conditional', input, emptyDurations(history(input).restocks, input.asOf, input.cfg.halfLifeMs), true);

export const MODELS: Record<string, Model> = {
  'interval-last': intervalLast,
  'interval-median': intervalMedian,
  'empty-median': emptyMedian,
  'empty-conditional': emptyConditional,
};

export const BASELINE_MODELS = ['interval-last', 'interval-median'];
