import { describe, it, expect, vi } from 'vitest';
import { createAlerter } from '../src/services/alerts.js';
import { createPrefsStore } from '../src/storage/prefs.js';
import { flightMinutesFor, getDestination } from '../src/config/destinations.js';

const MIN = 60_000;

function memStorage() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? structuredClone(m.get(k)) : d), set: (k, v) => m.set(k, structuredClone(v)), del: (k) => m.delete(k) };
}

/** A fake world: Japan Xanax qty and prediction can be changed between checks. */
function world() {
  let qty = 0;
  let prediction = null;
  let updatedAt = 1;
  let blip = false;
  return {
    setQty: (q, isBlip = false) => { qty = q; blip = isBlip; updatedAt++; },
    setPrediction: (p) => { prediction = p; },
    stock: {
      country: vi.fn(async (id) => (id === 'jap' ? { id, updatedAt, items: [{ id: 206, name: 'Xanax', qty, price: 830000, ...(blip ? { blip: true } : {}) }] } : null)),
      item: vi.fn(async () => ({ prediction })),
    },
  };
}

function setup({ t = 1_000 * MIN, sharedStorage = memStorage(), tabId = 'tab1', w = world() } = {}) {
  const prefs = createPrefsStore(sharedStorage);
  prefs.update({ watches: [{ country: 'jap', itemId: 206, name: 'Xanax' }], travelMethod: 'standard' });
  const clock = { t };
  const notify = vi.fn();
  const alerter = createAlerter({ stock: w.stock, prefs, storage: sharedStorage, notify, flightMinutesFor, getDestination, now: () => clock.t, tabId });
  return { alerter, notify, clock, w, sharedStorage };
}

describe('alerts', () => {
  it('sends one "restocked" alert when a watched empty shelf restocks', async () => {
    const { alerter, notify, clock, w } = setup();
    await alerter.check(); // first sighting: empty, no alert
    w.setQty(250);
    clock.t += MIN;
    await alerter.check();
    clock.t += MIN;
    await alerter.check(); // still stocked: no repeat
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toBe('🟢 Xanax restocked — Japan');
    expect(notify.mock.calls[0][1]).toContain('250 in stock at $830,000');
  });

  it('does not call a blip (a few units flagged by the server) a restock', async () => {
    const { alerter, notify, clock, w } = setup();
    await alerter.check();
    w.setQty(1, true);
    clock.t += MIN;
    await alerter.check();
    w.setQty(0);
    clock.t += MIN;
    await alerter.check();
    expect(notify).not.toHaveBeenCalled();
    w.setQty(2500); // the real restock still alerts
    clock.t += MIN;
    await alerter.check();
    expect(notify.mock.calls.map((c) => c[0])).toEqual(['🟢 Xanax restocked — Japan']);
  });

  it('does not alert on the first sighting of an already-stocked shelf', async () => {
    const w = world();
    w.setQty(10);
    const { alerter, notify } = setup({ w });
    await alerter.check();
    expect(notify).not.toHaveBeenCalled();
  });

  it('sends "time to leave" once when the flight window opens (Premium prediction)', async () => {
    const w = world();
    const t0 = 1_000 * MIN;
    // Japan standard flight = 213 min. Restock predicted at t0 + 218 min -> window t0 + 6..9 min (land
    // 1–4 min after it); the alert goes at +8 (land 3 min after), the backtested best.
    w.setPrediction({ model: 'empty-conditional', asOf: t0, optimal: t0 + 218 * MIN, earliest: t0 + 215 * MIN, latest: t0 + 221 * MIN, sampleSize: 20 });
    const { alerter, notify, clock } = setup({ t: t0, w });
    await alerter.check();
    clock.t = t0 + 7 * MIN;
    await alerter.check();
    expect(notify).not.toHaveBeenCalled();
    clock.t = t0 + 8 * MIN;
    await alerter.check();
    clock.t = t0 + 9 * MIN;
    await alerter.check();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toBe('🚨 Time to leave for Japan — Xanax');
    expect(notify.mock.calls[0][1]).toContain('just after the predicted restock');
  });

  it('re-checks the prediction every 5 min close to leave time, and still alerts only once', async () => {
    const w = world();
    const t0 = 1_000 * MIN;
    // Leave time t0 + 18 min (restock t0 + 228, +3, flight 213): inside the last 20 min from the start.
    let optimal = t0 + 228 * MIN;
    w.stock.item.mockImplementation(async () => ({ prediction: { model: 'm', asOf: t0, optimal, earliest: optimal - 5 * MIN, latest: optimal + 5 * MIN, sampleSize: 20 } }));
    const { alerter, notify, clock } = setup({ t: t0, w });
    for (let i = 0; i <= 6; i++) {
      clock.t = t0 + i * MIN;
      await alerter.check();
    }
    expect(w.stock.item).toHaveBeenCalledTimes(2); // t0 and once 5 min have passed (not every minute)
    optimal -= 2 * MIN; // the server's answer moves: leave at t0 + 16 now
    for (let i = 6; i <= 20; i++) {
      clock.t = t0 + i * MIN;
      await alerter.check();
    }
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('re-asks for the prediction at most every 30 minutes (keeps server reads low)', async () => {
    const { alerter, clock, w } = setup();
    for (let i = 0; i < 20; i++) {
      await alerter.check();
      clock.t += MIN;
    }
    expect(w.stock.item).toHaveBeenCalledTimes(1);
    expect(w.stock.item).toHaveBeenCalledWith('jap', 206, { lite: true });
  });

  it('Free users (no prediction) still get restock alerts, never "time to leave"', async () => {
    const { alerter, notify, clock, w } = setup();
    await alerter.check();
    w.setQty(5);
    clock.t += MIN;
    await alerter.check();
    expect(notify.mock.calls.map((c) => c[0])).toEqual(['🟢 Xanax restocked — Japan']);
  });

  it('with two Torn tabs open, only one alert is sent', async () => {
    const shared = memStorage();
    const w = world();
    const a = setup({ sharedStorage: shared, tabId: 'A', w });
    const b = setup({ sharedStorage: shared, tabId: 'B', w });
    b.clock.t = a.clock.t;
    await a.alerter.check();
    w.setQty(100);
    a.clock.t += MIN;
    b.clock.t = a.clock.t + 1000;
    await a.alerter.check();
    await b.alerter.check(); // B finds A's fresh lock and skips this cycle
    expect(a.notify.mock.calls.length + b.notify.mock.calls.length).toBe(1);
  });

  it('does nothing (no requests) with an empty watch list', async () => {
    const { alerter, w, sharedStorage } = setup();
    createPrefsStore(sharedStorage).update({ watches: [] });
    await alerter.check();
    expect(w.stock.country).not.toHaveBeenCalled();
  });
});

describe('alerts on long flights', () => {
  it('when the predicted restock is out of reach, alerts for a later one using the usual restock gap', async () => {
    const t0 = 1_000 * MIN;
    // Japan standard flight 213 min, but the restock is predicted in only 100 min: can't make it.
    // Restocks here come every ~118 min, so the one after is ~218 min out: leave at +8 to land 3 min after.
    const prediction = { model: 'empty-conditional', asOf: t0, optimal: t0 + 100 * MIN, earliest: t0 + 95 * MIN, latest: t0 + 105 * MIN, sampleSize: 20 };
    const w = {
      stock: {
        country: vi.fn(async (id) => (id === 'jap' ? { id, updatedAt: 1, items: [{ id: 206, name: 'Xanax', qty: 0, price: 830000 }] } : null)),
        item: vi.fn(async () => ({ prediction, stats: { cycle: { medianMinutes: 118, spreadMinutes: 5 } } })),
      },
    };
    const { alerter, notify, clock } = setup({ t: t0, w });
    await alerter.check();
    clock.t = t0 + 2 * MIN;
    await alerter.check();
    expect(notify).not.toHaveBeenCalled(); // the old rule said go here: we'd land 16 min early
    clock.t = t0 + 8 * MIN;
    await alerter.check();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toBe('🚨 Time to leave for Japan — Xanax');
    expect(notify.mock.calls[0][1]).toContain('just after a later restock');
    expect(notify.mock.calls[0][1]).toContain('less certain');
  });
});
