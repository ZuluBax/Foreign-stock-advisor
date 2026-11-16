import { describe, expect, it } from 'vitest';
import { bestLandingAim, landingAims, landingWindow, planFlight, LANDING_AIM, WAIT_CHOICES, type Prediction } from '../src/index.ts';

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

describe('bestLandingAim (owner 2026-09-29 / 2026-11-15: latest landing with near-best odds)', () => {
  it('aims later when this shelf restocks later than guessed', () => {
    // Always 4 min late; stock lasts 1 min, so only landing exactly +4 works.
    const { rows, restocks } = shelf(Array(20).fill(4), 1);
    expect(bestLandingAim(rows, 'empty-conditional', restocks)).toEqual({ minutes: 4, chance: 1, cases: 20 });
  });

  it('never aims past +5 on a fast-selling shelf, whatever the history says', () => {
    const { rows, restocks } = shelf(Array(20).fill(9)); // stock lasts 20 min: fast
    const aim = bestLandingAim(rows, 'empty-conditional', restocks)!;
    expect(aim.minutes).toBeLessThanOrEqual(LANDING_AIM.maxMin);
    expect(aim.chance).toBe(0); // honest: nothing in range worked
  });

  it('ties go to the LATEST landing: same odds, but less often standing abroad before the restock', () => {
    const { rows, restocks } = shelf(Array(20).fill(0));
    expect(bestLandingAim(rows, 'empty-conditional', restocks)!.minutes).toBe(5);
  });

  it('takes a later landing within 3 points of the best, not one further off', () => {
    // 100 guesses, stock lasts 3 min after each restock (Japan Xanax, 2026-11). Restock came
    // 0 min late: stock at +1..+2; 2 min late: +2..+4; 3 min late: +3..+5; 10 min early: never.
    const odds = (late0: number, late3: number) =>
      shelf([...Array(late0).fill(0), ...Array(30).fill(2), ...Array(late3).fill(3), ...Array(70 - late0 - late3).fill(-10)], 3);
    // got: +1 30, +2 60 (best), +3 58, +4 58, +5 28 -> +4 is the latest within 3 points
    const close = odds(30, 28);
    expect(bestLandingAim(close.rows, 'empty-conditional', close.restocks)).toEqual({ minutes: 4, chance: 0.58, cases: 100 });
    // got: +2 60 (best), +3/+4 56 -> 4 points off, so stay at +2
    const far = odds(30, 26);
    expect(bestLandingAim(far.rows, 'empty-conditional', far.restocks)).toEqual({ minutes: 2, chance: 0.6, cases: 100 });
  });

  it('lets a slow-selling shelf (stock lasts 30+ min) aim up to +10', () => {
    const { rows, restocks } = shelf(Array(20).fill(9), 120); // UK Xanax: stock lasts hours
    expect(bestLandingAim(rows, 'empty-conditional', restocks)).toEqual({ minutes: LANDING_AIM.slowShelfMaxMin, chance: 1, cases: 20 });
    expect(LANDING_AIM.slowShelfMaxMin).toBe(10);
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
    const { rows, restocks } = shelf(Array(20).fill(4), 1);
    // Guess already moved 3 min later: the restock is now only 1 min after it, and only +1 works.
    expect(bestLandingAim(rows, 'empty-conditional', restocks, 3 * MIN)!.minutes).toBe(1);
  });
});

describe('landingWindow + planFlight use the shelf aim', () => {
  const p: Prediction = { model: 'm', asOf: 0, optimal: 300 * MIN, earliest: 290 * MIN, latest: 310 * MIN, sampleSize: 30 };

  it('no measured aim = the +5 fallback, window +1..+5', () => {
    expect(landingWindow(p)).toEqual({ afterMin: 1, aimMin: 5, byMin: 5 });
    expect(landingWindow({ ...p, aim: { minutes: 1, chance: 0.5, cases: 20 } })).toEqual({ afterMin: 1, aimMin: 1, byMin: 4 });
  });

  it('aim +5 moves "Leave at" 4 min later and widens the window to +5; never beyond +10 (slow shelves)', () => {
    const aimed = { ...p, aim: { minutes: 5, chance: 0.6, cases: 30 } };
    expect(landingWindow(aimed)).toEqual({ afterMin: 1, aimMin: 5, byMin: 5 });
    expect(landingWindow({ aim: { minutes: 12, chance: 1, cases: 30 } }).aimMin).toBe(10);
    expect(landingWindow({ aim: { minutes: 8, chance: 1, cases: 30 } })).toEqual({ afterMin: 1, aimMin: 8, byMin: 8 });
    const plan = planFlight({ prediction: aimed, flightMinutes: 100, now: 0, confidence: { confidence: 'HIGH', reasons: [] } });
    expect(plan.departOptimal).toBe(300 * MIN + 5 * MIN - 100 * MIN);
    expect(plan.departLatest).toBe(300 * MIN + 5 * MIN - 100 * MIN);
    expect(plan.expectedArrival).toBe(305 * MIN);
  });
});

describe('max wait abroad (owner 2026-11-15: player may choose to land before the restock and wait, up to 20 min)', () => {
  // 3-min stock (Japan Xanax 2026-11). Restock came 0, 6 or 12 min after the guess, 20 guesses each.
  const spread = () => shelf([...Array(20).fill(0), ...Array(20).fill(6), ...Array(20).fill(12)], 3);

  it('0 min wait = the normal aim, unchanged shape', () => {
    const { rows, restocks } = spread();
    expect(bestLandingAim(rows, 'empty-conditional', restocks, 0, 0)).toEqual(bestLandingAim(rows, 'empty-conditional', restocks));
  });

  it('with a wait, may land BEFORE the guess and reports the typical wait', () => {
    const { rows, restocks } = spread();
    // No wait: only one group can be hit (1/3). Waiting up to 15: land at 0 catches 0 (on time), 6 (wait 6), 12 (wait 12).
    // Latest offset with all 60: land at 0 (land +1 misses the 0-late group: 1 > 0 + 3 - 1? no, 1 <= 2 -> still hit; +2 ok too).
    const aim = bestLandingAim(rows, 'empty-conditional', restocks, 0, 15)!;
    expect(aim.chance).toBe(1);
    expect(aim.minutes).toBe(2); // latest landing that still catches the on-time group (life 3, 1 min to buy)
    expect(aim.maxWaitMin).toBe(15);
    expect(aim.typicalWaitMin).toBe(7); // waits 4 (6-2) and 10 (12-2): median of 20x4, 20x10 -> 7
  });

  it('never waits longer than chosen: a 5-min wait cannot catch a restock 12 min late from +1', () => {
    const { rows, restocks } = spread();
    const aim = bestLandingAim(rows, 'empty-conditional', restocks, 0, 5)!;
    expect(aim.chance).toBeCloseTo(2 / 3); // the 0 and 6 groups: land +1..+2 waits 4–5 for the 6-late group
    expect(aim.maxWaitMin).toBe(5);
    expect(aim.minutes).toBeGreaterThanOrEqual(-4);
  });

  it('landingAims gives one aim per wait choice, keyed "0".."20"', () => {
    const { rows, restocks } = spread();
    const aims = landingAims(rows, 'empty-conditional', restocks)!;
    expect(Object.keys(aims)).toEqual(WAIT_CHOICES.map(String));
    expect(aims['0']).toEqual(bestLandingAim(rows, 'empty-conditional', restocks));
    expect(aims['20']!.chance).toBeGreaterThanOrEqual(aims['5']!.chance);
    const few = shelf([1, 2]);
    expect(landingAims(few.rows, 'empty-conditional', few.restocks)).toBeNull();
  });

  it('landingWindow accepts a landing before the restock (down to -20) and leaves the go-window from there', () => {
    expect(landingWindow({ aim: { minutes: -7, chance: 0.6, cases: 30, maxWaitMin: 15, typicalWaitMin: 8 } })).toEqual({ afterMin: -7, aimMin: -7, byMin: 4 });
    expect(landingWindow({ aim: { minutes: -40, chance: 0.6, cases: 30 } }).aimMin).toBe(-20);
  });
});
