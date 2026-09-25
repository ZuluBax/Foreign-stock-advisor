// Synthetic fixtures only. They test the maths, not claims about Torn's real behaviour.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  backtest,
  commonRows,
  detectEvents,
  emptyConditional,
  intervalLast,
  isBlip,
  predictEmptyConditional,
  score,
  summarize,
  ticksIn,
  weightedQuantile,
  type Snapshot,
} from '../src/index.ts';

const MIN = 60_000;
const T0 = Date.UTC(2026, 8, 1, 0, 0, 0);
// Most fixtures below restock on quarter-hours, so test with the tick model on.
const cfg = { ...DEFAULT_CONFIG, tickMinutes: 15 };

describe('default config', () => {
  it('does not assume a restock grid, and uses the middle of the bracket', () => {
    expect(DEFAULT_CONFIG.tickMinutes).toBeNull();
    const [r] = detectEvents([{ t: T0, qty: 0 }, { t: T0 + 90_000, qty: 5 }], DEFAULT_CONFIG).restocks;
    expect(r).toMatchObject({ at: T0 + 45_000, status: 'CONFIRMED', candidateTicks: null });
  });

  it('models still work without ticks', () => {
    const snaps = synth([200, 40, 300, 90, 150].map((stocked) => ({ stocked, emptyFor: 100 })));
    const last = detectEvents(snaps, DEFAULT_CONFIG).restocks.at(-1)!;
    const p = emptyConditional({ snapshots: snaps, asOf: last.soldOutAt + 10 * MIN, cfg: DEFAULT_CONFIG })!;
    expect(p).not.toBeNull();
    expect(Math.abs(p.optimal - last.at)).toBeLessThan(20 * MIN);
  });
});

/** Minute-by-minute sightings of a shelf that sells out after `stocked[i]` min and restocks `emptyFor` min later on a tick. */
function synth(cycles: { stocked: number; emptyFor: number }[], start = T0): Snapshot[] {
  const out: Snapshot[] = [];
  let t = start;
  for (const c of cycles) {
    for (let m = 0; m < c.stocked; m++, t += MIN) out.push({ t, qty: 100 });
    const soldOut = t;
    const restock = Math.ceil((soldOut + c.emptyFor * MIN) / (15 * MIN)) * 15 * MIN;
    for (; t < restock; t += MIN) out.push({ t, qty: 0 });
    // First sighting after a restock lands a few seconds late, like a real crowd report.
    t += 20_000;
  }
  out.push({ t, qty: 100 });
  return out;
}

describe('summarize', () => {
  it('only treats an empty spell as predictable if we saw it start', () => {
    const alreadyEmpty = [{ t: T0, qty: 0 }, { t: T0 + MIN, qty: 0 }];
    expect(summarize(alreadyEmpty, T0 + 2 * MIN, DEFAULT_CONFIG).emptySince).toBeNull();
    const sawIt = [{ t: T0, qty: 5 }, { t: T0 + MIN, qty: 0 }, { t: T0 + 2 * MIN, qty: 0 }];
    expect(summarize(sawIt, T0 + 3 * MIN, DEFAULT_CONFIG).emptySince).toBe(T0 + MIN);
  });

  it('gives the same prediction as the history-based model', () => {
    const snaps = synth([200, 40, 300, 90, 150].map((stocked) => ({ stocked, emptyFor: 100 })));
    const last = detectEvents(snaps, DEFAULT_CONFIG).restocks.at(-1)!;
    const asOf = last.soldOutAt + 10 * MIN;
    const cut = snaps.filter((s) => s.t <= asOf);
    expect(predictEmptyConditional(summarize(cut, asOf, DEFAULT_CONFIG), asOf, DEFAULT_CONFIG)).toEqual(
      emptyConditional({ snapshots: snaps, asOf, cfg: DEFAULT_CONFIG }),
    );
  });
});

describe('ticksIn', () => {
  it('finds quarter-hour ticks inside a bracket', () => {
    expect(ticksIn(T0 + 14 * MIN, T0 + 16 * MIN, 15)).toEqual([T0 + 15 * MIN]);
    expect(ticksIn(T0 + 15 * MIN, T0 + 15 * MIN + 1, 15)).toEqual([]);
  });

  it('is unaffected by UK DST (29 Mar 2026 01:00 UTC)', () => {
    const d = Date.UTC(2026, 2, 29, 0, 50);
    expect(ticksIn(d, d + 20 * MIN, 15)).toEqual([Date.UTC(2026, 2, 29, 1, 0)]);
  });
});

describe('detectEvents', () => {
  it('pins a restock to the one tick inside a tight bracket and marks it CONFIRMED', () => {
    const snaps = [
      { t: T0 + 14 * MIN, qty: 0 },
      { t: T0 + 15 * MIN + 30_000, qty: 250 },
    ];
    const [r] = detectEvents(snaps, cfg).restocks;
    expect(r).toMatchObject({ at: T0 + 15 * MIN, status: 'CONFIRMED', candidateTicks: 1, tickConsistent: true });
  });

  it('marks wide brackets UNCONFIRMED and flags brackets with no tick', () => {
    const wide = detectEvents([{ t: T0, qty: 0 }, { t: T0 + 50 * MIN, qty: 5 }], cfg).restocks[0]!;
    expect(wide.status).toBe('UNCONFIRMED');
    const noTick = detectEvents([{ t: T0 + 1 * MIN, qty: 0 }, { t: T0 + 3 * MIN, qty: 5 }], cfg).restocks[0]!;
    expect(noTick.tickConsistent).toBe(false);
  });

  it('ignores invalid rows and unsorted input', () => {
    const snaps = [{ t: T0 + 16 * MIN, qty: 9 }, { t: T0 + 14 * MIN, qty: 0 }, { t: Number.NaN, qty: 0 }, { t: T0, qty: -3 }];
    expect(detectEvents(snaps, cfg).restocks).toHaveLength(1);
  });

  it('handles empty input', () => {
    expect(detectEvents([], cfg)).toEqual({ restocks: [], sellOuts: [] });
  });
});

describe('weightedQuantile', () => {
  it('matches the plain median with equal weights and leans toward heavy samples', () => {
    const eq = [1, 2, 3, 4, 5].map((value) => ({ value, weight: 1 }));
    expect(weightedQuantile(eq, 0.5)).toBe(3);
    expect(weightedQuantile([{ value: 1, weight: 1 }, { value: 10, weight: 9 }], 0.5)).toBeGreaterThan(5);
    expect(weightedQuantile([], 0.5)).toBeNaN();
  });
});

describe('models', () => {
  // Stocked time varies a lot (demand), empty time is steady (~2h) — the case the engine is built for.
  const cycles = [300, 45, 180, 90, 420, 60, 240, 30, 150, 360].map((stocked) => ({ stocked, emptyFor: 120 }));
  const snaps = synth(cycles);

  it('never looks into the future', () => {
    const truth = detectEvents(snaps, cfg).restocks;
    const asOf = truth[5]!.soldOutAt + 10 * MIN;
    const cut = snaps.filter((s) => s.t <= asOf);
    expect(emptyConditional({ snapshots: snaps, asOf, cfg })).toEqual(emptyConditional({ snapshots: cut, asOf, cfg }));
    expect(intervalLast({ snapshots: snaps, asOf, cfg })).toEqual(intervalLast({ snapshots: cut, asOf, cfg }));
  });

  it('returns null (not a made-up time) when there is no history', () => {
    const fresh = synth([{ stocked: 10, emptyFor: 60 }]);
    expect(emptyConditional({ snapshots: fresh, asOf: fresh[15]!.t, cfg })).toBeNull();
    expect(intervalLast({ snapshots: fresh, asOf: fresh[15]!.t, cfg })).toBeNull();
  });

  it('keeps earliest <= optimal <= latest and never predicts the past', () => {
    const truth = detectEvents(snaps, cfg).restocks;
    const asOf = truth.at(-1)!.soldOutAt + 5 * MIN;
    const p = emptyConditional({ snapshots: snaps, asOf, cfg })!;
    expect(p.earliest).toBeLessThanOrEqual(p.optimal);
    expect(p.optimal).toBeLessThanOrEqual(p.latest);
    expect(p.earliest).toBeGreaterThan(asOf);
  });
});

describe('backtest', () => {
  const cycles = [300, 45, 180, 90, 420, 60, 240, 30, 150, 360, 200, 75].map((stocked) => ({ stocked, emptyFor: 120 }));
  const snaps = synth(cycles);

  it('beats the simple interval timer when demand varies but empty time is steady', () => {
    const rows = backtest(snaps, [], { cfg, stepMs: 15 * MIN, publishedMaxAgeMs: 5 * MIN });
    const fair = commonRows(rows, ['interval-last', 'empty-conditional']);
    const s = Object.fromEntries(score(fair).map((x) => [x.predictor, x]));
    expect(s['empty-conditional']!.n).toBeGreaterThan(20);
    expect(s['empty-conditional']!.goodArrival).toBeGreaterThan(s['interval-last']!.goodArrival);
    expect(s['empty-conditional']!.medianAbsErrorMin).toBeLessThan(s['interval-last']!.medianAbsErrorMin);
  });

  it('scores published predictions using only what was published at the time', () => {
    const truth = detectEvents(snaps, cfg).restocks;
    const r = truth.at(-1)!;
    const published = [
      { source: 'demo', asOf: r.soldOutAt - 60 * MIN, predicted: r.at }, // too old at evaluation times
      { source: 'demo', asOf: r.soldOutAt, predicted: r.at + 30 * MIN },
    ];
    const rows = backtest(snaps, published, { cfg, stepMs: 15 * MIN, publishedMaxAgeMs: 10 * MIN, models: [] });
    expect(rows.length).toBe(1); // only asOf === soldOutAt is within max age
    expect(rows[0]!.predicted).toBe(r.at + 30 * MIN);
  });
});

describe('blips (a few units between restocks)', () => {
  // Three real restocks of ~2,500, each sold out, so the shelf's usual size is known.
  const cycles = (n: number): Snapshot[] =>
    Array.from({ length: n }, (_, i) => [
      { t: T0 + i * 120 * MIN, qty: 0 },
      { t: T0 + i * 120 * MIN + 1 * MIN, qty: 2500 },
      { t: T0 + i * 120 * MIN + 15 * MIN, qty: 0 },
    ]).flat();

  it('is judged against the shelf\'s own restocks, not a fixed number', () => {
    expect(isBlip(1, [2500, 2400, 2063])).toBe(true);
    expect(isBlip(1, [1, 1, 2])).toBe(false); // shelves that really restock 1 unit
    expect(isBlip(1, [2500, 2400])).toBe(false); // too little history to judge
  });

  it('does not count a blip as a restock, and keeps the empty spell it interrupted', () => {
    const t = T0 + 360 * MIN;
    const snaps = [...cycles(3), { t, qty: 0 }, { t: t + 1 * MIN, qty: 1 }, { t: t + 2 * MIN, qty: 0 }, { t: t + 100 * MIN, qty: 2500 }];
    const { restocks, sellOuts } = detectEvents(snaps, DEFAULT_CONFIG);
    expect(restocks).toHaveLength(4);
    // The 4th restock's spell started at the real sell-out (end of cycle 3), not after the blip.
    expect(restocks[3]!.soldOutAt).toBe(T0 + 255 * MIN);
    expect(sellOuts).toHaveLength(3);
  });

  it('counts a blip that grows into a real restock', () => {
    const t = T0 + 360 * MIN;
    const { restocks } = detectEvents([...cycles(3), { t, qty: 0 }, { t: t + 1 * MIN, qty: 1 }, { t: t + 2 * MIN, qty: 2500 }], DEFAULT_CONFIG);
    expect(restocks).toHaveLength(4);
    expect(restocks[3]!.firstStockedAt).toBe(t + 2 * MIN);
  });

  it('is not judged after a data gap (a real restock may have sold down unseen)', () => {
    const t = T0 + 360 * MIN;
    const { restocks } = detectEvents([...cycles(3), { t: t + 45 * MIN, qty: 1 }], DEFAULT_CONFIG);
    expect(restocks).toHaveLength(4);
  });
});
