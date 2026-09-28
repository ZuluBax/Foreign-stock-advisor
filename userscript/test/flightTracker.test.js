// Flight tracker: city learning, tying a flight to its country/method, the landing-vs-restock check,
// the trip log's flight lookups, and the trip report queue. Synthetic data only.
import { describe, it, expect, vi } from 'vitest';
import { learnCities, resolveFlight, flightCheck, HOME } from '../src/services/flightTracker.js';
import { createTripLog } from '../src/services/tripLog.js';
import { createTripReporter, buildTripReport } from '../src/services/tripReporter.js';

const MIN = 60_000;
const T0 = Date.UTC(2026, 8, 25, 15, 0);

function memStorage() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? structuredClone(m.get(k)) : d), set: (k, v) => m.set(k, structuredClone(v)), del: (k) => m.delete(k) };
}

describe('learnCities', () => {
  it('maps each Travel Agency city to its destination id, and reports no change when nothing is new', () => {
    const learned = learnCities({}, [{ countryName: 'Japan', city: 'Tokyo' }, { countryName: 'Switzerland', city: 'Zurich' }]);
    expect(learned).toEqual({ tokyo: 'jap', zurich: 'swi' });
    expect(learnCities(learned, [{ countryName: 'Japan', city: 'Tokyo' }])).toBeNull();
    expect(learnCities({}, [{ countryName: 'Atlantis', city: 'Nowhere' }])).toBeNull(); // not a Torn destination
  });
});

describe('resolveFlight', () => {
  const cities = { tokyo: 'jap' };

  it('knows a flight home, and a flight to a learned city', () => {
    expect(resolveFlight({ flight: { from: 'Tokyo', to: 'Torn', remainingMs: 60 * MIN }, cities, now: T0 }).countryId).toBe(HOME);
    expect(resolveFlight({ flight: { from: 'Torn', to: 'Tokyo', remainingMs: 60 * MIN }, cities, now: T0 }).countryId).toBe('jap');
    expect(resolveFlight({ flight: { from: 'Torn', to: 'Beijing', remainingMs: 60 * MIN }, cities, now: T0 }).countryId).toBeNull();
  });

  it('takes method and departure from a matching Travel Agency pick made just before leaving', () => {
    // Airstrip 149 min; 100 min left now -> left 49 min ago. Picked 50 min ago.
    const lastPick = { countryId: 'jap', method: 'airstrip', minutes: 149, at: T0 - 50 * MIN };
    expect(resolveFlight({ flight: { from: 'Torn', to: 'Tokyo', remainingMs: 100 * MIN }, cities, lastPick, now: T0 }))
      .toEqual({ countryId: 'jap', method: 'airstrip', departedAt: T0 - 49 * MIN });
  });

  it('ignores a pick for another country, or one from long before the flight', () => {
    const flight = { from: 'Torn', to: 'Tokyo', remainingMs: 100 * MIN };
    expect(resolveFlight({ flight, cities, lastPick: { countryId: 'mex', method: 'airstrip', minutes: 17, at: T0 - 50 * MIN }, now: T0 }).method).toBeNull();
    expect(resolveFlight({ flight, cities, lastPick: { countryId: 'jap', method: 'airstrip', minutes: 149, at: T0 - 5 * 60 * MIN }, now: T0 }).departedAt).toBeNull();
  });
});

describe('flightCheck', () => {
  const prediction = { optimal: T0 + 60 * MIN };
  const cycle = { medianMinutes: 138 };

  it('is on time when landing 1–4 min after the restock (the owner\'s window)', () => {
    expect(flightCheck({ arrivalAt: T0 + 63 * MIN, prediction, cycle, qty: 0 })).toMatchObject({ kind: 'onTime', offsetMin: 3, restocksAhead: 0 });
  });

  it('is early before the restock, late after the window', () => {
    expect(flightCheck({ arrivalAt: T0 + 52 * MIN, prediction, cycle, qty: 0 })).toMatchObject({ kind: 'early', offsetMin: -8 });
    expect(flightCheck({ arrivalAt: T0 + 60.5 * MIN, prediction, cycle, qty: 0 })).toMatchObject({ kind: 'early' });
    expect(flightCheck({ arrivalAt: T0 + 77 * MIN, prediction, cycle, qty: 0 })).toMatchObject({ kind: 'late', offsetMin: 17 });
  });

  it('compares a long flight with the later restock it can actually reach', () => {
    // Today's afternoon trip: next restock 16:00, one typical gap later 18:18; landing 18:21.
    const r = flightCheck({ arrivalAt: T0 + (60 + 138 + 3) * MIN, prediction, cycle, qty: 0 });
    expect(r).toMatchObject({ kind: 'onTime', restocksAhead: 1, restockAt: T0 + 198 * MIN });
  });

  it('says in stock when it is, and "none" without a guess', () => {
    expect(flightCheck({ arrivalAt: T0, prediction, cycle, qty: 50 })).toEqual({ kind: 'inStock', qty: 50 });
    expect(flightCheck({ arrivalAt: T0, prediction: null, cycle, qty: 0 })).toEqual({ kind: 'none' });
  });
});

describe('trip log flight lookups', () => {
  it('knows the current flight until it lands (+10 min), and which flight a landing belongs to', () => {
    const clock = { t: T0 };
    const log = createTripLog(memStorage(), () => clock.t);
    log.recordFlight({ from: 'Torn', to: 'Tokyo', remainingMs: 100 * MIN, countryId: 'jap', method: 'airstrip', departedAt: T0 - 49 * MIN });
    expect(log.currentFlight()).toMatchObject({ to: 'Tokyo', arrivalAt: T0 + 100 * MIN, method: 'airstrip' });
    clock.t = T0 + 105 * MIN;
    expect(log.currentFlight()).not.toBeNull(); // landed 5 min ago
    expect(log.flightInto('jap')).toMatchObject({ arrivalAt: T0 + 100 * MIN });
    expect(log.flightInto('mex')).toBeNull();
    log.recordLanding({ countryName: 'Japan', capacity: 29, items: [{ id: 206, qty: 0, price: 1 }] });
    expect(log.currentFlight()).toBeNull(); // the landing closes it
    expect(log.abroadIn()).toBe('jap');
    clock.t = T0 + 105 * MIN + 7 * 60 * MIN;
    expect(log.abroadIn()).toBeNull(); // a trip home that was never logged doesn't leave you "abroad" forever
  });

  it('fills in facts learned later about the same flight, without duplicating it', () => {
    const log = createTripLog(memStorage(), () => T0);
    log.recordFlight({ from: 'Torn', to: 'Tokyo', remainingMs: 100 * MIN });
    expect(log.recordFlight({ from: 'Torn', to: 'Tokyo', remainingMs: 100 * MIN - 20_000, countryId: 'jap' })).toBe(true);
    expect(log.recordFlight({ from: 'Torn', to: 'Tokyo', remainingMs: 100 * MIN, countryId: 'mex' })).toBe(false); // never overwrites
    expect(log.entries()).toHaveLength(1);
    expect(log.entries()[0].countryId).toBe('jap');
  });
});

describe('trip reporter', () => {
  const shop = { countryName: 'Japan', items: [{ id: 206, name: 'Xanax', qty: 1659, price: 724000 }] };
  const flight = { method: 'airstrip', departedAt: T0 - 149 * MIN, arrivalAt: T0 };
  const setup = ({ shareTrips, token = 'tok', reportTrip = vi.fn(async () => ({ ok: true })) } = {}) => {
    const prefs = { load: () => ({ shareTrips }), getToken: () => token };
    const storage = memStorage();
    return { reportTrip, storage, reporter: createTripReporter({ api: { reportTrip }, prefs, storage, now: () => T0 }) };
  };

  it('builds the report the server expects', () => {
    expect(buildTripReport({ countryId: 'jap', shop, flight, seenAt: T0 + MIN })).toEqual({
      country: 'jap', method: 'airstrip', departedAt: T0 - 149 * MIN, arrivalAt: T0, seenAt: T0 + MIN, items: [[206, 1659, 724000]],
    });
    expect(buildTripReport({ countryId: 'jap', shop, flight: null, seenAt: T0 })).toMatchObject({ method: null, arrivalAt: null });
  });

  it('sends when sharing is on (the default)', async () => {
    const { reporter, reportTrip } = setup({});
    await reporter.send(buildTripReport({ countryId: 'jap', shop, flight, seenAt: T0 }));
    expect(reportTrip).toHaveBeenCalledTimes(1);
    expect(reporter.pendingCount()).toBe(0);
  });

  it('sends nothing when the player turned sharing off', async () => {
    const { reporter, reportTrip } = setup({ shareTrips: false });
    await reporter.send(buildTripReport({ countryId: 'jap', shop, flight, seenAt: T0 }));
    expect(reportTrip).not.toHaveBeenCalled();
    expect(reporter.pendingCount()).toBe(0);
  });

  it('keeps a report through a network failure or while signed out, and drops one the server refuses', async () => {
    const down = Object.assign(new Error('timeout'), { status: 0 });
    const { reporter, reportTrip } = setup({ reportTrip: vi.fn(async () => { throw down; }) });
    await reporter.send(buildTripReport({ countryId: 'jap', shop, flight, seenAt: T0 }));
    expect(reportTrip).toHaveBeenCalledTimes(1);
    expect(reporter.pendingCount()).toBe(1);

    const refused = Object.assign(new Error('bad'), { status: 400 });
    const s2 = setup({ reportTrip: vi.fn(async () => { throw refused; }) });
    await s2.reporter.send(buildTripReport({ countryId: 'jap', shop, flight, seenAt: T0 }));
    expect(s2.reporter.pendingCount()).toBe(0);

    const s3 = setup({ token: null });
    await s3.reporter.send(buildTripReport({ countryId: 'jap', shop, flight, seenAt: T0 }));
    expect(s3.reportTrip).not.toHaveBeenCalled();
    expect(s3.reporter.pendingCount()).toBe(1); // sent after the player signs in
  });
});
