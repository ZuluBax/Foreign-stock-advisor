import { env, exports } from 'cloudflare:workers';
import { assertNoPendingMocks, blockNetwork, mockFetchOnce } from './fetch-mock';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AVG_MAX_AGE_MS, itemCategory, loadMarket, marketPriceFor, parseItemMarketAverage, parseMarketPrices, pickAverageBatch, refreshMarketIfDue } from '../src/collector/market';

const MIN = 60_000;
const T0 = Date.UTC(2026, 8, 23, 12, 7);
const keyed = { ...env, TORN_MARKET_KEY: 'PUBLICkey0000001' } as any;
const tornItems = (xanax = 840000) => ({
  items: [
    { id: 206, name: 'Xanax', value: { market_price: xanax, shops: [] } },
    { id: 8, name: 'Axe', value: { market_price: 0, shops: [] } }, // not traded: skipped
    { id: 999, name: 'Not sold abroad', value: { market_price: 5, shops: [] } },
  ],
});
const fetcherOf = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;

describe('market prices', () => {
  it('keeps positive prices for foreign items only', () => {
    expect(parseMarketPrices(tornItems(), new Set([206, 8]))).toEqual({ 206: 840000 });
    expect(() => parseMarketPrices({ nope: 1 }, new Set([206]))).toThrow();
  });

  it('maps Torn item types to the panel categories (owner list, 2026-09-28)', () => {
    expect(itemCategory('Plushie', null)).toBe('plushie');
    expect(itemCategory('Flower', null)).toBe('flower');
    expect(itemCategory('Drug', null)).toBe('drug');
    expect(itemCategory('Weapon', 'Rifle')).toBe('weapon');
    expect(itemCategory('Weapon', 'Temporary')).toBe('temporary');
    expect(itemCategory('Armor', null)).toBe('defensive');
    expect(itemCategory('Medical', null)).toBe('other');
    expect(itemCategory(undefined, undefined)).toBe('other');
  });

  it('stores categories from the same /torn/items call, and fills them in at once for an older row', async () => {
    await env.DB.prepare("INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('market', ?1, 1)")
      .bind(JSON.stringify({ prices: { 206: 840000 }, fetchedAt: T0, lastAttemptAt: T0, error: null })).run();
    const body = { items: [{ id: 206, name: 'Xanax', type: 'Drug', sub_type: null, value: { market_price: 840000 } }] };
    const f = fetcherOf(body);
    await refreshMarketIfDue(keyed, new Set([206]), T0 + MIN, f); // fetched an hour early: no categories yet
    expect(f).toHaveBeenCalledTimes(1);
    expect((await loadMarket(env.DB))!.categories).toEqual({ 206: 'drug' });
  });

  it('does nothing without the owner key (safe to deploy first)', async () => {
    const f = fetcherOf(tornItems());
    expect(await refreshMarketIfDue(env as any, new Set([206]), T0, f)).toEqual({ skipped: 'no key or no items' });
    expect(f).not.toHaveBeenCalled();
  });

  it('fetches once an hour with the key in a header, not the URL', async () => {
    const f = fetcherOf(tornItems());
    await refreshMarketIfDue(keyed, new Set([206]), T0, f);
    await refreshMarketIfDue(keyed, new Set([206]), T0 + 30 * MIN, f);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = (f as any).mock.calls[0];
    expect(url).not.toContain('PUBLICkey');
    expect(init.headers.Authorization).toBe('ApiKey PUBLICkey0000001');
    await refreshMarketIfDue(keyed, new Set([206]), T0 + 61 * MIN, f);
    expect(f).toHaveBeenCalledTimes(2);
    expect((await loadMarket(env.DB))!.prices).toEqual({ 206: 840000 });
  });

  it('keeps the last good prices when Torn errors, and retries after 15 minutes', async () => {
    await refreshMarketIfDue(keyed, new Set([206]), T0, fetcherOf(tornItems(840000)));
    const bad = fetcherOf({ error: { code: 2, error: 'Incorrect key' } });
    await refreshMarketIfDue(keyed, new Set([206]), T0 + 61 * MIN, bad);
    let m = (await loadMarket(env.DB))!;
    expect(m.prices).toEqual({ 206: 840000 });
    expect(m.error).toMatch(/Incorrect key/);
    await refreshMarketIfDue(keyed, new Set([206]), T0 + 70 * MIN, bad); // too soon to retry
    expect(bad).toHaveBeenCalledTimes(1);
    await refreshMarketIfDue(keyed, new Set([206]), T0 + 77 * MIN, fetcherOf(tornItems(850000)));
    m = (await loadMarket(env.DB))!;
    expect(m).toMatchObject({ prices: { 206: 850000 }, error: null });
  });
});

describe('market prices in the API', () => {
  beforeAll(() => {
    blockNetwork();
  });
  afterEach(() => assertNoPendingMocks());

  it('adds marketPrice to every shelf (null when unknown) and to item details', async () => {
    const state = {
      countries: { jap: Date.now() }, shelves: { 'jap:206': [0, 710000], 'jap:8': [5, 4200] }, names: { 206: 'Xanax', 8: 'Axe' },
      published: {}, snapshotSlot: 0, day: '', writes: 0, capped: false, spells: {}, lastLogged: {}, predictSlot: 0,
    };
    await env.DB.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('yata', ?, 0)`).bind(JSON.stringify(state)).run();
    await env.DB.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('market', ?, 0)`)
      .bind(JSON.stringify({ prices: { 206: 840000 }, fetchedAt: 123, lastAttemptAt: 123, error: null })).run();

    const stock = await (await exports.default.fetch('https://api.test/api/stock?country=jap')).json<any>();
    const items = Object.fromEntries(stock.countries[0].items.map((i: any) => [i.name, i.marketPrice]));
    expect(items).toEqual({ Axe: null, Xanax: 840000 });
    expect(stock.marketPricesAt).toBe(123);

    const item = await (await exports.default.fetch('https://api.test/api/item?country=jap&item=206')).json<any>();
    expect(item.market).toEqual({ price: 840000, source: 'market_value', at: 123 });
  });
});

describe('Item Market averages', () => {
  const avgBody = (p: number) => ({ itemmarket: { item: { id: 206, name: 'Xanax', type: 'Drug', average_price: p }, listings: [], cache_timestamp: 0 } });

  it('reads average_price and rejects anything else', () => {
    expect(parseItemMarketAverage(avgBody(861000))).toBe(861000);
    expect(() => parseItemMarketAverage({ itemmarket: { item: {} } })).toThrow();
  });

  it('picks profitable items only, most profitable first, then the stalest average', () => {
    const m = { prices: { 206: 840000, 197: 30000, 8: 100 }, fetchedAt: 1, lastAttemptAt: 1, error: null, avg: { 206: { p: 1, at: 50 } } };
    // Axe (8) costs more abroad than it sells for: never asked about.
    expect(pickAverageBatch(m, { 206: 736000, 197: 20000, 8: 4200 })).toEqual([197, 206]);
  });

  it('reads a few averages every 10 min once hourly values exist, and prefers them for 3 hours', async () => {
    await refreshMarketIfDue(keyed, new Set([206]), T0, fetcherOf(tornItems(840000)), { 206: 736000 });
    const f = fetcherOf(avgBody(861000));
    await refreshMarketIfDue(keyed, new Set([206]), T0 + 1 * MIN, f, { 206: 736000 }); // first batch right after
    const [url, init] = (f as any).mock.calls[0];
    await refreshMarketIfDue(keyed, new Set([206]), T0 + 8 * MIN, f, { 206: 736000 }); // under 10 min: not yet
    expect(f).toHaveBeenCalledTimes(1);
    expect(url).toMatch(/\/market\/206\/itemmarket$/);
    expect(init.headers.Authorization).toBe('ApiKey PUBLICkey0000001');
    const m = (await loadMarket(env.DB))!;
    expect(m.prices).toEqual({ 206: 840000 }); // hourly values kept
    expect(marketPriceFor(m, 206, T0 + 12 * MIN)).toEqual({ price: 861000, source: 'itemmarket' });
    expect(marketPriceFor(m, 206, T0 + 1 * MIN + AVG_MAX_AGE_MS + 1)).toEqual({ price: 840000, source: 'market_value' });
  });

  it('stops at the first failed call and says why, keeping earlier averages', async () => {
    await refreshMarketIfDue(keyed, new Set([206]), T0, fetcherOf(tornItems(840000)), { 206: 736000 });
    await refreshMarketIfDue(keyed, new Set([206]), T0 + 11 * MIN, fetcherOf(avgBody(861000)), { 206: 736000 });
    const bad = fetcherOf({ error: { code: 5, error: 'Too many requests' } });
    await refreshMarketIfDue(keyed, new Set([206]), T0 + 22 * MIN, bad, { 206: 736000 });
    const m = (await loadMarket(env.DB))!;
    expect(m.avgError).toMatch(/Too many requests/);
    expect(m.avg![206]!.p).toBe(861000);
  });
});
