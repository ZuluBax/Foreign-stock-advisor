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

/** Baseline B: last restock + median interval. Same maths as predictIntervalMedian. */
export const intervalMedian: Model = (input) => predictIntervalMedian(summarize(input.snapshots, input.asOf, input.cfg), input.asOf);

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

/**
 * Empty spells that can't be one real "sold out -> restocked" wait (measured 2026-09-26 on 34k feed rows):
 * - under 1/4 of the shelf's usual: a false 0 in the feed (China 276: 7,034 -> 0 -> 6,147 in a minute);
 * - over 1.7x: nearly always ~2x, with no stock seen in between — a restock bought out between our
 *   one-minute checks, so two waits look like one.
 * Left in, they stretched the 95% windows (replayed: 16 min typical, 95 min for the widest tenth).
 */
export const ODD_SPELL = { below: 0.25, above: 1.7, minKept: 5 } as const;

export function withoutOddSpells(samples: Weighted[]): Weighted[] {
  if (samples.length < ODD_SPELL.minKept) return samples;
  const m = weightedQuantile(samples, 0.5);
  const kept = samples.filter((s) => s.value >= ODD_SPELL.below * m && s.value <= ODD_SPELL.above * m);
  return kept.length >= ODD_SPELL.minKept ? kept : samples;
}

function fromEmptyDurations(name: string, emptySince: number, asOf: number, cfg: EngineConfig, samples: Weighted[], conditional: boolean): Prediction | null {
  const elapsed = asOf - emptySince;
  const clean = withoutOddSpells(samples);
  // Conditional: the shelf is still empty now, so cycles that ended sooner are impossible.
  const usable = conditional ? clean.filter((s) => s.value > elapsed) : clean;
  if (usable.length === 0) return null;
  const q = (p: number) => emptySince + weightedQuantile(usable, p);
  // Window: shortest to longest clean wait seen here, widened by windowPadPerSample x range / n each
  // side, so it tightens as history grows. Replayed on every shelf (2026-09-26): right 95.9% with
  // 12 min typical width, vs 86.9% / 16 min for the old 2.5–97.5% quantiles, which claimed 95% but
  // took the extremes of small samples at face value.
  const values = usable.map((s) => s.value);
  const all = clean.map((s) => s.value);
  const pad = (cfg.windowPadPerSample * (Math.max(...all) - Math.min(...all))) / all.length;
  const floor = ceilTick(asOf + 1, cfg); // never predict the past
  const optimal = Math.max(ceilTick(q(0.5), cfg), floor);
  let earliest = Math.min(Math.max(ceilTick(emptySince + Math.min(...values) - pad, cfg), floor), optimal);
  let latest = Math.max(ceilTick(emptySince + Math.max(...values) + pad, cfg), optimal);
  // Enforce the minimum width around the optimal time; if "not in the past" clips the start,
  // give the lost width to the end instead.
  const half = (cfg.minWindowMs ?? 0) / 2;
  earliest = Math.min(earliest, Math.max(optimal - half, floor));
  latest = Math.max(latest, optimal + half, earliest + (cfg.minWindowMs ?? 0));
  return { model: name, asOf, optimal, earliest, latest, sampleSize: usable.length };
}

/**
 * Compact per-shelf history: everything the live models need, small enough for the Worker to keep
 * per shelf and update on each restock instead of re-reading full history every time.
 */
export interface ShelfSummary {
  /** First empty sighting of the current empty spell, or null if the shelf is stocked. */
  emptySince: number | null;
  /** Confirmed/probable restocks, oldest first. emptyMs = how long the shelf was empty before it (null if unknown). */
  restocks: { at: number; emptyMs: number | null }[];
}

/** Builds a ShelfSummary from raw sightings — the same view the Worker maintains incrementally. */
export function summarize(snapshots: Snapshot[], asOf: number, cfg: EngineConfig): ShelfSummary {
  const visible = snapshots.filter((s) => s.t <= asOf);
  const restocks = detectEvents(visible, cfg).restocks.filter((r) => r.status !== 'UNCONFIRMED');
  const state = currentState(visible, asOf);
  // Only a spell we saw START (stocked -> empty) has a known sell-out time. If the shelf was
  // already empty at our first sighting, predicting from that sighting would be a guess.
  const sawSellOut = state?.empty === true && visible.some((s) => s.t < state.since && s.qty > 0);
  return {
    emptySince: sawSellOut ? state!.since : null,
    restocks: restocks.map((r) => ({ at: r.at, emptyMs: Number.isFinite(r.soldOutAt) && r.at > r.soldOutAt ? r.at - r.soldOutAt : null })),
  };
}

function summaryDurations(s: ShelfSummary, asOf: number, halfLifeMs: number | null): Weighted[] {
  return s.restocks
    .filter((r) => r.emptyMs !== null && r.at <= asOf)
    .map((r) => ({ value: r.emptyMs!, weight: halfLifeMs ? 2 ** (-(asOf - r.at) / halfLifeMs) : 1 }));
}

/** Ours 2 on a summary: recency-weighted, conditioned on "still empty now". */
export function predictEmptyConditional(s: ShelfSummary, asOf: number, cfg: EngineConfig): Prediction | null {
  if (s.emptySince === null) return null; // predicts the end of an empty spell only
  return fromEmptyDurations('empty-conditional', s.emptySince, asOf, cfg, summaryDurations(s, asOf, cfg.halfLifeMs), true);
}

/** Baseline B on a summary: last restock + median restock-to-restock gap. */
export function predictIntervalMedian(s: ShelfSummary, asOf: number): Prediction | null {
  const times = s.restocks.filter((r) => r.at <= asOf).map((r) => r.at);
  if (times.length < 2) return null;
  const gaps = times.slice(1).map((t, i) => t - times[i]!);
  return point('interval-median', asOf, times.at(-1)! + median(gaps), gaps.length);
}

/** Ours 3 on a summary: plain median of past empty spells (no weighting), still conditioned on "still empty". */
export function predictEmptyMedianConditional(s: ShelfSummary, asOf: number, cfg: EngineConfig): Prediction | null {
  if (s.emptySince === null) return null;
  return fromEmptyDurations('empty-unweighted', s.emptySince, asOf, cfg, summaryDurations(s, asOf, null), true);
}

/** Ours 4 on a summary: leans hard on the last ~2 days, for shelves whose timing drifts. */
export function predictEmptyRecent(s: ShelfSummary, asOf: number, cfg: EngineConfig): Prediction | null {
  if (s.emptySince === null) return null;
  return fromEmptyDurations('empty-recent', s.emptySince, asOf, cfg, summaryDurations(s, asOf, 2 * 86_400_000), true);
}

/**
 * Every model the live system runs, logs and scores (Worker + API). Adding one here makes it
 * compete automatically: it gets logged, scored, and chosen per shelf once it proves better.
 */
export const SUMMARY_MODELS: Record<string, (s: ShelfSummary, asOf: number, cfg: EngineConfig) => Prediction | null> = {
  'empty-conditional': predictEmptyConditional,
  'empty-unweighted': predictEmptyMedianConditional,
  'empty-recent': predictEmptyRecent,
  'interval-median': (s, asOf) => predictIntervalMedian(s, asOf),
};

/** Ours 1: sell-out + median empty duration. */
export const emptyMedian: Model = (input) => {
  const state = currentState(history(input).visible, input.asOf);
  if (!state?.empty) return null;
  return fromEmptyDurations('empty-median', state.since, input.asOf, input.cfg, emptyDurations(history(input).restocks, input.asOf, null), false);
};

/** Ours 2: recency-weighted, conditioned on "still empty now". Same maths as predictEmptyConditional. */
export const emptyConditional: Model = (input) => predictEmptyConditional(summarize(input.snapshots, input.asOf, input.cfg), input.asOf, input.cfg);

export const MODELS: Record<string, Model> = {
  'interval-last': intervalLast,
  'interval-median': intervalMedian,
  'empty-median': emptyMedian,
  'empty-conditional': emptyConditional,
};

export const BASELINE_MODELS = ['interval-last', 'interval-median'];
