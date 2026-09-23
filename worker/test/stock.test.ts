import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

const MIN = 60_000;
const NOW = Date.now();

async function seedState(countryUpdate = NOW - 2 * MIN) {
  const state = {
    countries: { jap: countryUpdate, can: NOW - 60 * MIN },
    shelves: { 'jap:206': [0, 830000], 'jap:8': [5, 4200], 'can:206': [120, 860000] },
    names: { 206: 'Xanax', 8: 'Axe' },
    published: {},
    snapshotSlot: 0,
    day: '',
    writes: 0,
    capped: false,
  };
  await env.DB.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('yata', ?, ?)`).bind(JSON.stringify(state), NOW).run();
}

/** Real-looking cycles: stocked, sells out, empty ~2h, restocks. Synthetic test data only. */
async function seedHistory() {
  const rows: [number, number, number | null][] = [];
  let t = NOW - 20 * 60 * MIN;
  for (let i = 0; i < 5; i++) {
    // First sighting has no previous value; later restocks carry "empty last seen a minute ago",
    // exactly as the recorder stores them.
    rows.push([t, 300, i === 0 ? null : t - MIN]);
    t += 90 * MIN;
    rows.push([t, 0, t - MIN]); // sold out
    t += 120 * MIN;
  }
  rows.push([t, 250, t - MIN]);
  t += 60 * MIN;
  rows.push([t, 0, t - MIN]); // current empty spell started here
  for (const [at, qty, prev] of rows) {
    await env.DB.prepare(
      `INSERT INTO feed_runs (provider, country, torn_item_id, qty, price, first_seen_at, prev_last_seen_at, kind) VALUES ('yata', 'jap', 206, ?, 830000, ?, ?, 'change')`,
    ).bind(qty, at, prev).run();
  }
  return t;
}

describe('GET /api/stock', () => {
  it('returns every shelf with names, grouped by country, and flags stale countries', async () => {
    await seedState();
    const res = await SELF.fetch('https://api.test/api/stock');
    expect(res.status).toBe(200);
    const body = await res.json<any>();
    const jap = body.countries.find((c: any) => c.id === 'jap');
    expect(jap.items.map((i: any) => i.name)).toEqual(['Axe', 'Xanax']);
    expect(jap.stale).toBe(false);
    expect(body.countries.find((c: any) => c.id === 'can').stale).toBe(true);
  });

  it('filters by country and validates input', async () => {
    await seedState();
    const one = await (await SELF.fetch('https://api.test/api/stock?country=can')).json<any>();
    expect(one.countries).toHaveLength(1);
    expect((await SELF.fetch('https://api.test/api/stock?country=JAPAN')).status).toBe(400);
    expect((await SELF.fetch('https://api.test/api/stock?country=zzz')).status).toBe(404);
  });

  it('says "no data yet" instead of returning an empty or fake list', async () => {
    const res = await SELF.fetch('https://api.test/api/stock');
    expect(res.status).toBe(503);
  });
});

describe('GET /api/item', () => {
  it('returns current stock, a price estimate, stats, and a Beta prediction for an empty shelf', async () => {
    await seedState();
    const soldOut = await seedHistory();
    // Open-beta mode explicitly: the deployed config may gate predictions behind Premium.
    const { getItem } = await import('../src/routes/stock');
    const req = new Request('https://api.test/api/item?country=jap&item=206');
    const body = await (await getItem({ ...env, PREDICTION_ACCESS: 'all' } as any, req, new URL(req.url))).json<any>();
    expect(body.item).toEqual({ id: 206, name: 'Xanax' });
    expect(body.current).toMatchObject({ qty: 0, price: 830000, stale: false });
    expect(body.price.estimate).toBe(830000);
    expect(body.stats.restocksSeen).toBeGreaterThanOrEqual(5);
    expect(body.stats.medianEmptyMinutes).toBe(120);
    expect(body.beta).toBe(true);
    expect(body.prediction).not.toBeNull();
    // ~2h after the current sell-out, give or take the window.
    expect(Math.abs(body.prediction.optimal - (soldOut + 120 * MIN))).toBeLessThan(10 * MIN);
    expect(body.prediction.optimal).toBeGreaterThan(NOW);
  });

  it('gives no prediction (not a guess) when history is missing', async () => {
    await seedState();
    const body = await (await SELF.fetch('https://api.test/api/item?country=jap&item=206')).json<any>();
    expect(body.prediction).toBeNull();
    expect(body.stats.restocksSeen).toBe(0);
  });

  it('hides predictions behind Premium when PREDICTION_ACCESS=premium', async () => {
    const { getItem } = await import('../src/routes/stock');
    await seedState();
    await seedHistory();
    const req = new Request('https://api.test/api/item?country=jap&item=206');
    const res = await getItem({ ...env, PREDICTION_ACCESS: 'premium' } as any, req, new URL(req.url));
    const body = await res.json<any>();
    expect(body.premiumRequired).toBe(true);
    expect(body.prediction).toBeNull();
    expect(res.headers.get('Cache-Control')).toContain('no-store');
  });

  it('validates input', async () => {
    await seedState();
    expect((await SELF.fetch('https://api.test/api/item?country=jap&item=abc')).status).toBe(400);
    expect((await SELF.fetch('https://api.test/api/item?country=j&item=206')).status).toBe(400);
    expect((await SELF.fetch('https://api.test/api/item?country=jap&item=999999')).status).toBe(404);
  });
});
