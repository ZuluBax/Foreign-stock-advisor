import { describe, it, expect } from 'vitest';
import { profitEach, profitPerTrip, parseCapacity, cashToTake } from '../src/util/profit.js';

describe('selling fees', () => {
  it('takes 5% (normal) or 10% (anonymous) off the sale price — never both', async () => {
    const { profitAfterFee, SALE_FEE, ANON_SALE_FEE } = await import('../src/util/profit.js');
    // Sell at $100 after buying at $60: keep $95 -> +$35, or $90 anonymously -> +$30.
    expect(profitAfterFee(100, 60, SALE_FEE)).toBe(35);
    expect(profitAfterFee(100, 60, ANON_SALE_FEE)).toBe(30);
    expect(profitAfterFee(37126, 31580, SALE_FEE)).toBe(3690); // 35,269.7 - 31,580, rounded
    expect(profitAfterFee(null, 60, SALE_FEE)).toBeNull();
  });
});

describe('profit', () => {
  it('is market value minus the price abroad; null without a market value', () => {
    expect(profitEach(840000, 710000)).toBe(130000);
    expect(profitEach(500, 900)).toBe(-400);
    expect(profitEach(null, 900)).toBeNull();
    expect(profitEach(0, 900)).toBeNull();
  });

  it('per trip: limited by what is on the shelf, full load when planning for a restock', () => {
    expect(profitPerTrip({ each: 100, capacity: 29, qty: 500 })).toEqual({ units: 29, total: 2900 });
    expect(profitPerTrip({ each: 100, capacity: 29, qty: 10 })).toEqual({ units: 10, total: 1000 });
    expect(profitPerTrip({ each: 100, capacity: 29, qty: 0 })).toEqual({ units: 29, total: 2900 });
    expect(profitPerTrip({ each: 100, capacity: null, qty: 5 })).toBeNull();
    expect(profitPerTrip({ each: null, capacity: 29, qty: 5 })).toBeNull();
  });

  it('accepts only sensible carry numbers', () => {
    expect(parseCapacity('29')).toBe(29);
    expect(parseCapacity(' 5 ')).toBe(5);
    for (const bad of ['', '0', '-3', '2.5', 'abc', '9999']) expect(parseCapacity(bad)).toBeNull();
  });
});

describe('cash to take', () => {
  it('prices a full load at the given (top-of-range) price, rounded up to the next $10,000', () => {
    // Sold-out shelf: flying for the restock, so plan a full load. 29 x $833,000 = $24,157,000.
    expect(cashToTake({ capacity: 29, qty: 0, price: 833000 })).toEqual({ units: 29, price: 833000, total: 24160000 });
  });

  it('only counts what is on the shelf when there is less than you can carry', () => {
    expect(cashToTake({ capacity: 29, qty: 5, price: 1000 })).toEqual({ units: 5, price: 1000, total: 10000 });
  });

  it('never rounds down, and needs a carry limit and a price', () => {
    expect(cashToTake({ capacity: 1, qty: 0, price: 10001 }).total).toBe(20000);
    expect(cashToTake({ capacity: null, qty: 0, price: 1000 })).toBeNull();
    expect(cashToTake({ capacity: 29, qty: 0, price: null })).toBeNull();
    expect(cashToTake({ capacity: 29, qty: 0, price: 0 })).toBeNull();
  });
});
