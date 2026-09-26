import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, chooseModel, oddRestockTimes, scoredOnRealSpells, realRestocks, measuredConfidence, predictEmptyConditional, trackRecord, SUMMARY_MODELS, type ScoredRow, type Prediction } from '../src/index.ts';

const MIN = 60_000;
const row = (model: string, errMin: number, windowHalfMin = 5): ScoredRow => {
  const optimal = 1_000 * MIN;
  const actual = optimal + errMin * MIN;
  return { model, errorS: errMin * 60, earliest: optimal - windowHalfMin * MIN, latest: optimal + windowHalfMin * MIN, actual };
};
const many = (model: string, errs: number[], half = 5) => errs.map((e) => row(model, e, half));
const pred: Prediction = { model: 'empty-conditional', asOf: 0, optimal: 60 * MIN, earliest: 55 * MIN, latest: 65 * MIN, sampleSize: 30 };

describe('trackRecord', () => {
  it('measures ±5 min hits, window hits and median miss per model', () => {
    const [t] = trackRecord(many('a', [1, -2, 4, 8, -12]));
    expect(t).toMatchObject({ model: 'a', scored: 5, within5m: 3 / 5, windowHits: 3, windowHitRate: 3 / 5, medianAbsErrorMin: 4 });
  });
});

describe('chooseModel', () => {
  const available = Object.keys(SUMMARY_MODELS);

  it('keeps the default until models have enough checked predictions', () => {
    const tracks = trackRecord([...many('interval-median', [0, 0, 0]), ...many('empty-conditional', [9, 9, 9])]);
    expect(chooseModel(tracks, available).model).toBe('empty-conditional');
  });

  it('picks the best measured model — even a baseline, if it really is better', () => {
    const tracks = trackRecord([...many('interval-median', Array(12).fill(1)), ...many('empty-conditional', Array(12).fill(9))]);
    const c = chooseModel(tracks, available);
    expect(c.model).toBe('interval-median');
    expect(c.reason).toMatch(/100% within ±5 min over 12/);
  });

  it('ignores models this shelf can no longer run', () => {
    const tracks = trackRecord(many('retired-model', Array(20).fill(0)));
    expect(chooseModel(tracks, available).model).toBe('empty-conditional');
  });
});

describe('measuredConfidence', () => {
  it('is LOW with no prediction', () => {
    expect(measuredConfidence(null, null).confidence).toBe('LOW');
  });

  it('never claims HIGH on theory alone, and says why', () => {
    const c = measuredConfidence(null, pred);
    expect(c.confidence).toBe('MEDIUM');
    expect(c.measured).toBe(false);
    expect(c.reasons.join(' ')).toMatch(/not enough to measure/);
  });

  it('is HIGH only with a strong measured record', () => {
    const [t] = trackRecord(many('empty-conditional', [...Array(18).fill(1), 20, 30]));
    const c = measuredConfidence(t!, pred);
    expect(c).toMatchObject({ confidence: 'HIGH', measured: true });
    expect(c.reasons[0]).toBe('The predicted window was right 18 of 20 times here.');
  });

  it('follows the 95% window target: right 17 of 20 (85%) is no longer HIGH', () => {
    expect(DEFAULT_CONFIG.windowCoverage).toBe(0.95);
    const [t] = trackRecord(many('empty-conditional', [...Array(17).fill(1), 20, 30, 40]));
    expect(measuredConfidence(t!, pred).confidence).toBe('MEDIUM');
  });

  it('window = shortest..longest past wait plus 2 x range / n each side, for every item', () => {
    // 40 past waits of 100..139 min (range 39): pad = 2 x 39 / 40 = 1.95 min.
    const restocks = Array.from({ length: 40 }, (_, k) => ({ at: -(40 - k) * 1_000 * MIN, emptyMs: (100 + k) * MIN }));
    const p = predictEmptyConditional({ emptySince: 0, restocks }, 1, { ...DEFAULT_CONFIG, halfLifeMs: 1e15 })!;
    expect(p.earliest / MIN).toBeCloseTo(98.05, 1);
    expect(p.latest / MIN).toBeCloseTo(140.95, 1);
  });

  it('ignores odd waits (false 0s and restocks bought out between checks) so they cannot stretch the window', () => {
    const waits = [118, 120, 115, 122, 119, 121, 117, 1.5, 236];
    const restocks = waits.map((w, k) => ({ at: -(waits.length - k) * 1_000 * MIN, emptyMs: w * MIN }));
    const p = predictEmptyConditional({ emptySince: 0, restocks }, 1, { ...DEFAULT_CONFIG, halfLifeMs: 1e15 })!;
    expect(p.earliest / MIN).toBeGreaterThan(110);
    expect(p.latest / MIN).toBeLessThan(130);
  });
});

describe('fair scoring (odd restocks left out)', () => {
  const R = (at: number, w: number | null) => ({ at, emptyMs: w === null ? null : w * MIN });
  const restocks = [R(1, 60), R(2, 62), R(3, 58), R(4, 61), R(5, 1), R(6, 125), R(7, 59), R(8, null)];

  it('finds odd restocks from the shelf\'s own usual wait', () => {
    expect([...oddRestockTimes(restocks)].sort()).toEqual([5, 6]);
    expect(oddRestockTimes(restocks.slice(0, 4)).size).toBe(0); // too little history to judge
  });

  it('drops scores checked against an odd restock, keeps the rest', () => {
    const rows = [1, 5, 6, 7, 99].map((actual) => ({ actual }));
    expect(scoredOnRealSpells(rows, restocks).map((r) => r.actual)).toEqual([1, 7, 99]);
  });

  it('drops fake restocks (a false 0 a minute long) before working out the restock cycle', () => {
    expect(realRestocks(restocks).map((r) => r.at)).toEqual([1, 2, 3, 4, 6, 7, 8]);
  });

  it('drops to MEDIUM or LOW when the window is often wrong', () => {
    expect(measuredConfidence(trackRecord(many('x', [1, 1, 1, 20, 1, 1]))[0]!, pred).confidence).toBe('MEDIUM');
    expect(measuredConfidence(trackRecord(many('x', [20, 20, 20, 1, 1]))[0]!, pred).confidence).toBe('LOW');
  });
});

describe('SUMMARY_MODELS', () => {
  // Our models never predict the past; the interval baseline can (that weakness is part of what we measure).
  it('all run on the same summary; ours never predict the past', () => {
    const s = { emptySince: 100 * MIN, restocks: [10, 20, 30, 40, 50].map((m) => ({ at: m * MIN, emptyMs: 90 * MIN })) };
    for (const [name, fn] of Object.entries(SUMMARY_MODELS)) {
      const p = fn(s, 120 * MIN, DEFAULT_CONFIG);
      expect(p, name).not.toBeNull();
      expect(p!.model).toBe(name);
      if (name.startsWith('empty-')) expect(p!.optimal, name).toBeGreaterThan(120 * MIN - 1);
    }
  });
});

describe('minimum window', () => {
  // History: 5 past restocks (well before the prediction), each after a 60-min empty spell.
  const history = [1, 2, 3, 4, 5].map((h) => ({ at: h * 100 * MIN, emptyMs: 60 * MIN }));
  const soldOut = 1_000 * MIN;

  it('never shows a window narrower than 6 minutes, even when history is identical', () => {
    const p = predictEmptyConditional({ emptySince: soldOut, restocks: history }, soldOut + 10 * MIN, DEFAULT_CONFIG)!;
    expect(p.optimal).toBe(soldOut + 60 * MIN);
    expect(p.earliest).toBe(soldOut + 57 * MIN);
    expect(p.latest).toBe(soldOut + 63 * MIN);
  });

  it('shifts the window forward instead of starting it in the past', () => {
    const asOf = soldOut + 59 * MIN;
    const p = predictEmptyConditional({ emptySince: soldOut, restocks: history }, asOf, DEFAULT_CONFIG)!;
    expect(p.earliest).toBeGreaterThan(asOf);
    expect(p.latest - p.earliest).toBeGreaterThanOrEqual(6 * MIN);
  });
});
