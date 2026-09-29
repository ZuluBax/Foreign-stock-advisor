import { describe, it, expect, vi } from 'vitest';
import { createSightingWatcher, createSightingReporter } from '../src/services/sightings.js';

const SEC = 1_000;
const MIN = 60_000;
const T0 = Date.UTC(2026, 8, 29, 10, 56);
const page = (xanax, plushie = 40) => [{ id: 206, qty: xanax }, { id: 197, qty: plushie }];

function memStorage() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? structuredClone(m.get(k)) : d), set: (k, v) => m.set(k, structuredClone(v)) };
}

describe('restock sighting watcher (owner 2026-09-29: learn from players\' shop pages)', () => {
  it('reports 0 -> stock, bracketed by the last read that still showed 0', () => {
    const w = createSightingWatcher();
    expect(w.observe('jap', page(0), T0)).toEqual([]); // first look: nothing to compare
    expect(w.observe('jap', page(0), T0 + 15 * SEC)).toEqual([]); // re-read: still 0
    expect(w.observe('jap', page(1659), T0 + 20 * SEC)).toEqual([{ country: 'jap', itemId: 206, emptyAt: T0 + 15 * SEC, stockedAt: T0 + 20 * SEC, qty: 1659 }]);
    expect(w.observe('jap', page(1500), T0 + 35 * SEC)).toEqual([]); // selling down is not a restock
  });

  it('says nothing when the last 0 is too old to pin the restock, or the shop changed', () => {
    const w = createSightingWatcher();
    w.observe('jap', page(0), T0);
    expect(w.observe('jap', page(900), T0 + 6 * MIN)).toEqual([]); // page not read for 6 min (hidden tab)
    w.observe('jap', page(0), T0 + 7 * MIN);
    expect(w.observe('uni', page(900), T0 + 7 * MIN + 10 * SEC)).toEqual([]); // a different country's shop
  });

  it('sends only with sharing on and signed in', async () => {
    const reportSighting = vi.fn(async () => ({ ok: true }));
    const seen = { country: 'jap', itemId: 206, emptyAt: T0, stockedAt: T0 + 5 * SEC, qty: 10 };
    const on = createSightingReporter({ api: { reportSighting }, prefs: { load: () => ({}), getToken: () => 'tok' }, storage: memStorage(), now: () => T0 + 10 * SEC });
    await on.send(seen);
    expect(reportSighting).toHaveBeenCalledWith(seen);
    const off = createSightingReporter({ api: { reportSighting }, prefs: { load: () => ({ shareTrips: false }), getToken: () => 'tok' }, storage: memStorage(), now: () => T0 });
    await off.send(seen);
    expect(reportSighting).toHaveBeenCalledTimes(1);
    expect(off.pendingCount()).toBe(0);
  });

  it('keeps a sighting to retry when the server is down, and drops one it refuses', async () => {
    const storage = memStorage();
    const down = vi.fn(async () => { throw Object.assign(new Error('down'), { status: 503 }); });
    const r = createSightingReporter({ api: { reportSighting: down }, prefs: { load: () => ({}), getToken: () => 'tok' }, storage, now: () => T0 });
    await r.send({ country: 'jap', itemId: 206, emptyAt: T0 - 10 * SEC, stockedAt: T0, qty: 10 });
    expect(r.pendingCount()).toBe(1);
    const refuses = vi.fn(async () => { throw Object.assign(new Error('bad'), { status: 400 }); });
    const r2 = createSightingReporter({ api: { reportSighting: refuses }, prefs: { load: () => ({}), getToken: () => 'tok' }, storage, now: () => T0 });
    await r2.flush();
    expect(r2.pendingCount()).toBe(0);
  });
});
