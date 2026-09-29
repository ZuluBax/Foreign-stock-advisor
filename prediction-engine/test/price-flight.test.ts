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
  // Restock predicted 12:43 (window 12:33–12:53), flight 7h 18m -> leave 05:26–05:30 to land 12:44–12:48. No measured
  // aim on this prediction, so "Leave at" is the +5 fallback (owner 2026-09-29): 05:30.
  const restock = Date.UTC(2026, 8, 23, 12, 43);
  const p: Prediction = { model: 't', asOf: T0, optimal: restock, earliest: restock - 10 * MIN, latest: restock + 10 * MIN, sampleSize: 40 };

  it('works out the spec example', () => {
    const plan = planFlight({ prediction: p, flightMinutes: 438, now: Date.UTC(2026, 8, 23, 3, 0) });
    expect(new Date(plan.departEarliest!).toISOString()).toBe('2026-09-23T05:26:00.000Z');
    expect(new Date(plan.departOptimal!).toISOString()).toBe('2026-09-23T05:30:00.000Z');
    expect(new Date(plan.departLatest!).toISOString()).toBe('2026-09-23T05:30:00.000Z');
    expect(plan.state).toBe('WAIT');
    expect(plan.minutesUntilDeparture).toBe(150);
    expect(plan.expectedArrival).toBe(restock + 5 * MIN);
  });

  it('only says go when you would land 1–5 min after the restock (owner cap +5, 2026-09-29)', () => {
    const at = (h: number, m: number) => planFlight({ prediction: p, flightMinutes: 438, now: Date.UTC(2026, 8, 23, h, m) });
    // 05:25 would land 12:43, right on the restock: still WAIT (never early, even inside the restock window).
    expect(at(5, 25).state).toBe('WAIT');
    expect(at(5, 26)).toMatchObject({ state: 'FLIGHT_WINDOW_OPEN', lateRisk: false });
    expect(at(5, 30)).toMatchObject({ state: 'FLIGHT_WINDOW_OPEN', lateRisk: false });
    // 05:31 lands 12:49: 6 min after, past the cap. LATE, even though the restock window runs to 12:53.
    expect(at(5, 31).state).toBe('LATE');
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

describe('restockCycle / nextReachableRestock', () => {
  const MIN = 60_000;
  const at = (h: number, m: number) => Date.UTC(2026, 8, 23, h, m);

  it('reads the typical gap from real Japan Xanax restocks (2026-09-23)', async () => {
    const { restockCycle } = await import('../src/index.ts');
    const c = restockCycle([at(12, 40), at(14, 58), at(17, 11), at(19, 10), at(21, 30)]);
    // Gaps 138, 133, 119, 140 -> median 135.5 -> 136; spread (140-119)/2 = 10.5 -> 11.
    expect(c).toEqual({ medianMinutes: 136, spreadMinutes: 11 });
    expect(restockCycle([at(12, 40), at(14, 58)])).toBeNull(); // one gap is not a pattern
  });

  it('ignores a doubled gap (a restock bought out between checks) when working out the spread', async () => {
    const { restockCycle } = await import('../src/index.ts');
    // Gaps 138, 133, 272 (two cycles, one restock unseen), 140 -> spread from 133..140 only.
    const c = restockCycle([at(2, 0), at(4, 18), at(6, 31), at(11, 3), at(13, 23)]);
    expect(c).toEqual({ medianMinutes: 138, spreadMinutes: 5 });
  });

  it('when the next restock is out of reach, offers the one after it (the case that was missed)', async () => {
    const { nextReachableRestock } = await import('../src/index.ts');
    // Seen at 21:50: restock predicted 23:38-23:57 (best 23:46), Airstrip flight 2h38m -> leave by 21:08: missed.
    const p: Prediction = { model: 'm', asOf: at(21, 50), earliest: at(23, 38), optimal: at(23, 46), latest: at(23, 57), sampleSize: 4 };
    const later = nextReachableRestock({ prediction: p, cycle: { medianMinutes: 136, spreadMinutes: 11 }, flightMinutes: 158, now: at(21, 50) })!;
    expect(later.restocksAhead).toBe(1);
    expect(later.optimal).toBe(at(23, 46) + 136 * MIN); // ~02:02
    expect(later.departEarliest).toBe(later.optimal + MIN - 158 * MIN); // land 1 min after, ~23:25
    expect(later.departOptimal).toBe(later.optimal + 5 * MIN - 158 * MIN); // no measured aim: the +5 fallback
    expect(later.departLatest).toBe(later.optimal + 5 * MIN - 158 * MIN);
    expect(later.earliest).toBe(at(23, 38) + (136 - 11) * MIN); // one step ahead = one wobble wider
    expect(later.latest).toBe(at(23, 57) + (136 + 11) * MIN);
  });

  it('this morning (2026-09-24, Japan Xanax, Airstrip 149 min): leave window is 4 min, not 40', async () => {
    const { nextReachableRestock } = await import('../src/index.ts');
    const d = (h: number, m: number, s = 0) => Date.UTC(2026, 8, 24, h, m, s);
    // Real prediction made 07:00 TCT; the old rule said "leave 08:23–09:03", and 09:03 would have landed
    // 11:32 — after the real 10:52 restock had sold out (11:11).
    const p: Prediction = { model: 'empty-conditional', asOf: d(7, 0), earliest: d(8, 48, 29), optimal: d(8, 54, 13), latest: d(9, 6, 40), sampleSize: 8 };
    const later = nextReachableRestock({ prediction: p, cycle: { medianMinutes: 135, spreadMinutes: 11 }, flightMinutes: 149, now: d(8, 28) })!;
    expect(later.optimal).toBe(d(11, 9, 13));
    expect(later.departEarliest).toBe(d(8, 41, 13));
    expect(later.departOptimal).toBe(d(8, 45, 13));
    expect(later.departLatest).toBe(d(8, 45, 13));
  });

  it('stays out of the way when you can still make the predicted restock, or there is no pattern', async () => {
    const { nextReachableRestock } = await import('../src/index.ts');
    const p: Prediction = { model: 'm', asOf: 0, earliest: at(23, 38), optimal: at(23, 46), latest: at(23, 57), sampleSize: 4 };
    expect(nextReachableRestock({ prediction: p, cycle: { medianMinutes: 136, spreadMinutes: 11 }, flightMinutes: 60, now: at(21, 50) })).toBeNull();
    expect(nextReachableRestock({ prediction: p, cycle: null, flightMinutes: 158, now: at(21, 50) })).toBeNull();
    // Never more than 3 restocks ahead.
    expect(nextReachableRestock({ prediction: p, cycle: { medianMinutes: 10, spreadMinutes: 5 }, flightMinutes: 600, now: at(21, 50) })).toBeNull();
  });
});
