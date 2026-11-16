// Measured accuracy: turns scored predictions (prediction_log rows) into a track record per model,
// picks the model that has actually worked best on a shelf, and derives confidence from that record
// instead of a rule of thumb. Pure functions; the Worker feeds them rows from D1.

import { median } from './stats.ts';
import { ODD_SPELL } from './models.ts';
import { confidenceFor, LANDING_WINDOW, type Confidence } from './flight.ts';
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
  // Off the usual pattern (MISSED_RESTOCK in models.ts, 2026-11-16): never HIGH, and say why first.
  const offPattern = prediction.missedRestocks
    ? `A restock was probably missed (it came and sold out between our checks)${prediction.missedRestocks > 1 ? ` ${prediction.missedRestocks} times` : ''}, so this guess counts on from it.`
    : prediction.overdue ? 'The restock is overdue: empty longer than any usual wait here.' : null;
  if (offPattern) {
    const { overdue: _o, missedRestocks: _m, ...plain } = prediction;
    const c = measuredConfidence(track, plain);
    return { ...c, confidence: c.confidence === 'HIGH' ? 'MEDIUM' : c.confidence, reasons: [offPattern, ...c.reasons] };
  }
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

// ---- Landing aim per shelf (owner decision 2026-09-29) -------------------------------------------
// Replaces the fixed "land +1 min after the predicted restock". Guesses made 1–2 h ahead miss both ways
// (Japan Xanax, 97 guesses: 36% within 5 min, 27% 5+ min early, 37% 5+ min late), so landing +1 got stock
// only 41% of the time; 49% landed before the restock and stood abroad with cash. For each shelf we replay
// its own scored guesses: "had the player landed N min after this guess, was there stock?" and aim for the
// N that worked most often. Owner cap: never more than +5 (every extra minute abroad risks a mugging).
// Owner decision 2026-11-15 (replay of ~1,200 real Xanax restocks, 2026-09-23..11-15): guesses miss late
// more than early (Japan by Airstrip, last 28 days: p25 −7, p75 +18 min), so the odds of stock are almost
// flat from +1 to +8 while "landed before the restock" falls (Japan 56% at +1, 48% at +4). So: take the
// LATEST aim within nearBest of the best odds, and let shelves whose stock lasts 30+ min aim up to +10
// (UK Xanax, ~4 h on the shelf: +7 got stock 92% vs 58% at +1, never sold out).
export const LANDING_AIM = {
  minMin: 1,
  /** Cap for fast-selling shelves (stock gone in under slowShelfLifeMin). */
  maxMin: 5,
  /** Cap for slow-selling shelves: a later landing there costs no stock. */
  slowShelfMaxMin: LANDING_WINDOW.maxAimMin,
  /** Median minutes the stock lasts after a restock, at or above which a shelf counts as slow-selling. */
  slowShelfLifeMin: 30,
  /** A later aim is taken when its odds are at most this far (share of cases) below the best aim's. */
  nearBest: 0.03,
  /** Longest "Max wait abroad" a player can choose (owner 2026-11-15). */
  maxWaitMin: LANDING_WINDOW.maxWaitMin,
  /** Fewer checked guesses than this and the shelf uses the fallback, LANDING_WINDOW.aimMin (too little to judge). */
  minCases: 15,
  /** Only guesses made this far ahead: players can't fly on a guess made 5 minutes before. */
  minLeadMin: 20,
  /** Buying takes a moment: landing in the stock's last minute counts as sold out (landing-backtest.mjs). */
  buyMin: 1,
} as const;

/**
 * "Max wait abroad" choices (owner 2026-11-15, max 20). Replay of the last 28 days, Japan Xanax by Airstrip:
 * stock found 24% with no wait, 41% waiting up to 10, 57% up to 20 (typical wait about half the max);
 * Canada 42% -> 73% -> 92%. The cost is time standing abroad with cash (mugging risk): the player's call.
 */
export const WAIT_CHOICES = [0, 5, 10, 15, 20] as const;

export interface LandingAim {
  /** Land this many minutes after the (shifted) predicted restock; negative = before it, then wait. */
  minutes: number;
  /** Share of this shelf's past guesses where landing then found stock (0–1). */
  chance: number;
  /** How many past guesses that was measured on. */
  cases: number;
  /** Only with a wait: the longest wait abroad allowed, and the typical wait when the restock came after landing. */
  maxWaitMin?: number;
  typicalWaitMin?: number;
}

/** Minutes each restock's stock lasted, keyed by the restock time (same pairing as landing-backtest.mjs). */
export function lifeByRestock(restocks: KnownRestock[]): Map<number, number> {
  const out = new Map<number, number>();
  for (let i = 0; i + 1 < restocks.length; i++) {
    const next = restocks[i + 1]!;
    if (next.emptyMs === null) continue; // sell-out not seen
    const minutes = (next.at - next.emptyMs - restocks[i]!.at) / 60_000;
    if (minutes > 0 && minutes < 24 * 60) out.set(Math.round(restocks[i]!.at), minutes);
  }
  return out;
}

/**
 * The landing offset to aim for, replaying this shelf's scored guesses of `model`: the LATEST offset whose
 * stock-found count is within LANDING_AIM.nearBest of the best one (later = less often landing before the
 * restock), from +minMin up to +maxMin, or +slowShelfMaxMin when the stock usually lasts slowShelfLifeMin+.
 * shiftMs = the bias shift applied to the live prediction (the log holds raw guesses).
 * maxWaitMin (0..LANDING_AIM.maxWaitMin): the player will stand abroad up to this long for the restock, so a
 * landing before it also counts when the restock came within that wait; offsets then start at minMin − wait.
 * Rows need madeAt. Null when there are too few usable guesses: callers then use LANDING_WINDOW.aimMin.
 */
export function bestLandingAim(rows: (ScoredRow & { madeAt?: number })[], model: string, restocks: KnownRestock[], shiftMs = 0, maxWaitMin = 0): LandingAim | null {
  const wait = Math.min(LANDING_AIM.maxWaitMin, Math.max(0, Math.round(Number.isFinite(maxWaitMin) ? maxWaitMin : 0)));
  const lives = lifeByRestock(restocks);
  const cases: { late: number; life: number }[] = [];
  for (const r of rows) {
    if (r.model !== model || r.madeAt === undefined) continue;
    const optimal = r.actual - r.errorS * 1000;
    if (optimal - r.madeAt < LANDING_AIM.minLeadMin * 60_000) continue;
    const life = lives.get(Math.round(r.actual));
    if (life === undefined) continue;
    cases.push({ late: (r.errorS * 1000 - shiftMs) / 60_000, life });
  }
  if (cases.length < LANDING_AIM.minCases) return null;
  const slowShelf = lives.size > 0 && median([...lives.values()]) >= LANDING_AIM.slowShelfLifeMin;
  const maxMin = slowShelf ? LANDING_AIM.slowShelfMaxMin : LANDING_AIM.maxMin;
  const got: { minutes: number; n: number }[] = [];
  for (let m = LANDING_AIM.minMin - wait; m <= maxMin; m++) {
    got.push({ minutes: m, n: cases.filter((c) => m >= c.late - wait && m <= c.late + c.life - LANDING_AIM.buyMin).length });
  }
  const bestN = Math.max(...got.map((g) => g.n));
  // Small epsilon: 0.03 x 100 cases must allow exactly 3 fewer despite floating-point rounding.
  const chosen = got.filter((g) => g.n >= bestN - LANDING_AIM.nearBest * cases.length - 1e-9).at(-1)!;
  const aim: LandingAim = { minutes: chosen.minutes, chance: chosen.n / cases.length, cases: cases.length };
  if (wait === 0) return aim;
  const waits = cases.filter((c) => chosen.minutes < c.late && chosen.minutes >= c.late - wait).map((c) => c.late - chosen.minutes);
  return { ...aim, maxWaitMin: wait, typicalWaitMin: waits.length ? Math.round(median(waits)) : 0 };
}

/** bestLandingAim for every WAIT_CHOICES value, keyed "0".."20" (same cases each time, so all or none). */
export function landingAims(rows: (ScoredRow & { madeAt?: number })[], model: string, restocks: KnownRestock[], shiftMs = 0): Record<string, LandingAim> | null {
  const out: Record<string, LandingAim> = {};
  for (const w of WAIT_CHOICES) {
    const aim = bestLandingAim(rows, model, restocks, shiftMs, w);
    if (!aim) return null;
    out[String(w)] = aim;
  }
  return out;
}
