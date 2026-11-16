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
  /** Empty longer than any usual wait, but not yet long enough to assume a missed restock: could come any minute. */
  overdue?: boolean;
  /** Restocks assumed to have come and sold out between our checks (MISSED_RESTOCK in models.ts); the guess counts on from them. */
  missedRestocks?: number;
  /** Where to land relative to optimal, measured per shelf by the server (bestLandingAim). Missing = +1. */
  aim?: { minutes: number; chance: number; cases: number; maxWaitMin?: number; typicalWaitMin?: number };
  /** The aim for each "Max wait abroad" choice (WAIT_CHOICES), keyed "0".."20"; "0" equals aim. */
  aims?: Record<string, { minutes: number; chance: number; cases: number; maxWaitMin?: number; typicalWaitMin?: number }>;
}

export interface EngineConfig {
  /** Game restock cadence in minutes, or null to not assume one. */
  tickMinutes: number | null;
  /** Bracket width (ms) up to which a restock is CONFIRMED / PROBABLE without the tick model. */
  confirmedWithinMs: number;
  probableWithinMs: number;
  /** A gap longer than this between sightings means we don't know what happened in between. */
  maxGapMs: number;
  /** How often the window should hold the restock (target; confidence labels are measured against it). */
  windowCoverage: number;
  /** Window = shortest..longest past wait, plus this x range / samples on each side. Tuned so windowCoverage holds. */
  windowPadPerSample: number;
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
  // Owner decision 2026-09-26: 95%, for every item (was 80%). Measured on the live log that day: shelves
  // with 20+ restocks need ±8 min for 95% (±3 for 80%); Japan Xanax ±14 min from sell-out. 99% was
  // rejected: the last 1% are missed restocks / data gaps that would stretch windows to hours.
  // A wider window does not move "Leave at" (that aims +1 after the middle guess).
  windowCoverage: 0.95,
  // Replayed 2026-09-26 (1,161 restocks): 1 -> 94.3% right, 2 -> 95.9%, 4 -> 97.3%. 2 is the smallest that
  // holds 95%; shelves with fewer than 8 restocks seen still land nearer 93%.
  windowPadPerSample: 2,
  halfLifeMs: 7 * 86_400_000,
  // Measured 2026-09-23 on 52 scored live predictions: windows averaged 3.7 min (10 were zero-width),
  // misses split evenly early (18) / late (14), and the window held the restock only 37% of the time
  // despite a 1.4 min median miss. ±3 min is the smallest window consistent with that timing noise.
  minWindowMs: 6 * 60_000,
};
