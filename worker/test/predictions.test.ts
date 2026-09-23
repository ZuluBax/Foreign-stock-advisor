import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { getAllPredictions, resetPredictionsCache } from '../src/routes/predictions';
import { sha256Hex } from '../src/lib/crypto';

const MIN = 60_000;
const NOW = Date.UTC(2026, 8, 24, 12, 0);
const open = { ...env, PREDICTION_ACCESS: 'all' } as any;
const premiumOnly = { ...env, PREDICTION_ACCESS: 'premium' } as any;
const req = (token?: string) => new Request('https://api.test/api/predictions', token ? { headers: { Authorization: `Bearer ${token}` } } : {});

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

async function sessionFor(tornId: number, premium: boolean) {
  const user = await env.DB.prepare(`INSERT INTO users (torn_user_id, created_at, last_seen_at) VALUES (?, ?, ?) RETURNING id`).bind(tornId, NOW, NOW).first<{ id: number }>();
  const token = `tok_${tornId}_abcdefghijklmnopqrstu`;
  await env.DB.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_used_at) VALUES (?, ?, ?, ?, ?)`)
    .bind(await sha256Hex(token), user!.id, NOW, NOW + 86_400_000, NOW).run();
  if (premium) {
    await env.DB.prepare(`INSERT INTO subscriptions (user_id, torn_user_id, status, started_at, expires_at, provider, reference, created_at) VALUES (?, ?, 'active', ?, ?, 'test', ?, ?)`)
      .bind(user!.id, tornId, NOW, NOW + 86_400_000, `t${tornId}`, NOW).run();
  }
  return token;
}

describe('GET /api/predictions', () => {
  beforeEach(() => resetPredictionsCache());

  it('predicts every empty shelf (and only empty ones) in one answer', async () => {
    await seed();
    const body = await (await getAllPredictions(open, req(), NOW)).json<any>();
    expect(body.shelves.map((s: any) => `${s.country}:${s.itemId}`)).toEqual(['jap:206']);
    const p = body.shelves[0].prediction;
    // ~2h after the sell-out 30 min ago.
    expect(p.optimal).toBeGreaterThan(NOW);
    expect(p.earliest).toBeLessThanOrEqual(p.optimal);
    expect(p.latest).toBeGreaterThanOrEqual(p.optimal);
    expect(['HIGH', 'MEDIUM', 'LOW']).toContain(body.shelves[0].confidence);
  });

  it('is Premium-only when predictions are Premium, checked on the server', async () => {
    await seed();
    await expect(getAllPredictions(premiumOnly, req(), NOW)).rejects.toMatchObject({ status: 401 });
    await expect(getAllPredictions(premiumOnly, req(await sessionFor(1, false)), NOW)).rejects.toMatchObject({ status: 403, code: 'premium_required' });
    const ok = await getAllPredictions(premiumOnly, req(await sessionFor(2, true)), NOW);
    expect(ok.status).toBe(200);
  });

  it('shares one answer for 5 minutes, so heavy use stays cheap', async () => {
    await seed();
    const first = await (await getAllPredictions(open, req(), NOW)).text();
    await env.DB.prepare(`DELETE FROM shelf_stats`).run();
    expect(await (await getAllPredictions(open, req(), NOW + 4 * MIN)).text()).toBe(first);
    expect(await (await getAllPredictions(open, req(), NOW + 6 * MIN)).text()).not.toBe(first);
  });
});
