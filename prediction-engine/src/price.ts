// Estimated shop price on arrival. Foreign shop prices drift (e.g. Canada Xanax moved
// $858,806 -> $860,000 -> $860,404 within minutes on 2026-09-23), so we give an estimate and
// a likely range rather than just echoing the last number.

import { weightedQuantile } from './stats.ts';

export interface PricePoint {
  t: number;
  price: number;
}

export interface PriceEstimate {
  /** Last price seen. */
  current: number;
  currentAt: number;
  /** Recency-weighted median over the lookback window. */
  estimate: number;
  low: number;
  high: number;
  sampleSize: number;
  /** Last sighting is older than staleAfterMs — treat the number with care. */
  stale: boolean;
}

export interface PriceConfig {
  lookbackMs: number;
  halfLifeMs: number;
  staleAfterMs: number;
}

export const DEFAULT_PRICE_CONFIG: PriceConfig = {
  lookbackMs: 24 * 3_600_000,
  halfLifeMs: 6 * 3_600_000,
  staleAfterMs: 2 * 3_600_000,
};

export function estimatePrice(points: PricePoint[], asOf: number, cfg: PriceConfig = DEFAULT_PRICE_CONFIG): PriceEstimate | null {
  const visible = points
    .filter((p) => p.t <= asOf && Number.isFinite(p.price) && p.price > 0)
    .sort((a, b) => a.t - b.t);
  const last = visible.at(-1);
  if (!last) return null;
  const recent = visible.filter((p) => p.t >= asOf - cfg.lookbackMs);
  const window = recent.length ? recent : [last];
  const weighted = window.map((p) => ({ value: p.price, weight: 2 ** (-(asOf - p.t) / cfg.halfLifeMs) }));
  return {
    current: last.price,
    currentAt: last.t,
    estimate: Math.round(weightedQuantile(weighted, 0.5)),
    low: Math.round(weightedQuantile(weighted, 0.1)),
    high: Math.round(weightedQuantile(weighted, 0.9)),
    sampleSize: window.length,
    stale: asOf - last.t > cfg.staleAfterMs,
  };
}

export interface PriceEvalRow {
  horizonMs: number;
  actual: number;
  estimate: number;
  naive: number;
  inRange: boolean;
}

/**
 * Walk-forward test: at each sighting, estimate the price `horizon` later and compare with the
 * first sighting at or after that time (within toleranceMs). "naive" = just use the current price.
 */
export function backtestPrice(points: PricePoint[], horizonsMs: number[], toleranceMs = 10 * 60_000, cfg = DEFAULT_PRICE_CONFIG): PriceEvalRow[] {
  const sorted = [...points].filter((p) => p.price > 0).sort((a, b) => a.t - b.t);
  const rows: PriceEvalRow[] = [];
  let j = 0;
  for (const h of horizonsMs) {
    j = 0;
    for (const p of sorted) {
      const target = p.t + h;
      while (j < sorted.length && sorted[j]!.t < target) j++;
      const actual = sorted[j];
      if (!actual || actual.t - target > toleranceMs) continue;
      const est = estimatePrice(sorted, p.t, cfg);
      if (!est) continue;
      rows.push({ horizonMs: h, actual: actual.price, estimate: est.estimate, naive: est.current, inRange: est.low <= actual.price && actual.price <= est.high });
    }
  }
  return rows;
}
