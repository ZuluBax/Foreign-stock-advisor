import { describe, expect, it } from 'vitest';
import { bestLandingAim, landingWindow, planFlight, LANDING_AIM, type Prediction } from '../src/index.ts';

const MIN = 60_000;

/**
 * A shelf whose restocks come every 2 h and each last `life` min. Guess i missed by errs[i] minutes
 * (+ = restock came later than guessed) and was made 60 min ahead.
 */
function shelf(errs: number[], life = 20) {
  const restocks = errs.map((_, i) => ({ at: (i + 1) * 120 * MIN, emptyMs: i === 0 ? null : (120 - life) * MIN }));
  restocks.push({ at: (errs.length + 1) * 120 * MIN, emptyMs: (120 - life) * MIN }); // closes the last life
  const rows = errs.map((e, i) => {
    const actual = restocks[i]!.at;
    return { model: 'empty-conditional', errorS: e * 60, earliest: 0, latest: 0, actual, madeAt: actual - e * MIN - 60 * MIN };
  });
  return { rows, restocks };
}

describe('bestLandingAim (owner 2026-09-29: land when stock was found most often, +1..+5)', () => {
  it('aims later when this shelf restocks later than guessed', () => {
    const { rows, restocks } = shelf(Array(20).fill(4)); // always 4 min late
    expect(bestLandingAim(rows, 'empty-conditional', restocks)).toEqual({ minutes: 4, chance: 1, cases: 20 });
  });

  it('never aims past +5, whatever the history says', () => {
    const { rows, restocks } = shelf(Array(20).fill(9));
    const aim = bestLandingAim(rows, 'empty-conditional', restocks)!;
    expect(aim.minutes).toBeLessThanOrEqual(LANDING_AIM.maxMin);
    expect(aim.chance).toBe(0); // honest: nothing in range worked
  });

  it('ties go to the earliest landing (less time abroad with cash)', () => {
    const { rows, restocks } = shelf(Array(20).fill(0));
    expect(bestLandingAim(rows, 'empty-conditional', restocks)!.minutes).toBe(1);
  });

  it('counts a landing in the last minute of stock as sold out (time to buy)', () => {
    const { rows, restocks } = shelf(Array(20).fill(-4), 5); // restock 4 min early, gone 5 min later
    // Landing +1 = 5 min into a 5-min life: no minute left to buy. Nothing +1..+5 works.
    expect(bestLandingAim(rows, 'empty-conditional', restocks)!.chance).toBe(0);
  });

  it('needs enough guesses made 20+ min ahead, and only of the given model', () => {
    const few = shelf(Array(LANDING_AIM.minCases - 1).fill(2));
    expect(bestLandingAim(few.rows, 'empty-conditional', few.restocks)).toBeNull();
    const late = shelf(Array(20).fill(2));
    const lastMinute = late.rows.map((r) => ({ ...r, madeAt: r.actual - r.errorS * 1000 - 5 * MIN }));
    expect(bestLandingAim(lastMinute, 'empty-conditional', late.restocks)).toBeNull();
    expect(bestLandingAim(late.rows, 'empty-recent', late.restocks)).toBeNull();
  });

  it('allows for the bias shift already applied to the live guess', () => {
    const { rows, restocks } = shelf(Array(20).fill(4));
    // Guess already moved 3 min later: the restock is now only 1 min after it.
    expect(bestLandingAim(rows, 'empty-conditional', restocks, 3 * MIN)!.minutes).toBe(1);
  });
});

describe('landingWindow + planFlight use the shelf aim', () => {
  const p: Prediction = { model: 'm', asOf: 0, optimal: 300 * MIN, earliest: 290 * MIN, latest: 310 * MIN, sampleSize: 30 };

  it('no measured aim = the +5 fallback, window +1..+5', () => {
    expect(landingWindow(p)).toEqual({ afterMin: 1, aimMin: 5, byMin: 5 });
    expect(landingWindow({ ...p, aim: { minutes: 1, chance: 0.5, cases: 20 } })).toEqual({ afterMin: 1, aimMin: 1, byMin: 4 });
  });

  it('aim +5 moves "Leave at" 4 min later and widens the window to +5; never beyond +5', () => {
    const aimed = { ...p, aim: { minutes: 5, chance: 0.6, cases: 30 } };
    expect(landingWindow(aimed)).toEqual({ afterMin: 1, aimMin: 5, byMin: 5 });
    expect(landingWindow({ aim: { minutes: 12, chance: 1, cases: 30 } }).aimMin).toBe(5);
    const plan = planFlight({ prediction: aimed, flightMinutes: 100, now: 0, confidence: { confidence: 'HIGH', reasons: [] } });
    expect(plan.departOptimal).toBe(300 * MIN + 5 * MIN - 100 * MIN);
    expect(plan.departLatest).toBe(300 * MIN + 5 * MIN - 100 * MIN);
    expect(plan.expectedArrival).toBe(305 * MIN);
  });
});
