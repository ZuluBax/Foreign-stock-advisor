// All times are UTC epoch milliseconds.

/** One sighting of a shop shelf, from any provider. */
export interface Snapshot {
  t: number;
  qty: number;
  price?: number;
  provider?: string;
}

export type RestockStatus = 'CONFIRMED' | 'PROBABLE' | 'UNCONFIRMED';

/** Stock went 0 -> >0 somewhere inside (lastEmptyAt, firstStockedAt]. */
export interface RestockEvent {
  lastEmptyAt: number;
  firstStockedAt: number;
  /** Best single estimate of when the restock happened. */
  at: number;
  /** Sell-out estimate for the empty spell that this restock ended. */
  soldOutAt: number;
  /** How many candidate restock ticks fit inside the bracket (null when tick model is off). */
  candidateTicks: number | null;
  status: RestockStatus;
  /** False if tick model is on but no tick fits the bracket — evidence against the tick hypothesis. */
  tickConsistent: boolean;
}

export interface SellOutEvent {
  lastStockedAt: number;
  firstEmptyAt: number;
  at: number;
}

export interface Prediction {
  model: string;
  asOf: number;
  optimal: number;
  earliest: number;
  latest: number;
  /** Samples the model used; 0 means it could not predict. */
  sampleSize: number;
}

export interface EngineConfig {
  /** Game restock cadence in minutes, or null to not assume one. */
  tickMinutes: number | null;
  /** Bracket width (ms) up to which a restock is CONFIRMED / PROBABLE without the tick model. */
  confirmedWithinMs: number;
  probableWithinMs: number;
  /** A gap longer than this between sightings means we don't know what happened in between. */
  maxGapMs: number;
  /** Central probability mass covered by the prediction window. */
  windowCoverage: number;
  /** Half-life for recency weighting. */
  halfLifeMs: number;
  /**
   * Narrowest window we'll show. Restock times are only known to within the feed's 1–2 minute
   * reporting gaps, so a zero-width window is false precision.
   */
  minWindowMs: number;
}

export const DEFAULT_CONFIG: EngineConfig = {
  // Off by default. Prometheus publishes every restock on :00/:15/:30/:45, but on
  // 2026-09-23 our first YATA sightings showed three restocks at ~09:38–09:39, between
  // ticks. Turn on only if the benchmark's tick check shows real restocks fit a grid.
  tickMinutes: null,
  confirmedWithinMs: 2 * 60_000,
  probableWithinMs: 10 * 60_000,
  maxGapMs: 30 * 60_000,
  windowCoverage: 0.8,
  halfLifeMs: 7 * 86_400_000,
  // Measured 2026-09-23 on 52 scored live predictions: windows averaged 3.7 min (10 were zero-width),
  // misses split evenly early (18) / late (14), and the window held the restock only 37% of the time
  // despite a 1.4 min median miss. ±3 min is the smallest window consistent with that timing noise.
  minWindowMs: 6 * 60_000,
};
