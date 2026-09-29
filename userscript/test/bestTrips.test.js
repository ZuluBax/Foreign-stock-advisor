import { describe, expect, it } from 'vitest';
import { bestTrips } from '../src/util/bestTrips.js';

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

  it('Premium: adds a sold-out item when leaving now lands 1–4 min after its predicted restock', () => {
    const arrive = NOW + 26 * MIN;
    const predictions = new Map([
      ['mex:1', { prediction: { earliest: arrive - 15 * MIN, optimal: arrive - 2 * MIN, latest: arrive + 5 * MIN }, confidence: 'MEDIUM' }],
    ]);
    const [r] = run([{ id: 'mex', items: [item(1, 'Soon', 0, 100, 600)] }], { predictions, capacity: 10 });
    expect(r).toMatchObject({ kind: 'restock', units: 10, trip: 5000, restockAt: arrive - 2 * MIN, confidence: 'MEDIUM' });
    expect(r.perHour).toBe(Math.round(5000 / (52 / 60)));
  });

  it('Premium: leaves out landing too late, too early, and LOW-confidence guesses', () => {
    const arrive = NOW + 26 * MIN;
    const at = (offsetMin, confidence = 'HIGH') => ({
      prediction: { earliest: arrive + (offsetMin - 10) * MIN, optimal: arrive + offsetMin * MIN, latest: arrive + (offsetMin + 10) * MIN },
      confidence,
    });
    const predictions = new Map([
      ['mex:1', at(-6)], // we'd land 6 min after: past the +5 cap, the stock may be going
      ['mex:2', at(0)], // we'd land right on it: never wait abroad with cash
      ['mex:3', at(-2, 'LOW')],
    ]);
    const rows = run([{ id: 'mex', items: [item(1, 'Missed', 0, 1, 900), item(2, 'Later', 0, 1, 900), item(3, 'Shaky', 0, 1, 900)] }], { predictions });
    expect(rows).toEqual([]);
  });

  it('returns at most the top 10', () => {
    const items = Array.from({ length: 14 }, (_, i) => item(i + 1, `I${i}`, 100, 100, 200 + i * 100));
    const rows = run([{ id: 'mex', items }]);
    expect(rows).toHaveLength(10);
    expect(rows[0].name).toBe('I13');
  });
});

describe('bestTrips: still in stock when you land (leave now)', () => {
  // Lives: minutes stock lasted after each recent restock, oldest first.
  const quick = [2, 1.5, 3, 2, 1.6, 2.2]; // sells out in ~2 min (Japan Xanax on a busy day)
  const slow = [90, 120, 100, 110, 95, 130]; // lasts 1.5–2 h
  const lives = (entries) => new Map(entries);

  it('drops an in-stock item that will likely sell out while you fly; keeps one that lasts', () => {
    const shelfLives = lives([
      ['mex:1', { lives: quick, lastRestockAt: NOW - 1 * MIN }],
      ['mex:2', { lives: slow, lastRestockAt: NOW - 10 * MIN }], // 36 min in by landing: well within
    ]);
    const rows = run([{ id: 'mex', items: [item(1, 'Gone soon', 50, 100, 9000), item(2, 'Lasts', 50, 100, 600)] }], { shelfLives });
    expect(rows.map((r) => r.name)).toEqual(['Lasts']);
    expect(rows[0]).toMatchObject({ stockCheck: 'likely', arriveAt: NOW + 26 * MIN });
    expect(rows[0].landingChance).toBeGreaterThanOrEqual(0.7);
  });

  it('counts how far into the current restock we already are', () => {
    // 80 min in now + 26 min flying = 106 min: under half the recent lives got that far.
    const shelfLives = lives([['mex:2', { lives: slow, lastRestockAt: NOW - 80 * MIN }]]);
    expect(run([{ id: 'mex', items: [item(2, 'Late in life', 50, 100, 600)] }], { shelfLives })).toEqual([]);
  });

  it('a shelf with no sell-out on record is steady; one with too little history is listed last as unknown', () => {
    const shelfLives = lives([['mex:3', { lives: [30, 40], lastRestockAt: NOW - 5 * MIN }]]);
    const rows = run([{ id: 'mex', items: [item(3, 'New shelf', 50, 100, 9000), item(4, 'Never runs out', 50, 100, 600)] }], { shelfLives });
    expect(rows.map((r) => [r.name, r.stockCheck])).toEqual([['Never runs out', 'steady'], ['New shelf', 'unknown']]);
  });

  it('when sell-out data could not be loaded, nothing is dropped but nothing is marked checked', () => {
    const rows = run([{ id: 'mex', items: [item(1, 'A', 50, 100, 600)] }]);
    expect(rows[0]).toMatchObject({ stockCheck: 'unknown', landingChance: null });
  });

  it('Premium: drops a predicted restock that sells out faster than the minutes you land after it', () => {
    const arrive = NOW + 26 * MIN;
    const predictions = new Map([
      ['mex:1', { prediction: { earliest: arrive - 15 * MIN, optimal: arrive - 3 * MIN, latest: arrive + 5 * MIN }, confidence: 'HIGH' }],
      ['mex:2', { prediction: { earliest: arrive - 15 * MIN, optimal: arrive - 3 * MIN, latest: arrive + 5 * MIN }, confidence: 'HIGH' }],
    ]);
    const shelfLives = lives([
      ['mex:1', { lives: quick, lastRestockAt: NOW - 3 * 60 * MIN }],
      ['mex:2', { lives: slow, lastRestockAt: NOW - 3 * 60 * MIN }],
    ]);
    const rows = run([{ id: 'mex', items: [item(1, 'Fast', 0, 100, 900), item(2, 'Slow', 0, 100, 600)] }], { predictions, shelfLives });
    expect(rows.map((r) => [r.name, r.kind, r.stockCheck])).toEqual([['Slow', 'restock', 'likely']]);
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
