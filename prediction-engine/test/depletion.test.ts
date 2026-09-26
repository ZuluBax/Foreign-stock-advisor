import { describe, expect, it } from 'vitest';
import { chanceStillStocked, inStockShare, shelfLives } from '../src/index.ts';

const MIN = 60_000;
// Restocks every 120 min; each sells out `life` min after restocking, so the next one's wait is 120 − life.
function history(lives: number[]) {
  return [{ at: 0, emptyMs: 100 * MIN }, ...lives.map((life, i) => ({ at: (i + 1) * 120 * MIN, emptyMs: (120 - life) * MIN }))];
}

describe('shelfLives', () => {
  it('reads how long stock lasted after each restock from the restock history', () => {
    expect(shelfLives(history([10, 20, 5]))).toEqual([10, 20, 5]);
  });

  it('adds the newest restock once it has sold out (the shelf is empty now)', () => {
    const r = history([10, 20]); // last restock at 240 min
    expect(shelfLives(r, 240 * MIN + 1.5 * MIN)).toEqual([10, 20, 1.5]);
    expect(shelfLives(r, null)).toEqual([10, 20]);
  });

  it('ignores a false 0 in the feed instead of reading it as a sell-out', () => {
    // Waits ~110 min, then one "restock" after a 1-minute gap: a false 0, not a real restock.
    const r = [0, 1, 2, 3, 4, 5].map((k) => ({ at: k * 120 * MIN, emptyMs: 110 * MIN }));
    r.splice(3, 0, { at: 2 * 120 * MIN + 5 * MIN, emptyMs: 1 * MIN });
    expect(shelfLives(r)).toEqual([10, 10, 10, 10, 10]);
  });
});

describe('chanceStillStocked', () => {
  it('needs 5 recent lives before saying anything', () => {
    expect(chanceStillStocked([10, 10, 10, 10], 1)).toBeNull();
  });

  it('counts the newest lives most: Tourism Day, Japan Xanax went from ~15 min to ~1.5 min', () => {
    const lives = [9.9, 12.6, 14.6, 17.4, 23.9, 18.6, 14.7, 4.8, 6.3, 1.5];
    const c = chanceStillStocked(lives, 3)!;
    // An even count would say 90%; the newest (1.5 min) weighs the most.
    expect(c.chance).toBeLessThan(0.8);
    expect(c.chance).toBeGreaterThan(0.5);
    expect(chanceStillStocked(lives, 1)!.chance).toBe(1);
  });

  it('given it is still in stock now, only lives that got this far count', () => {
    const lives = [2, 2, 30, 40, 50, 60, 70];
    // 20 min after the restock and still stocked: only the 5 long lives apply; landing at 45 min: 3 of 5 (weighted).
    const c = chanceStillStocked(lives, 45, 20)!;
    expect(c.samples).toBe(5);
    expect(c.chance).toBeGreaterThan(0.5);
    expect(chanceStillStocked([2, 2, 2, 2, 2, 2], 45, 20)).toBeNull();
  });
});

describe('inStockShare', () => {
  it('is the time with stock over the whole restock cycle', () => {
    // 6 cycles of 120 min, stock lasting 12 min each: in stock 10% of the time.
    const r = [0, 1, 2, 3, 4, 5, 6].map((k) => ({ at: k * 120 * MIN, emptyMs: 108 * MIN }));
    expect(inStockShare(r)).toEqual({ share: 0.1, cycles: 6 });
  });

  it('says nothing with fewer than 5 full cycles', () => {
    expect(inStockShare(history([10, 20, 5]))).toBeNull();
  });
});
