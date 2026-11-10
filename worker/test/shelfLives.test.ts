import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { getShelfLives, resetShelfLivesCache } from '../src/routes/shelfLives';

const MIN = 60_000;
const NOW = Date.UTC(2026, 8, 27, 12, 0);

/** jap Xanax: empty now (sold out 20 min ago); jap Axe: in stock since its restock 10 min ago. */
async function seed() {
  const state = {
    countries: { jap: NOW - 2 * MIN }, shelves: { 'jap:206': [0, 830000], 'jap:8': [5, 4200] }, names: { 206: 'Xanax', 8: 'Axe' },
    published: {}, snapshotSlot: 0, day: '', writes: 0, capped: false, spells: { 'jap:206': NOW - 20 * MIN }, lastLogged: {}, predictSlot: 0,
  };
  await env.DB.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('yata', ?, ?)`).bind(JSON.stringify(state), NOW).run();
  // Restock every 2h after a 2h-ish wait... each lasted 5 min (restock at T, next empty spell starts T+5).
  const xanax = [4, 3, 2, 1].map((h) => [NOW - h * 125 * MIN, h === 4 ? null : 120 * MIN]);
  const lastXanax = xanax.at(-1)![0] as number;
  await env.DB.prepare(`INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES ('jap', 206, ?, ?)`).bind(JSON.stringify(xanax), NOW).run();
  await env.DB.prepare(`INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES ('jap', 8, ?, ?)`)
    .bind(JSON.stringify([[NOW - 10 * MIN, 30 * MIN]]), NOW).run();
  return { lastXanax };
}

describe('GET /api/shelf-lives', () => {
  beforeEach(() => resetShelfLivesCache());

  it('gives every shelf its recent stock lives and last restock, free (no auth)', async () => {
    const { lastXanax } = await seed();
    const body = await (await getShelfLives(env as any, NOW)).json<any>();
    const byKey = Object.fromEntries(body.shelves.map((s: any) => [`${s.country}:${s.itemId}`, s]));
    // 3 past lives of 5 min, plus the current restock's (sold out 20 min ago: 5 min after lastXanax).
    expect(byKey['jap:206'].lives).toEqual([5, 5, 5, (NOW - 20 * MIN - lastXanax) / MIN]);
    expect(byKey['jap:206'].lastRestockAt).toBe(lastXanax);
    expect(byKey['jap:8']).toMatchObject({ lives: [], lastRestockAt: NOW - 10 * MIN });
  });

  it('shares one answer for 5 minutes', async () => {
    await seed();
    const first = await (await getShelfLives(env as any, NOW)).text();
    await env.DB.prepare('DELETE FROM shelf_stats').run();
    expect(await (await getShelfLives(env as any, NOW + 4 * MIN)).text()).toBe(first);
    expect((await (await getShelfLives(env as any, NOW + 6 * MIN)).json<any>()).shelves).toEqual([]);
  });
});
