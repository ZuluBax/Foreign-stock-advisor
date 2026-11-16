import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, MISSED_RESTOCK, SUMMARY_MODELS, measuredConfidence, predictEmptyConditional, trackRecord, type Prediction } from '../src/index.ts';

const MIN = 60_000;

/**
 * A shelf whose empty spells lasted `waits` minutes and whose stock lasted `life` min after each restock.
 * The last of these restocks sold out at minute 0 (the current empty spell starts there).
 */
function shelf(waits: number[], life = 3) {
  const restocks: { at: number; emptyMs: number | null }[] = [];
  let t = 0;
  for (let i = waits.length - 1; i >= 0; i--) {
    t -= life * MIN; // restock i sold out `life` min after it came
    restocks.unshift({ at: t, emptyMs: waits[i]! * MIN });
    t -= waits[i]! * MIN;
  }
  return { emptySince: 0, restocks };
}
// Japan Xanax-like: waits 110..130 (median 120), stock gone in 3 min.
const waits = Array.from({ length: 21 }, (_, k) => 110 + k);
const s = shelf(waits);
const cfg = { ...DEFAULT_CONFIG, halfLifeMs: 1e15 };

describe('missed restocks (2026-11-16: Japan Xanax empty 179 min, no prediction at all)', () => {
  it('a normal empty spell is unchanged: no flags', () => {
    const p = predictEmptyConditional(s, 60 * MIN, cfg)!;
    expect(p.optimal / MIN).toBeCloseTo(120, 0);
    expect(p.overdue).toBeUndefined();
    expect(p.missedRestocks).toBeUndefined();
  });

  it('longer than every past wait, but under 1.3x the usual: overdue, "could come any minute"', () => {
    const asOf = 140 * MIN; // longest wait 130, 1.3 x 120 = 156
    const p = predictEmptyConditional(s, asOf, cfg)!;
    expect(p).not.toBeNull();
    expect(p.overdue).toBe(true);
    expect(p.missedRestocks).toBeUndefined();
    expect(p.optimal).toBeGreaterThan(asOf);
    expect(p.optimal - asOf).toBeLessThanOrEqual(MIN);
    expect(p.earliest).toBeGreaterThan(asOf);
  });

  it('past 1.3x the usual: assumes one restock came and sold out between checks, and counts on from it', () => {
    const asOf = 175 * MIN;
    const p = predictEmptyConditional(s, asOf, cfg)!;
    expect(p.missedRestocks).toBe(1);
    expect(p.overdue).toBeUndefined();
    // Missed restock at ~120, sold out 3 min later (123), then another usual wait: ~243.
    expect(p.optimal / MIN).toBeGreaterThan(240);
    expect(p.optimal / MIN).toBeLessThan(246);
    expect(p.earliest).toBeLessThan(p.optimal);
    expect(p.latest).toBeGreaterThan(p.optimal);
  });

  it('its window is wider than a normal one (it is less certain)', () => {
    const normal = predictEmptyConditional(s, 60 * MIN, cfg)!;
    const missed = predictEmptyConditional(s, 175 * MIN, cfg)!;
    expect(missed.latest - missed.earliest).toBeGreaterThan(normal.latest - normal.earliest + 2 * MISSED_RESTOCK.padMinPerStep * MIN - MIN);
  });

  it('steps on again when two were missed', () => {
    // First missed one sold out at ~123; 160 min after that is past 1.3x again -> a second (sold out ~246).
    const asOf = (123 + 160) * MIN;
    const p = predictEmptyConditional(s, asOf, cfg)!;
    expect(p.missedRestocks).toBe(2);
    expect(p.optimal).toBeGreaterThan(asOf);
  });

  it('slow-selling shelf: never assumes a missed restock that would still be in stock now', () => {
    const slow = shelf(waits, 60); // stock lasts an hour: a restock at ~120 would be on the shelf until ~180
    const p = predictEmptyConditional(slow, 170 * MIN, cfg)!;
    expect(p.overdue).toBe(true);
    expect(p.missedRestocks).toBeUndefined();
    expect(predictEmptyConditional(slow, 200 * MIN, cfg)!.missedRestocks).toBe(1);
  });

  it(`gives up after ${MISSED_RESTOCK.maxSteps} missed restocks (the feed is probably broken)`, () => {
    expect(predictEmptyConditional(s, 5_000 * MIN, cfg)).toBeNull();
  });

  it('every empty-* summary model does it, and never predicts the past', () => {
    for (const [name, fn] of Object.entries(SUMMARY_MODELS)) {
      if (!name.startsWith('empty-')) continue;
      const p = fn(s, 175 * MIN, DEFAULT_CONFIG)!;
      expect(p, name).not.toBeNull();
      expect(p.missedRestocks, name).toBe(1);
      expect(p.optimal, name).toBeGreaterThan(175 * MIN);
    }
  });

  it('confidence: never HIGH, and says why', () => {
    const track = trackRecord(Array.from({ length: 20 }, (_, i) => ({ model: 'm', errorS: 60, earliest: 0, latest: 2, actual: 1, madeAt: i })))[0]!;
    const base: Prediction = { model: 'm', asOf: 0, optimal: 1, earliest: 0, latest: 2, sampleSize: 20 };
    expect(measuredConfidence(track, base).confidence).toBe('HIGH');
    const missed = measuredConfidence(track, { ...base, missedRestocks: 1 });
    expect(missed.confidence).toBe('MEDIUM');
    expect(missed.reasons.join(' ')).toContain('probably missed');
    const overdue = measuredConfidence(track, { ...base, overdue: true });
    expect(overdue.confidence).toBe('MEDIUM');
    expect(overdue.reasons.join(' ')).toContain('overdue');
  });
});
