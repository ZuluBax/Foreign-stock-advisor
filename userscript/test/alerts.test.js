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

function setup({ t = 1_000 * MIN, sharedStorage = memStorage(), tabId = 'tab1', w = world(), inAir, abroadIn } = {}) {
  const prefs = createPrefsStore(sharedStorage);
  prefs.update({ watches: [{ country: 'jap', itemId: 206, name: 'Xanax' }], travelMethod: 'standard' });
  const clock = { t };
  const notify = vi.fn();
  const alerter = createAlerter({ stock: w.stock, prefs, storage: sharedStorage, notify, flightMinutesFor, getDestination, inAir, abroadIn, now: () => clock.t, tabId });
  return { alerter, notify, clock, w, sharedStorage };
}

describe('alerts', () => {
  it('sends one "restocked" alert when a watched empty shelf restocks', async () => {
    const { alerter, notify, clock, w } = setup({ abroadIn: () => 'jap' });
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

  it('sends no "restocked" alert while flying, and none late after landing (owner, 2026-09-28)', async () => {
    let flying = true;
    const { alerter, notify, clock, w } = setup({ inAir: () => flying, abroadIn: () => 'jap' }) // lands in Japan;
    await alerter.check();
    w.setQty(250);
    clock.t += MIN;
    await alerter.check(); // restocked mid-flight: nothing can be bought, so no alert
    expect(notify).not.toHaveBeenCalled();
    flying = false;
    clock.t += MIN;
    await alerter.check(); // landed: that restock is old news
    expect(notify).not.toHaveBeenCalled();
    w.setQty(0);
    clock.t += 20 * MIN;
    await alerter.check();
    w.setQty(300);
    clock.t += MIN;
    await alerter.check(); // a new restock after landing alerts as normal
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('no "restocked" alert in Torn or in another country: you could not get there in time (owner, 2026-09-29)', async () => {
    for (const where of [null, 'uk']) {
      const { alerter, notify, clock, w } = setup({ abroadIn: () => where });
      await alerter.check();
      w.setQty(250);
      clock.t += MIN;
      await alerter.check();
      expect(notify).not.toHaveBeenCalled();
    }
  });

  it('asks for fresh stock at the start of every check (no cached copy can delay a restock alert)', async () => {
    const { alerter, w } = setup();
    w.stock.refresh = vi.fn(async () => {});
    await alerter.check();
    expect(w.stock.refresh).toHaveBeenCalledTimes(1);
  });

  it('checks every 30 seconds', async () => {
    const { CHECK_EVERY_MS } = await import('../src/services/alerts.js');
    expect(CHECK_EVERY_MS).toBe(30_000);
  });

  it('does not call a blip (a few units flagged by the server) a restock', async () => {
    const { alerter, notify, clock, w } = setup({ abroadIn: () => 'jap' });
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

  describe('instant alert from the shop page the player has open', () => {
    const page = (qty) => [{ id: 206, name: 'Xanax', qty, price: 830000 }, { id: 197, name: 'Ecstasy', qty: 5, price: 30000 }];

    it('alerts the moment a watched item goes 0 -> in stock on the page', async () => {
      const { alerter, notify } = setup();
      alerter.onShopPage('jap', page(0));
      expect(notify).not.toHaveBeenCalled();
      alerter.onShopPage('jap', page(2334));
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify.mock.calls[0][0]).toBe('🟢 Xanax restocked — Japan');
      expect(notify.mock.calls[0][1]).toContain('2,334 in stock at $830,000 (seen on the shop page you have open)');
    });

    it('the feed catching up a minute later (even after a stale 0) does not alert again', async () => {
      const { alerter, notify, clock, w } = setup({ abroadIn: () => 'jap' });
      await alerter.check(); // feed: empty
      alerter.onShopPage('jap', page(2334)); // page: restocked -> alert
      clock.t += 30_000;
      await alerter.check(); // feed still says 0 for a moment
      w.setQty(2000);
      clock.t += 30_000;
      await alerter.check(); // feed finally shows it
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it('ignores unwatched items, other countries, and the first look at the page', async () => {
      const { alerter, notify } = setup();
      alerter.onShopPage('jap', page(50)); // first look: already stocked, not a restock
      alerter.onShopPage('uni', [{ id: 206, name: 'Xanax', qty: 9, price: 1 }]);
      alerter.onShopPage('jap', [{ id: 197, name: 'Ecstasy', qty: 0, price: 1 }]);
      alerter.onShopPage('jap', [{ id: 197, name: 'Ecstasy', qty: 9, price: 1 }]);
      expect(notify).not.toHaveBeenCalled();
    });
  });

  it('does not alert on the first sighting of an already-stocked shelf', async () => {
    const w = world();
    w.setQty(10);
    const { alerter, notify } = setup({ w });
    await alerter.check();
    expect(notify).not.toHaveBeenCalled();
  });

  it('sends "time to leave" once when the flight window opens (from the prediction)', async () => {
    const w = world();
    const t0 = 1_000 * MIN;
    // Japan standard flight = 213 min. Restock predicted at t0 + 218 min -> window t0 + 6..10 min (land
    // 1–5 min after it); no measured aim here, so the alert goes at +10 (the +5 fallback, 2026-09-29).
    w.setPrediction({ model: 'empty-conditional', asOf: t0, optimal: t0 + 218 * MIN, earliest: t0 + 215 * MIN, latest: t0 + 221 * MIN, sampleSize: 20 });
    const { alerter, notify, clock } = setup({ t: t0, w });
    await alerter.check();
    clock.t = t0 + 5 * MIN;
    await alerter.check();
    expect(notify).not.toHaveBeenCalled();
    clock.t = t0 + 9 * MIN;
    await alerter.check();
    expect(notify).not.toHaveBeenCalled();
    clock.t = t0 + 10 * MIN;
    await alerter.check();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toBe('🚨 Time to leave for Japan — Xanax');
    expect(notify.mock.calls[0][1]).toContain('just after the predicted restock');
  });

  it('sends no "time to leave" while flying, and asks the server nothing (owner, 2026-09-29)', async () => {
    const w = world();
    const t0 = 1_000 * MIN;
    w.setPrediction({ model: 'empty-conditional', asOf: t0, optimal: t0 + 218 * MIN, earliest: t0 + 215 * MIN, latest: t0 + 221 * MIN, sampleSize: 20 });
    const { alerter, notify, clock } = setup({ t: t0, w, inAir: () => true });
    await alerter.check();
    clock.t = t0 + 6 * MIN; // the leave moment from the test above
    await alerter.check();
    expect(notify).not.toHaveBeenCalled();
    expect(w.stock.item).not.toHaveBeenCalled();
  });

  it('re-checks the prediction every 5 min close to leave time, and still alerts only once', async () => {
    const w = world();
    const t0 = 1_000 * MIN;
    // Leave time t0 + 18 min (restock t0 + 230, +1, flight 213): inside the last 20 min from the start.
    let optimal = t0 + 230 * MIN;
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

  it('standing in Japan: one "restock soon" alert 10 min before the predicted restock, no "time to leave" (owner, 2026-09-28)', async () => {
    const w = world();
    const t0 = 1_000 * MIN;
    w.setPrediction({ model: 'empty-conditional', asOf: t0, optimal: t0 + 30 * MIN, earliest: t0 + 25 * MIN, latest: t0 + 35 * MIN, sampleSize: 20 });
    const { alerter, notify, clock } = setup({ t: t0, w, abroadIn: () => 'jap' });
    await alerter.check();
    clock.t = t0 + 19 * MIN;
    await alerter.check();
    expect(notify).not.toHaveBeenCalled();
    clock.t = t0 + 20 * MIN;
    await alerter.check();
    clock.t = t0 + 25 * MIN;
    await alerter.check();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toBe('⏰ Xanax restock soon — Japan');
    expect(notify.mock.calls[0][1]).toContain('Predicted in about 10 min');
    expect(notify.mock.calls[0][1]).toContain('Get your cash ready.');
  });

  it('"restock soon" is only for the country you are standing in', async () => {
    const w = world();
    const t0 = 1_000 * MIN;
    w.setPrediction({ model: 'empty-conditional', asOf: t0, optimal: t0 + 10 * MIN, earliest: t0 + 5 * MIN, latest: t0 + 15 * MIN, sampleSize: 20 });
    const { alerter, notify } = setup({ t: t0, w, abroadIn: () => 'uk' });
    await alerter.check();
    expect(notify.mock.calls.map((c) => c[0])).not.toContain('⏰ Xanax restock soon — Japan');
  });

  it('Free users (no prediction) get restock alerts in the country they are in, never "time to leave"', async () => {
    const { alerter, notify, clock, w } = setup({ abroadIn: () => 'jap' });
    await alerter.check();
    w.setQty(5);
    clock.t += MIN;
    await alerter.check();
    expect(notify.mock.calls.map((c) => c[0])).toEqual(['🟢 Xanax restocked — Japan']);
  });

  it('with two Torn tabs open, only one alert is sent', async () => {
    const shared = memStorage();
    const w = world();
    const a = setup({ sharedStorage: shared, tabId: 'A', w, abroadIn: () => 'jap' });
    const b = setup({ sharedStorage: shared, tabId: 'B', w, abroadIn: () => 'jap' });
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
    // Restocks here come every ~118 min, so the one after is ~218 min out: leave at +10 to land 5 min after.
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
    clock.t = t0 + 10 * MIN;
    await alerter.check();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toBe('🚨 Time to leave for Japan — Xanax');
    expect(notify.mock.calls[0][1]).toContain('just after a later restock');
    expect(notify.mock.calls[0][1]).toContain('less certain');
  });
});
