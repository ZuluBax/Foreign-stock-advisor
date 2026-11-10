import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { getAllPredictions, resetPredictionsCache } from '../src/routes/predictions';

const MIN = 60_000;
const NOW = Date.UTC(2026, 8, 24, 12, 0);

/** Synthetic data: jap Xanax empty for 30 min after 5 restocks that each followed a 2h empty spell. */
async function seed() {
  const state = {
    countries: { jap: NOW - 2 * MIN }, shelves: { 'jap:206': [0, 830000], 'jap:8': [5, 4200] }, names: { 206: 'Xanax', 8: 'Axe' },
    published: {}, snapshotSlot: 0, day: '', writes: 0, capped: false, spells: { 'jap:206': NOW - 30 * MIN }, lastLogged: {}, predictSlot: 0,
  };
  await env.DB.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('yata', ?, ?)`).bind(JSON.stringify(state), NOW).run();
  const restocks = [5, 4, 3, 2, 1].map((h) => [NOW - h * 5 * 60 * MIN, 120 * MIN]);
  await env.DB.prepare(`INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES ('jap', 206, ?, ?)`).bind(JSON.stringify(restocks), NOW).run();
}

describe('GET /api/predictions', () => {
  beforeEach(() => resetPredictionsCache());

  it('predicts every empty shelf (and only empty ones) in one answer', async () => {
    await seed();
    const body = await (await getAllPredictions(env, NOW)).json<any>();
    expect(body.shelves.map((s: any) => `${s.country}:${s.itemId}`)).toEqual(['jap:206']);
    const p = body.shelves[0].prediction;
    // ~2h after the sell-out 30 min ago.
    expect(p.optimal).toBeGreaterThan(NOW);
    expect(p.earliest).toBeLessThanOrEqual(p.optimal);
    expect(p.latest).toBeGreaterThanOrEqual(p.optimal);
    expect(['HIGH', 'MEDIUM', 'LOW']).toContain(body.shelves[0].confidence);
  });

  it('is open to everyone, signed in or not, through the real route', async () => {
    await seed();
    const res = await exports.default.fetch('https://api.test/api/predictions');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toContain('public');
  });

  it('shares one answer for 5 minutes, so heavy use stays cheap', async () => {
    await seed();
    const first = await (await getAllPredictions(env, NOW)).text();
    await env.DB.prepare(`DELETE FROM shelf_stats`).run();
    expect(await (await getAllPredictions(env, NOW + 4 * MIN)).text()).toBe(first);
    expect(await (await getAllPredictions(env, NOW + 6 * MIN)).text()).not.toBe(first);
  });
});
