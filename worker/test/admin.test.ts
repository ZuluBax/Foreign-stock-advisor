import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { getAdminSummary, isAdmin } from '../src/routes/admin';

const adminEnv = { ...env, ADMIN_TORN_IDS: '42' } as any;
const user = (tornUserId: number) => ({ userId: 1, tornUserId, subscriptionStatus: 'free' as const, subscriptionExpiresAt: null, isTester: false, isAdmin: isAdmin(adminEnv, tornUserId) });

describe('admin summary', () => {
  it('is admins only', async () => {
    expect(isAdmin(adminEnv, 42)).toBe(true);
    await expect(getAdminSummary(adminEnv, user(7))).rejects.toMatchObject({ status: 403 });
  });

  it('reports users, recorder, data depth and accuracy', async () => {
    const now = Date.now();
    await env.DB.prepare(`INSERT INTO users (torn_user_id, created_at, last_seen_at) VALUES (42, ?1, ?1), (43, ?1, ?1)`).bind(now).run();
    await env.DB.prepare(`INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES ('jap', 206, ?, 0)`)
      .bind(JSON.stringify([[now - 1000, 3_600_000], [now - 500, 3_600_000]])).run();
    for (const err of [60, -120, 400]) {
      await env.DB.prepare(
        `INSERT INTO prediction_log (country, torn_item_id, model, made_at, empty_since, optimal_at, earliest_at, latest_at, sample_size, outcome, actual_at, error_s, resolved_at)
         VALUES ('jap', 206, 'empty-conditional', 0, 0, 0, 0, 0, 5, 'scored', 0, ?, 0)`,
      ).bind(err).run();
    }
    const body = await (await getAdminSummary(adminEnv, user(42), now)).json<any>();
    expect(body.users).toMatchObject({ total: 2, premium: 0, free: 2 });
    expect(body.data.restocksToday).toBe(2);
    expect(body.data.shelvesWithHistory).toEqual({ atLeast1: 1, atLeast5: 0, atLeast20: 0 });
    const acc = body.accuracy.find((a: any) => a.model === 'empty-conditional');
    expect(acc).toMatchObject({ scored: 3, within2m: 2 / 3, within5m: 2 / 3, within10m: 1 });
    expect(body.xanaxAccuracy[0]).toMatchObject({ country: 'jap', scored: 3 });
    expect(body.predictions).toEqual({ scored: 3 });
    expect(body.sightings).toEqual({ total: 0, used: 0, unused: 0, newestUnused: [] });
  });

  it('lists unused restock sightings, newest first, with why each was not used', async () => {
    const now = Date.UTC(2026, 8, 29, 12, 0);
    const MIN = 60_000;
    await env.DB.prepare(`INSERT INTO users (id, torn_user_id, created_at, last_seen_at) VALUES (5, 555, 0, 0)`).run();
    await env.DB.prepare(`INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES ('jap', 206, ?, 0)`)
      .bind(JSON.stringify([[now - 120 * MIN, 3_600_000]])).run();
    const add = (emptyAt: number, stockedAt: number, used = 0) =>
      env.DB.prepare(`INSERT INTO restock_sightings (user_id, country, torn_item_id, empty_at, stocked_at, qty, used, created_at) VALUES (5, 'jap', 206, ?, ?, 900, ?, ?)`)
        .bind(emptyAt, stockedAt, used, stockedAt).run();
    await add(now - 125 * MIN, now - 124.9 * MIN, 1); // used: not listed
    await add(now - 116 * MIN, now - 115.9 * MIN); // 4 min from the recorded restock
    await add(now - 60 * MIN, now - 59.9 * MIN); // nothing recorded near it: missed restock?
    await add(now - 5 * MIN, now - 4.9 * MIN); // too young to judge
    const body = await (await getAdminSummary(adminEnv, user(42), now)).json<any>();
    expect(body.sightings).toMatchObject({ total: 4, used: 1, unused: 3 });
    expect(body.sightings.newestUnused.map((s: any) => s.verdict.kind)).toEqual(['waiting', 'no-feed-restock', 'near-feed']);
    expect(body.sightings.newestUnused[1]).toMatchObject({ country: 'jap', itemId: 206, qty: 900, tornUserId: 555, verdict: { kind: 'no-feed-restock' } });
    expect(body.sightings.newestUnused[1].verdict.nearestMin).toBeCloseTo(60, 0);
    expect(body.sightings.newestUnused[2].verdict.offMin).toBeCloseTo(4, 0);
  });
});
