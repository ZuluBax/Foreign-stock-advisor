import { describe, expect, it } from 'vitest';
import { bestTrips, MAX_WAIT_MIN } from '../src/util/bestTrips.js';

const NOW = Date.UTC(2026, 8, 24, 12, 0);
const MIN = 60_000;
const flights = { mex: 26, can: 41, jap: 225 };
const flightMinutesFor = (id) => {
  if (!(id in flights)) throw new Error('unknown');
  return flights[id];
};
const item = (id, name, qty, price, marketPrice) => ({ id, name, qty, price, marketPrice });
const run = (countries, extra = {}) => bestTrips({ countries, method: 'standard', now: NOW, flightMinutesFor, ...extra });

describe('bestTrips', () => {
  it('ranks by profit per hour of flying there and back, not by profit per item', () => {
    const rows = run([
      { id: 'mex', items: [item(1, 'Cheap', 500, 100, 600)] }, // +500 each, 52 min round trip
      { id: 'jap', items: [item(2, 'Pricey', 500, 1000, 3000)] }, // +2000 each, 450 min round trip
    ], { capacity: 10 });
    expect(rows.map((r) => r.name)).toEqual(['Cheap', 'Pricey']);
    expect(rows[0]).toMatchObject({ each: 500, units: 10, trip: 5000, perHour: Math.round(5000 / (52 / 60)), perHourIsPerItem: false });
  });

  it('can only buy what is on the shelf, and flags stock below the carry limit', () => {
    const [r] = run([{ id: 'mex', items: [item(1, 'Few', 4, 100, 600)] }], { capacity: 10 });
    expect(r).toMatchObject({ units: 4, trip: 2000, lowStock: true });
  });

  it('without a carry limit, ranks by profit per item per hour', () => {
    const [r] = run([{ id: 'mex', items: [item(1, 'A', 50, 100, 600)] }]);
    expect(r).toMatchObject({ units: null, trip: null, perHourIsPerItem: true, perHour: Math.round(500 / (52 / 60)) });
  });

  it('skips losses, items with no market value, stale countries and unknown countries', () => {
    const rows = run([
      { id: 'mex', items: [item(1, 'Loss', 10, 700, 600), item(2, 'NoValue', 10, 100, null)] },
      { id: 'can', stale: true, items: [item(3, 'Old', 10, 100, 900)] },
      { id: 'zzz', items: [item(4, 'Nowhere', 10, 100, 900)] },
    ]);
    expect(rows).toEqual([]);
  });

  it('free players never see sold-out items (no prediction to go on)', () => {
    expect(run([{ id: 'mex', items: [item(1, 'Gone', 0, 100, 600)] }])).toEqual([]);
  });

  it('Premium: adds a sold-out item when we would land inside its likely restock window', () => {
    const arrive = NOW + 26 * MIN;
    const predictions = new Map([
      ['mex:1', { prediction: { earliest: arrive - 5 * MIN, optimal: arrive + 4 * MIN, latest: arrive + 15 * MIN }, confidence: 'MEDIUM' }],
    ]);
    const [r] = run([{ id: 'mex', items: [item(1, 'Soon', 0, 100, 600)] }], { predictions, capacity: 10 });
    expect(r).toMatchObject({ kind: 'restock', waitMin: 4, units: 10, trip: 5000, restockAt: arrive + 4 * MIN, confidence: 'MEDIUM' });
    // The wait abroad counts as time spent.
    expect(r.perHour).toBe(Math.round(5000 / ((52 + 4) / 60)));
  });

  it('Premium: leaves out restocks we would miss, ones too far away, and LOW-confidence guesses', () => {
    const arrive = NOW + 26 * MIN;
    const at = (offsetMin, confidence = 'HIGH') => ({
      prediction: { earliest: arrive + (offsetMin - 10) * MIN, optimal: arrive + offsetMin * MIN, latest: arrive + (offsetMin + 10) * MIN },
      confidence,
    });
    const predictions = new Map([
      ['mex:1', at(-30)], // window closes before we land
      ['mex:2', at(MAX_WAIT_MIN + 5)], // we'd wait too long: leave later instead
      ['mex:3', at(2, 'LOW')],
    ]);
    const rows = run([{ id: 'mex', items: [item(1, 'Missed', 0, 1, 900), item(2, 'Later', 0, 1, 900), item(3, 'Shaky', 0, 1, 900)] }], { predictions });
    expect(rows).toEqual([]);
  });

  it('returns at most the top 5', () => {
    const items = Array.from({ length: 9 }, (_, i) => item(i + 1, `I${i}`, 100, 100, 200 + i * 100));
    const rows = run([{ id: 'mex', items }]);
    expect(rows).toHaveLength(5);
    expect(rows[0].name).toBe('I8');
  });
});

describe('bestTrips with a selling fee', () => {
  it('ranks by what you keep after the fee, and drops items the fee turns into a loss', () => {
    const countries = [{ id: 'mex', items: [item(1, 'Thin', 50, 950, 1000), item(2, 'Fat', 50, 100, 600)] }];
    // No fee: Thin +50, Fat +500. With 10%: Thin 900-950 = loss (dropped), Fat 540-100 = +440.
    expect(run(countries).map((r) => r.name)).toEqual(['Fat', 'Thin']);
    const withFee = run(countries, { fee: 0.1, capacity: 10 });
    expect(withFee.map((r) => r.name)).toEqual(['Fat']);
    expect(withFee[0]).toMatchObject({ each: 440, trip: 4400 });
  });
});
