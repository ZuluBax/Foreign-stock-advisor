import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

const MIN = 60_000;
const NOW = Date.now();

async function seedState(countryUpdate = NOW - 2 * MIN, spells: Record<string, number> = {}) {
  const state = {
    countries: { jap: countryUpdate, can: NOW - 60 * MIN },
    shelves: { 'jap:206': [0, 830000], 'jap:8': [5, 4200], 'can:206': [120, 860000] },
    names: { 206: 'Xanax', 8: 'Axe' },
    published: {},
    snapshotSlot: 0,
    day: '',
    writes: 0,
    capped: false,
    spells,
    lastLogged: {},
    predictSlot: 0,
  };
  await env.DB.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('yata', ?, ?)`).bind(JSON.stringify(state), NOW).run();
}

/**
 * Synthetic test data only: 5 past restocks that each followed a 2h empty spell, the current
 * empty spell started 30 min ago (sell-out seen), and a few price sightings in the last day.
 */
async function seedHistory() {
  const soldOut = NOW - 30 * MIN;
  const restocks = [5, 4, 3, 2, 1].map((h) => [NOW - h * 5 * 60 * MIN, 120 * MIN]);
  await env.DB.prepare(`INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES ('jap', 206, ?, ?)`)
    .bind(JSON.stringify(restocks), NOW).run();
  for (const [at, qty] of [[NOW - 5 * 60 * MIN, 300], [soldOut, 0]]) {
    await env.DB.prepare(
      `INSERT INTO feed_runs (provider, country, torn_item_id, qty, price, first_seen_at, prev_last_seen_at, kind) VALUES ('yata', 'jap', 206, ?, 830000, ?, NULL, 'change')`,
    ).bind(qty, at).run();
  }
  return soldOut;
}

describe('GET /api/stock', () => {
  it('returns every shelf with names, grouped by country, and flags stale countries', async () => {
    await seedState();
    const res = await exports.default.fetch('https://api.test/api/stock');
    expect(res.status).toBe(200);
    const body = await res.json<any>();
    const jap = body.countries.find((c: any) => c.id === 'jap');
    expect(jap.items.map((i: any) => i.name)).toEqual(['Axe', 'Xanax']);
    expect(jap.stale).toBe(false);
    expect(body.countries.find((c: any) => c.id === 'can').stale).toBe(true);
    expect(body.recorderLastRunAt).toBe(NOW); // the admin's "recorder stopped" check reads this
    expect(body.recorderFeedFailingSince).toBeNull();
  });

  it('says since when YATA has been failing, so the admin alert can tell that apart from a stopped cron', async () => {
    await seedState();
    const health = { failingSince: { yata: NOW - 7 * MIN }, open: {}, events: [] };
    await env.DB.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('health', ?, ?)`).bind(JSON.stringify(health), NOW).run();
    const body = await (await exports.default.fetch('https://api.test/api/stock')).json<any>();
    expect(body.recorderFeedFailingSince).toBe(NOW - 7 * MIN);
  });

  it('filters by country and validates input', async () => {
    await seedState();
    const one = await (await exports.default.fetch('https://api.test/api/stock?country=can')).json<any>();
    expect(one.countries).toHaveLength(1);
    expect((await exports.default.fetch('https://api.test/api/stock?country=JAPAN')).status).toBe(400);
    expect((await exports.default.fetch('https://api.test/api/stock?country=zzz')).status).toBe(404);
  });

  it('says "no data yet" instead of returning an empty or fake list', async () => {
    const res = await exports.default.fetch('https://api.test/api/stock');
    expect(res.status).toBe(503);
  });
});

describe('GET /api/item', () => {
  it('returns current stock, a price estimate, stats, and a Beta prediction for an empty shelf', async () => {
    const soldOut = await seedHistory();
    await seedState(NOW - 2 * MIN, { 'jap:206': soldOut });
    // Through the real route with no sign-in: predictions are free for everyone.
    const res = await exports.default.fetch('https://api.test/api/item?country=jap&item=206');
    expect(res.headers.get('Cache-Control')).toContain('public');
    const body = await res.json<any>();
    expect(body.item).toEqual({ id: 206, name: 'Xanax' });
    expect(body.current).toMatchObject({ qty: 0, price: 830000, stale: false });
    expect(body.price.estimate).toBe(830000);
    expect(body.stats.restocksSeen).toBeGreaterThanOrEqual(5);
    expect(body.stats.medianEmptyMinutes).toBe(120);
    // Restocks 5 h apart with 2 h empty = 3 h on the shelf; the newest sold out 30 min ago, 4.5 h after it.
    expect(body.stats.shelfLives).toEqual([180, 180, 180, 180, 270]);
    expect(body.stats.inStock).toBeNull(); // 4 full cycles: not enough to say

    expect(body.beta).toBe(true);
    expect(body.prediction).not.toBeNull();
    // ~2h after the current sell-out, give or take the window.
    expect(Math.abs(body.prediction.optimal - (soldOut + 120 * MIN))).toBeLessThan(10 * MIN);
    expect(body.prediction.optimal).toBeGreaterThan(NOW);
    expect(body.model).not.toBeNull();
    expect(body.confidence).not.toBeNull();
    expect(body.premiumRequired).toBeUndefined();
  });

  it('moves Xanax guesses by the shelf usual miss, only for items in BIAS_SHIFT_ITEMS', async () => {
    const soldOut = await seedHistory();
    await seedState(NOW - 2 * MIN, { 'jap:206': soldOut });
    // Three past restocks here came 6 minutes before the default model's guess.
    for (const h of [3, 2, 1]) {
      await env.DB.prepare(
        `INSERT INTO prediction_log (country, torn_item_id, model, made_at, empty_since, optimal_at, earliest_at, latest_at, sample_size, outcome, actual_at, error_s, resolved_at)
         VALUES ('jap', 206, 'empty-conditional', ?1, ?1, ?2, ?2, ?2, 5, 'scored', ?3, -360, ?3)`,
      ).bind(NOW - h * 300 * MIN, NOW - h * 180 * MIN, NOW - h * 180 * MIN - 6 * MIN).run();
    }
    const { getItem } = await import('../src/routes/stock');
    const ask = async (items: string) => {
      const url = new URL('https://api.test/api/item?country=jap&item=206');
      return (await (await getItem({ ...env, BIAS_SHIFT_ITEMS: items } as any, url, NOW)).json<any>()).prediction;
    };
    const off = await ask('');
    const on = await ask('206');
    expect(off.biasShiftMs).toBeUndefined();
    expect(on.biasShiftMs).toBe(-6 * MIN);
    expect(on.optimal).toBe(off.optimal - 6 * MIN);
    expect(on.latest).toBe(off.latest - 6 * MIN);
    expect((await ask('207')).optimal).toBe(off.optimal); // a different item listed: Xanax untouched
  });

  it('sends the landing aim for every "Max wait abroad" choice, on /api/item and /api/predictions', async () => {
    // Synthetic: 20 restocks 2 h apart, stock lasting 10 min, each guessed 1 h ahead and missed by 0, 6 or 12 min.
    const restocks = Array.from({ length: 20 }, (_, i) => [NOW - (20 - i) * 120 * MIN, 110 * MIN]);
    await env.DB.prepare(`INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES ('jap', 206, ?, ?)`)
      .bind(JSON.stringify(restocks), NOW).run();
    for (const [i, [actual]] of restocks.entries()) {
      const err = [0, 6, 12][i % 3]!;
      const optimal = actual! - err * MIN;
      await env.DB.prepare(
        `INSERT INTO prediction_log (country, torn_item_id, model, made_at, empty_since, optimal_at, earliest_at, latest_at, sample_size, outcome, actual_at, error_s, resolved_at)
         VALUES ('jap', 206, 'empty-conditional', ?1, ?1, ?2, ?2, ?2, 5, 'scored', ?3, ?4, ?3)`,
      ).bind(optimal - 60 * MIN, optimal, actual, err * 60).run();
    }
    await seedState(NOW - 2 * MIN, { 'jap:206': NOW - 30 * MIN });
    const { getItem } = await import('../src/routes/stock');
    const item = (await (await getItem({ ...env, BIAS_SHIFT_ITEMS: '' } as any, new URL('https://api.test/api/item?country=jap&item=206'), NOW)).json<any>()).prediction;
    expect(Object.keys(item.aims)).toEqual(['0', '5', '10', '15', '20']);
    expect(item.aims['0']).toEqual(item.aim); // old installs and the Discord bot keep reading aim
    expect(item.aim.maxWaitMin).toBeUndefined();
    expect(item.aims['20'].maxWaitMin).toBe(20);
    expect(item.aims['20'].chance).toBeGreaterThan(item.aims['0'].chance);

    const { getAllPredictions, resetPredictionsCache } = await import('../src/routes/predictions');
    resetPredictionsCache();
    const all = await (await getAllPredictions({ ...env, BIAS_SHIFT_ITEMS: '' } as any, NOW)).json<any>();
    const jap = all.shelves.find((x: any) => x.country === 'jap' && x.itemId === 206);
    expect(Object.keys(jap.prediction.aims)).toEqual(['0', '5', '10', '15', '20']);
    expect(jap.prediction.aims['0']).toEqual(jap.prediction.aim);
  });

  it('gives no prediction (not a guess) when history is missing', async () => {
    await seedState();
    const body = await (await exports.default.fetch('https://api.test/api/item?country=jap&item=206')).json<any>();
    expect(body.prediction).toBeNull();
    expect(body.stats.restocksSeen).toBe(0);
  });

  it('validates input', async () => {
    await seedState();
    expect((await exports.default.fetch('https://api.test/api/item?country=jap&item=abc')).status).toBe(400);
    expect((await exports.default.fetch('https://api.test/api/item?country=j&item=206')).status).toBe(400);
    expect((await exports.default.fetch('https://api.test/api/item?country=jap&item=999999')).status).toBe(404);
  });
});
