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
