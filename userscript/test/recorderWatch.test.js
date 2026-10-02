import { describe, it, expect, vi } from 'vitest';
import { createRecorderWatch, recorderLateMinutes } from '../src/services/recorderWatch.js';

const MIN = 60_000;
const T0 = 1_000 * MIN;

function memStorage() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? structuredClone(m.get(k)) : d), set: (k, v) => m.set(k, structuredClone(v)) };
}

function setup({ isAdmin = true, storage = memStorage(), tabId = 'a' } = {}) {
  const clock = { t: T0 };
  let last = T0;
  const stock = { recorderLastRunAt: vi.fn(async () => last) };
  const notify = vi.fn();
  const watch = createRecorderWatch({ stock, prefs: { getUser: () => ({ tornUserId: 1, isAdmin }) }, storage, notify, now: () => clock.t, tabId });
  return { watch, notify, clock, stock, setLast: (v) => { last = v; }, storage };
}

describe('recorderLateMinutes', () => {
  it('is null up to 5 minutes, then the minutes late; null when unknown', () => {
    expect(recorderLateMinutes(T0, T0 + 5 * MIN)).toBeNull();
    expect(recorderLateMinutes(T0, T0 + 6 * MIN)).toBe(6);
    expect(recorderLateMinutes(null, T0)).toBeNull();
  });
});

describe('recorder watch (admins)', () => {
  it('warns once when the recorder stops, and once when it is back (the 2026-09-24 outage)', async () => {
    const { watch, notify, clock, setLast } = setup();
    for (let m = 1; m <= 20; m++) { // recorder frozen at T0 for 20 min
      clock.t = T0 + m * MIN;
      await watch.check();
    }
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toBe('⚠️ Stock recorder stopped');
    expect(notify.mock.calls[0][1]).toContain('Last recorded 6 min ago');
    setLast(T0 + 20 * MIN); // it saves again
    clock.t = T0 + 21 * MIN;
    await watch.check();
    await watch.check();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[1]).toEqual(['✅ Stock recorder running again', 'Gap: about 20 min of stock history missing.']);
  });

  it('says "wait" rather than "redeploy" when YATA is failing (the 2026-10-02 12:52 gap: cron ran every minute)', async () => {
    const { watch, notify, clock, stock } = setup();
    stock.recorderFeedFailingSince = vi.fn(async () => T0 + MIN);
    clock.t = T0 + 10 * MIN;
    await watch.check();
    expect(notify).toHaveBeenCalledTimes(1);
    const [title, text] = notify.mock.calls[0];
    expect(title).toBe('⚠️ YATA feed not answering');
    expect(text).toMatch(/^No new stock for 10 min: YATA has been failing since \d\d:\d\d TCT\. Nothing to do, it usually comes back by itself\. Still down after an hour\?/);
  });

  it('does nothing for players who are not admins (no requests either)', async () => {
    const { watch, notify, clock, stock } = setup({ isAdmin: false });
    clock.t = T0 + 30 * MIN;
    await watch.check();
    expect(stock.recorderLastRunAt).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('with two Torn tabs open, only one checks each minute and only one warning is sent', async () => {
    const shared = memStorage();
    const a = setup({ storage: shared, tabId: 'a' });
    const b = setup({ storage: shared, tabId: 'b' });
    a.clock.t = b.clock.t = T0 + 10 * MIN;
    await a.watch.check();
    await b.watch.check();
    expect(b.stock.recorderLastRunAt).not.toHaveBeenCalled();
    a.clock.t = b.clock.t = T0 + 11 * MIN + 1;
    await b.watch.check(); // lock is free again, but the outage was already reported
    expect(a.notify.mock.calls.length + b.notify.mock.calls.length).toBe(1);
  });

  it('stays quiet when our server cannot be reached', async () => {
    const { watch, notify, clock, stock } = setup();
    stock.recorderLastRunAt.mockRejectedValue(new Error('offline'));
    clock.t = T0 + 30 * MIN;
    await watch.check();
    expect(notify).not.toHaveBeenCalled();
  });
});
