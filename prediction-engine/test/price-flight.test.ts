import { describe, expect, it } from 'vitest';
import { backtestPrice, estimatePrice, planFlight, confidenceFor, runsToSnapshots, detectEvents, DEFAULT_CONFIG, type Prediction } from '../src/index.ts';

describe('runsToSnapshots', () => {
  it('rebuilds the last empty sighting so restock timing stays exact', () => {
    const snaps = runsToSnapshots([
      { provider: 'yata', qty: 250, price: 9, first_seen_at: 3_000, prev_last_seen_at: 2_000 },
      { provider: 'yata', qty: 0, price: 9, first_seen_at: 1_000, prev_last_seen_at: null },
    ]);
    expect(snaps.map((s) => [s.t, s.qty, !!s.derived])).toEqual([[1_000, 0, false], [2_000, 0, true], [3_000, 250, false]]);
    const [r] = detectEvents(snaps, DEFAULT_CONFIG).restocks;
    expect(r).toMatchObject({ lastEmptyAt: 2_000, firstStockedAt: 3_000 });
    // Derived points carry no price, so price estimates can't be skewed by copied values.
    expect(snaps[1]!.price).toBeUndefined();
  });
});

const MIN = 60_000;
const H = 60 * MIN;
const T0 = Date.UTC(2026, 8, 23, 0, 0);

describe('estimatePrice', () => {
  it('returns null with no data, never a made-up price', () => {
    expect(estimatePrice([], T0)).toBeNull();
    expect(estimatePrice([{ t: T0 + H, price: 5 }], T0)).toBeNull(); // only future data
  });

  it('gives a recency-weighted estimate and a range around real drift', () => {
    const pts = [858_806, 860_000, 860_404, 859_500, 861_000].map((price, i) => ({ t: T0 + i * 10 * MIN, price }));
    const e = estimatePrice(pts, T0 + 50 * MIN)!;
    expect(e.current).toBe(861_000);
    expect(e.low).toBeLessThanOrEqual(e.estimate);
    expect(e.estimate).toBeLessThanOrEqual(e.high);
    expect(e.estimate).toBeGreaterThan(858_806);
    expect(e.stale).toBe(false);
  });

  it('flags stale data and ignores zero/invalid prices', () => {
    const e = estimatePrice([{ t: T0, price: 0 }, { t: T0 + MIN, price: 100 }], T0 + 5 * H)!;
    expect(e.current).toBe(100);
    expect(e.stale).toBe(true);
  });

  it('backtests against the price actually seen later', () => {
    const pts = Array.from({ length: 30 }, (_, i) => ({ t: T0 + i * 10 * MIN, price: 1000 + (i % 3) }));
    const rows = backtestPrice(pts, [30 * MIN]);
    expect(rows.length).toBeGreaterThan(20);
    expect(rows.every((r) => r.actual >= 1000 && r.actual <= 1002)).toBe(true);
  });
});

const pred = (optimalOffsetMin: number, width = 20, n = 30): Prediction => ({
  model: 'test',
  asOf: T0,
  optimal: T0 + optimalOffsetMin * MIN,
  earliest: T0 + (optimalOffsetMin - width / 2) * MIN,
  latest: T0 + (optimalOffsetMin + width / 2) * MIN,
  sampleSize: n,
});

describe('planFlight', () => {
  // Restock predicted 12:43 (window 12:33–12:53), flight 7h 18m -> leave 05:25.
  const restock = Date.UTC(2026, 8, 23, 12, 43);
  const p: Prediction = { model: 't', asOf: T0, optimal: restock, earliest: restock - 10 * MIN, latest: restock + 10 * MIN, sampleSize: 40 };

  it('works out the spec example', () => {
    const plan = planFlight({ prediction: p, flightMinutes: 438, now: Date.UTC(2026, 8, 23, 3, 0) });
    expect(new Date(plan.departOptimal!).toISOString()).toBe('2026-09-23T05:25:00.000Z');
    expect(plan.state).toBe('WAIT');
    expect(plan.minutesUntilDeparture).toBe(145);
    expect(plan.expectedArrival).toBe(restock);
  });

  it('opens the window, flags late risk after optimal, then goes LATE', () => {
    const at = (h: number, m: number) => planFlight({ prediction: p, flightMinutes: 438, now: Date.UTC(2026, 8, 23, h, m) });
    expect(at(5, 20)).toMatchObject({ state: 'FLIGHT_WINDOW_OPEN', lateRisk: false });
    expect(at(5, 30)).toMatchObject({ state: 'FLIGHT_WINDOW_OPEN', lateRisk: true });
    expect(at(5, 40).state).toBe('LATE');
  });

  it('is LOW_CONFIDENCE with no prediction or thin history, and says why', () => {
    expect(planFlight({ prediction: null, flightMinutes: 225, now: T0 }).state).toBe('LOW_CONFIDENCE');
    const thin = planFlight({ prediction: pred(300, 20, 3), flightMinutes: 225, now: T0 });
    expect(thin.state).toBe('LOW_CONFIDENCE');
    expect(thin.reasons.join(' ')).toMatch(/Fewer than 5/);
  });

  it('reports IN_STOCK instead of pretending to plan', () => {
    expect(planFlight({ prediction: pred(300), flightMinutes: 225, now: T0, inStock: true }).state).toBe('IN_STOCK');
  });

  it('rejects nonsense flight times', () => {
    expect(() => planFlight({ prediction: null, flightMinutes: 0, now: T0 })).toThrow();
  });

  it('confidence labels follow the published rules', () => {
    expect(confidenceFor(pred(100, 20, 30)).confidence).toBe('HIGH');
    expect(confidenceFor(pred(100, 90, 30)).confidence).toBe('MEDIUM');
    expect(confidenceFor(pred(100, 20, 10)).confidence).toBe('MEDIUM');
  });
});
