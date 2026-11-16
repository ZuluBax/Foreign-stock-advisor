import { describe, it, expect } from 'vitest';
import { DESTINATIONS, flightMinutesFor, getDestination } from '../src/config/destinations.js';
import { formatTct, formatDuration, formatAge } from '../src/util/time.js';
import { createStockService } from '../src/services/stockService.js';
import { createPrefsStore, DEFAULT_PREFS } from '../src/storage/prefs.js';
import { createApiClient, ApiError } from '../src/services/apiClient.js';

describe('config', () => {
  it('has unique destination ids with positive flight times', () => {
    const ids = DESTINATIONS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of DESTINATIONS) expect(d.flightMinutes).toBeGreaterThan(0);
  });

  it('includes the destinations the spec calls out', () => {
    for (const id of ['jap', 'can', 'uni', 'sou', 'swi']) expect(getDestination(id)).not.toBeNull();
  });

  it('applies travel-method multipliers', () => {
    expect(flightMinutesFor('jap', 'standard')).toBe(213);
    expect(flightMinutesFor('jap', 'airstrip')).toBe(149);
    expect(flightMinutesFor('jap', 'private')).toBe(107);
    expect(flightMinutesFor('jap', 'business')).toBe(64);
  });

  it('matches the Torn wiki table for every flight type (Private was 1 min off with a 0.5 multiplier)', () => {
    expect(['can', 'haw', 'uni', 'chi', 'uae'].map((d) => flightMinutesFor(d, 'private'))).toEqual([19, 63, 75, 114, 128]);
    expect(flightMinutesFor('sou', 'business')).toBe(85);
    expect(flightMinutesFor('mex', 'airstrip')).toBe(17);
  });

  it('rejects unknown destination or method', () => {
    expect(() => flightMinutesFor('atlantis')).toThrow();
    expect(() => flightMinutesFor('jap', 'rocket')).toThrow();
  });
});

describe('time', () => {
  it('formats in Torn time (UTC) regardless of machine timezone', () => {
    expect(formatTct(Date.UTC(2026, 8, 23, 10, 43, 21))).toBe('10:43:21');
  });

  it('is unaffected by UK DST change (29 Mar 2026 01:00 UTC)', () => {
    expect(formatTct(Date.UTC(2026, 2, 29, 0, 59, 0))).toBe('00:59:00');
    expect(formatTct(Date.UTC(2026, 2, 29, 1, 1, 0))).toBe('01:01:00');
  });

  it('formats durations', () => {
    expect(formatDuration(438)).toBe('7h 18m');
    expect(formatDuration(45)).toBe('45m');
    expect(formatDuration(-5)).toBe('0m');
    expect(() => formatDuration(NaN)).toThrow();
  });

  it('formats age', () => {
    expect(formatAge(1_000_000 - 3 * 60_000, 1_000_000)).toBe('3m ago');
  });
});

function memStorage() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? m.get(k) : d), set: (k, v) => m.set(k, v), del: (k) => m.delete(k) };
}

describe('prefs', () => {
  it('returns defaults, then merges partial panel updates', () => {
    const s = createPrefsStore(memStorage());
    expect(s.load()).toEqual(DEFAULT_PREFS);
    s.update({ panel: { x: 10 } });
    s.update({ panel: { minimised: true } });
    const p = s.load();
    expect(p.panel).toMatchObject({ x: 10, minimised: true, width: 340 });
  });

  it('stores and clears the session token', () => {
    const s = createPrefsStore(memStorage());
    s.setToken('abc');
    expect(s.getToken()).toBe('abc');
    s.clearToken();
    expect(s.getToken()).toBeNull();
  });
});

describe('apiClient', () => {
  it('sends Bearer token on authenticated calls', async () => {
    let seen;
    const api = createApiClient({
      baseUrl: 'https://w.example/',
      getToken: () => 'tok',
      transport: async (req) => { seen = req; return { status: 200, text: '{"user":{}}' }; },
    });
    await api.me();
    expect(seen.url).toBe('https://w.example/api/user');
    expect(seen.headers.Authorization).toBe('Bearer tok');
  });

  it('refuses authenticated calls with no token', async () => {
    const api = createApiClient({ baseUrl: 'https://w', getToken: () => null, transport: async () => ({}) });
    await expect(api.me()).rejects.toMatchObject({ status: 401, code: 'no_token' });
  });

  it('surfaces server error messages', async () => {
    const api = createApiClient({
      baseUrl: 'https://w', getToken: () => null,
      transport: async () => ({ status: 400, text: '{"error":{"code":"bad_key","message":"Invalid key"}}' }),
    });
    const err = await api.validateKey('x').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe('Invalid key');
  });
});

describe('stockService', () => {
  function fakeApi() {
    const calls = { stock: 0, item: 0 };
    let fail = false;
    return {
      calls,
      setFail: (v) => { fail = v; },
      // Like the real API without ?country: every country in one answer.
      stock: async () => { calls.stock++; if (fail) throw new Error('down'); return { countries: [{ id: 'jap', items: [] }, { id: 'can', items: [] }] }; },
      item: async (c, i) => { calls.item++; return { country: c, item: { id: i } }; },
    };
  }

  it('fetches all countries once, so switching country needs no new request', async () => {
    const api = fakeApi();
    const s = createStockService({ api, now: () => 0, ttlMs: 1000 });
    expect((await s.country('jap')).id).toBe('jap');
    expect((await s.country('can')).id).toBe('can');
    expect(await s.country('zzz')).toBeNull();
    expect(api.calls.stock).toBe(1);
  });

  it('caches for the TTL and shares in-flight requests', async () => {
    let t = 0;
    const api = fakeApi();
    const s = createStockService({ api, now: () => t, ttlMs: 1000 });
    await Promise.all([s.country('jap'), s.country('jap')]);
    expect(api.calls.stock).toBe(1);
    t = 500;
    await s.country('jap');
    expect(api.calls.stock).toBe(1);
    t = 1500;
    await s.country('jap');
    expect(api.calls.stock).toBe(2);
  });

  it('refresh() skips the cache and asks for a fresh copy; later calls reuse it', async () => {
    const api = fakeApi();
    const seen = [];
    const stock = api.stock;
    api.stock = async (country, opts) => { seen.push(opts); return stock(); };
    const s = createStockService({ api, now: () => 0, ttlMs: 60_000 });
    await s.country('jap'); // cached for a minute
    await s.refresh(); // but refresh() always goes to the server
    await s.country('can');
    expect(api.calls.stock).toBe(2);
    expect(seen[1]).toEqual({ fresh: true });
  });

  it('refresh() shares a recent fresh copy (panel + alerts) and survives invalidate()', async () => {
    const api = fakeApi();
    let t = 0;
    const s = createStockService({ api, now: () => t, ttlMs: 60_000 });
    await s.refresh({ reuseWithinMs: 20_000 }); // panel tick
    t = 10_000;
    s.invalidate();
    await s.refresh({ reuseWithinMs: 20_000 }); // alert check 10 s later: reuse
    await s.country('jap'); // reads the shared copy, no extra request
    expect(api.calls.stock).toBe(1);
    t = 25_000;
    await s.refresh({ reuseWithinMs: 20_000 }); // older than 20 s: fetch again
    expect(api.calls.stock).toBe(2);
    await Promise.all([s.refresh(), s.refresh()]); // two at once share one request
    expect(api.calls.stock).toBe(3);
  });

  it('asks for fresh stock with a one-off URL that no cache can answer', async () => {
    const urls = [];
    const api = createApiClient({ baseUrl: 'https://w', getToken: () => null, transport: async (req) => { urls.push(req.url); return { status: 200, text: '{}' }; } });
    await api.stock();
    await api.stock('jap');
    await api.stock(undefined, { fresh: true });
    expect(urls[0]).toBe('https://w/api/stock');
    expect(urls[1]).toBe('https://w/api/stock?country=jap');
    expect(urls[2]).toMatch(/^https:\/\/w\/api\/stock\?t=\d+$/);
  });

  it('errors when there is no data yet, then keeps the last good data if a refresh fails', async () => {
    let t = 0;
    const api = fakeApi();
    const s = createStockService({ api, now: () => t, ttlMs: 10 });
    api.setFail(true);
    await expect(s.country('jap')).rejects.toThrow('down');
    api.setFail(false);
    expect((await s.country('jap')).id).toBe('jap');
    api.setFail(true);
    t = 100;
    expect((await s.country('jap')).id).toBe('jap');
  });

  describe('item details every 5 min (database reads), live stock number every refresh', () => {
    function api() {
      let qty = 0;
      let updatedAt = 1_000;
      const calls = { item: 0 };
      return {
        calls,
        restock: (q, at) => { qty = q; updatedAt = at; },
        stock: async () => ({ countries: [{ id: 'jap', updatedAt, items: [{ id: 206, name: 'Xanax', qty, price: 800000 }] }] }),
        item: async () => { calls.item++; return { current: { qty: 0, price: 800000, seenAt: 1_000, stale: false }, price: { current: 800000 }, prediction: { optimal: 5 } }; },
      };
    }

    it('keeps the item detail through the 30 s refresh, but shows the newest stock from the list', async () => {
      let t = 0;
      const a = api();
      const s = createStockService({ api: a, now: () => t });
      await s.country('jap');
      await s.item('jap', 206);
      a.restock(2334, 90_000);
      t = 90_000;
      s.invalidate(); // the panel's 30 s tick
      await s.refresh();
      const d = await s.item('jap', 206);
      expect(a.calls.item).toBe(1); // no second /api/item
      expect(d.current).toMatchObject({ qty: 2334, seenAt: 90_000 });
      expect(d.prediction).toEqual({ optimal: 5 });
      t = 5 * 60_000 + 1;
      await s.item('jap', 206);
      expect(a.calls.item).toBe(2); // older than 5 min: re-read
    });

    it('re-reads the item at once when asked (items: true)', async () => {
      const a = api();
      const s = createStockService({ api: a, now: () => 0 });
      await s.item('jap', 206);
      s.invalidate({ items: true });
      await s.item('jap', 206);
      expect(a.calls.item).toBe(2);
    });
  });

  // Real case 2026-09-26: feed said 2,334 Xanax (seen 13:32:10), the shop page said 15 at 13:32:48.
  describe('numbers read off the shop page the player is in', () => {
    const T = (hms) => Date.parse(`2026-09-26T${hms}Z`);
    function japApi({ feedAt, qty }) {
      return {
        stock: async () => ({ countries: [
          { id: 'jap', updatedAt: feedAt, stale: false, items: [{ id: 206, name: 'Xanax', qty, price: 736145, blip: true }, { id: 197, name: 'Ecstasy', qty: 400, price: 30982 }] },
          { id: 'can', updatedAt: feedAt, items: [{ id: 206, name: 'Xanax', qty: 50, price: 800000 }] },
        ] }),
        item: async (c, i) => ({ country: c, item: { id: i }, current: { qty, price: 736145, seenAt: feedAt, stale: false }, price: { current: 736145, estimate: 728441 } }),
      };
    }

    it('shows the page\'s stock when it is newer than the feed, in the list and in the item detail', async () => {
      const s = createStockService({ api: japApi({ feedAt: T('13:32:10'), qty: 2334 }), now: () => T('13:32:50') });
      expect(s.observeShop('jap', [{ id: 206, qty: 15, price: 736145 }], T('13:32:48'))).toBe(true);
      const jap = await s.country('jap');
      expect(jap.fromPage).toBe(true);
      expect(jap.updatedAt).toBe(T('13:32:48'));
      expect(jap.items.find((i) => i.id === 206)).toMatchObject({ qty: 15, blip: false });
      expect(jap.items.find((i) => i.id === 197).qty).toBe(400); // not on the page: feed value kept
      expect((await s.country('can')).items[0].qty).toBe(50); // other countries untouched
      const d = await s.item('jap', 206);
      expect(d.current).toMatchObject({ qty: 15, seenAt: T('13:32:48'), fromPage: true });
      expect(d.price.estimate).toBe(728441);
      expect((await s.all()).find((c) => c.id === 'jap').items.find((i) => i.id === 206).qty).toBe(15);
    });

    it('lets newer feed data win again once the page reading is older', async () => {
      const s = createStockService({ api: japApi({ feedAt: T('13:33:12'), qty: 0 }), now: () => T('13:40:00') });
      s.observeShop('jap', [{ id: 206, qty: 15, price: 736145 }], T('13:32:48'));
      const jap = await s.country('jap');
      expect(jap.fromPage).toBeUndefined();
      expect(jap.items.find((i) => i.id === 206).qty).toBe(0);
      expect((await s.item('jap', 206)).current.qty).toBe(0);
    });

    it('keeps the first-seen time while the page shows the same numbers (a page left open must not stay "newest")', async () => {
      const s = createStockService({ api: japApi({ feedAt: T('13:34:00'), qty: 900 }), now: () => T('13:35:00') });
      expect(s.observeShop('jap', [{ id: 206, qty: 0, price: 736145 }], T('13:33:00'))).toBe(true);
      expect(s.observeShop('jap', [{ id: 206, qty: 0, price: 736145 }], T('13:35:00'))).toBe(false);
      expect((await s.country('jap')).items.find((i) => i.id === 206).qty).toBe(900);
      expect(s.observeShop('jap', [{ id: 206, qty: 5, price: 736145 }], T('13:35:30'))).toBe(true);
      expect((await s.country('jap')).items.find((i) => i.id === 206).qty).toBe(5);
    });
  });
});

describe('local time next to TCT', () => {
  // 23 Sep 2026: London is on summer time (+1h), New York -4h, India +5h30m.
  const T = Date.UTC(2026, 8, 23, 12, 45);
  it('adds the player\'s own clock and the difference from Torn time', async () => {
    const { tctWithLocal, tctRangeWithLocal, tctDateWithLocal, localOffsetLabel } = await import('../src/util/time.js');
    expect(tctWithLocal(T, 'Europe/London')).toBe('12:45 TCT · 13:45 your time (+1h)');
    expect(tctWithLocal(T, 'America/New_York')).toBe('12:45 TCT · 08:45 your time (-4h)');
    expect(tctWithLocal(T, 'Asia/Kolkata')).toBe('12:45 TCT · 18:15 your time (+5h30m)');
    expect(tctRangeWithLocal(T, T + 20 * 60_000, 'Europe/London')).toBe('12:45 – 13:05 TCT · 13:45 – 14:05 your time (+1h)');
    expect(tctDateWithLocal(T, 'America/New_York')).toBe('23 Sept, 12:45 TCT · 23 Sept, 08:45 your time (-4h)');
    expect(localOffsetLabel(Date.UTC(2026, 11, 1), 'Europe/London')).toBeNull(); // winter: London is on TCT
  });

  it('shows only TCT when the player\'s clock already is TCT', async () => {
    const { tctWithLocal } = await import('../src/util/time.js');
    expect(tctWithLocal(T, 'UTC')).toBe('12:45 TCT');
    expect(tctWithLocal(T, 'Atlantic/Reykjavik')).toBe('12:45 TCT');
  });
});

describe('learned flight times (read from the Travel Agency)', () => {
  it('uses a time the player has seen, and scales the rest by the same amount', async () => {
    const { flightMinutesFor, setLearnedFlightTimes } = await import('../src/config/destinations.js');
    try {
      expect(flightMinutesFor('jap', 'airstrip')).toBe(149); // table (Torn, 2026-09-23): 213 x 0.7
      // A player whose flights are 10% faster (a perk, or Torn changing times again):
      setLearnedFlightTimes({ airstrip: { jap: 134 } });
      expect(flightMinutesFor('jap', 'airstrip')).toBe(134); // exactly what Torn showed them
      expect(flightMinutesFor('sou', 'airstrip')).toBe(177); // 197 x 134/149
      expect(flightMinutesFor('jap', 'standard')).toBe(192); // 213 x 134/149
    } finally {
      setLearnedFlightTimes({});
    }
    expect(flightMinutesFor('jap', 'airstrip')).toBe(149);
  });
});

// "Max wait abroad" (owner 2026-11-15, max 20 min): the server sends an aim per choice; the panel uses the player's.
import { withWaitAim, MAX_WAIT_CHOICES } from '../src/util/waitAim.js';
describe('max wait abroad', () => {
  const aims = {
    0: { minutes: 3, chance: 0.24, cases: 200 },
    5: { minutes: 1, chance: 0.34, cases: 200, maxWaitMin: 5, typicalWaitMin: 3 },
    10: { minutes: -2, chance: 0.41, cases: 200, maxWaitMin: 10, typicalWaitMin: 4 },
    15: { minutes: -7, chance: 0.5, cases: 200, maxWaitMin: 15, typicalWaitMin: 8 },
    20: { minutes: -1, chance: 0.57, cases: 200, maxWaitMin: 20, typicalWaitMin: 8 },
  };
  const prediction = { optimal: 5, aim: aims[0], aims };

  it('offers 0, 5, 10, 15 and 20 minutes; default is 0 (no change)', () => {
    expect(MAX_WAIT_CHOICES).toEqual([0, 5, 10, 15, 20]);
    expect(DEFAULT_PREFS.maxWaitMin).toBe(0);
    expect(withWaitAim(prediction, 0)).toBe(prediction);
  });

  it('swaps in the aim for the chosen wait', () => {
    expect(withWaitAim(prediction, 15).aim).toEqual(aims[15]);
    expect(withWaitAim(prediction, 15).optimal).toBe(5);
  });

  it('keeps the normal aim when the server has no aims (old Worker) or the setting is odd', () => {
    expect(withWaitAim({ optimal: 5, aim: aims[0] }, 15).aim).toEqual(aims[0]);
    expect(withWaitAim(prediction, 7).aim).toEqual(aims[0]);
    expect(withWaitAim(prediction, 'x').aim).toEqual(aims[0]);
    expect(withWaitAim(null, 15)).toBeNull();
  });

  it('the stock service applies the player\'s current choice to item details and Best trips predictions', async () => {
    let wait = 15;
    const api = {
      item: async () => ({ current: { qty: 0 }, prediction }),
      predictions: async () => ({ generatedAt: 1, shelves: [{ country: 'jap', itemId: 206, prediction, confidence: 'HIGH' }] }),
    };
    const s = createStockService({ api, now: () => 0, maxWaitMin: () => wait });
    expect((await s.item('jap', 206)).prediction.aim).toEqual(aims[15]);
    expect((await s.predictions()).shelves[0].prediction.aim).toEqual(aims[15]);
    wait = 0; // changed in Settings: the cached answer follows at once, no new request needed
    expect((await s.item('jap', 206)).prediction.aim).toEqual(aims[0]);
    expect((await s.predictions()).shelves[0].prediction.aim).toEqual(aims[0]);
  });
});
