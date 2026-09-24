import { describe, expect, it } from 'vitest';
import { applyBiasShift, biasShiftItems, biasShiftMs, type Prediction, type ScoredRow } from '../src/index.ts';

const MIN = 60_000;
const row = (actualMin: number, errMin: number, model = 'm'): ScoredRow => ({ model, errorS: errMin * 60, earliest: 0, latest: 0, actual: actualMin * MIN });

describe('biasShiftMs', () => {
  it('uses one miss per restock (the newest prediction before it), median, only after 3 restocks', () => {
    // Newest first. Restock 300: newest prediction said -6 (an older one said -20: ignored).
    const rows = [row(300, -6), row(300, -20), row(200, -9), row(100, -5)];
    expect(biasShiftMs(rows, 'm')).toBe(-6 * MIN);
    expect(biasShiftMs(rows.slice(0, 3), 'm')).toBe(0); // only 2 restocks: not enough to shift
    expect(biasShiftMs([...rows, row(50, 30, 'other')], 'other')).toBe(0); // other model's record only
  });

  it('never moves more than 15 minutes', () => {
    expect(biasShiftMs([row(3, -40), row(2, -40), row(1, -40)], 'm')).toBe(-15 * MIN);
    expect(biasShiftMs([row(3, 40), row(2, 40), row(1, 40)], 'm')).toBe(15 * MIN);
  });
});

describe('applyBiasShift', () => {
  const now = 1_000 * MIN;
  const p: Prediction = { model: 'm', asOf: now, earliest: now + 100 * MIN, optimal: now + 110 * MIN, latest: now + 125 * MIN, sampleSize: 9 };

  it('moves the whole window and says by how much', () => {
    expect(applyBiasShift(p, -6 * MIN, now)).toMatchObject({ earliest: now + 94 * MIN, optimal: now + 104 * MIN, latest: now + 119 * MIN, biasShiftMs: -6 * MIN });
    expect(applyBiasShift(p, 0, now)).toEqual({ ...p, biasShiftMs: 0 });
  });

  it('never predicts the past: the shelf is still empty now', () => {
    const soon: Prediction = { ...p, earliest: now + 2 * MIN, optimal: now + 5 * MIN, latest: now + 10 * MIN };
    const s = applyBiasShift(soon, -15 * MIN, now);
    expect(s.optimal).toBe(now + MIN);
    expect(s.earliest).toBeGreaterThanOrEqual(now);
    expect(s.latest).toBeGreaterThanOrEqual(s.optimal);
    expect(s.biasShiftMs).toBe(-4 * MIN); // what was really applied
  });
});

describe('biasShiftItems', () => {
  it('reads the comma list; empty means off', () => {
    expect([...biasShiftItems('206')]).toEqual([206]);
    expect([...biasShiftItems(' 206, 207 ,x')]).toEqual([206, 207]);
    expect(biasShiftItems('').size).toBe(0);
    expect(biasShiftItems(undefined).size).toBe(0);
  });
});
