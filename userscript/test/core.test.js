import { describe, it, expect } from 'vitest';
import { DESTINATIONS, flightMinutesFor, getDestination } from '../src/config/destinations.js';
import { ITEMS, getItem } from '../src/config/items.js';
import { formatTct, formatDuration, formatAge } from '../src/util/time.js';
import { MockStockProvider } from '../src/services/mockStockProvider.js';
import { validateObservation } from '../src/services/stockProvider.js';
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

  it('items only reference known destinations', () => {
    for (const item of ITEMS) for (const c of item.supportedCountries) expect(getDestination(c)).not.toBeNull();
    expect(getItem('xanax').tornItemId).toBe(206);
  });

  it('applies travel-method multipliers', () => {
    expect(flightMinutesFor('jap', 'standard')).toBe(225);
    expect(flightMinutesFor('jap', 'airstrip')).toBe(158);
    expect(flightMinutesFor('jap', 'private')).toBe(113);
    expect(flightMinutesFor('jap', 'business')).toBe(68);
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

describe('MockStockProvider', () => {
  const now = () => Date.UTC(2026, 8, 23, 10, 46, 21);
  const p = new MockStockProvider(now);

  it('returns a valid, clearly-labelled mock observation', async () => {
    const o = await p.getCurrentStock('jap', 'xanax');
    expect(validateObservation(o)).toEqual([]);
    expect(o.source).toBe('mock');
    expect(formatTct(o.observedAt)).toBe('10:43:21');
  });

  it('returns null for unknown pairs (no invented data)', async () => {
    expect(await p.getCurrentStock('can', 'xanax')).toBeNull();
    expect(await p.getHistoricalStock('can', 'xanax')).toEqual([]);
  });

  it('history is oldest-first and valid', async () => {
    const hist = await p.getHistoricalStock('jap', 'xanax');
    for (let i = 1; i < hist.length; i++) expect(hist[i].observedAt).toBeGreaterThan(hist[i - 1].observedAt);
    for (const o of hist) expect(validateObservation(o)).toEqual([]);
  });
});

describe('validateObservation', () => {
  it('flags bad fields', () => {
    const errs = validateObservation({ destinationId: 'jap', itemId: 'xanax', stock: -1, price: 1.5, observedAt: 'x', source: 'made_up' });
    expect(errs.length).toBe(4);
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
    expect(p.panel).toMatchObject({ x: 10, minimised: true, width: 300 });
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
