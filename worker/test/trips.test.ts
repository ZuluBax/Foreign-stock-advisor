import { env, exports } from 'cloudflare:workers';
import { assertNoPendingMocks, blockNetwork, mockFetchOnce } from './fetch-mock';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

beforeAll(() => {
  blockNetwork();
});
afterEach(() => assertNoPendingMocks());

async function signIn(tornId: number, key: string) {
  mockFetchOnce('https://torn.test', '/v2/user/basic', 200, JSON.stringify({ profile: { id: tornId, name: 'T', level: 1, gender: 'Male', status: {} } }));
  const res = await exports.default.fetch('https://api.test/api/auth/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey: key }),
  });
  return (await res.json<any>()).token as string;
}

const post = (token: string | null, body: unknown) =>
  exports.default.fetch('https://api.test/api/trips', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

const MIN = 60_000;
const report = (over: Record<string, unknown> = {}) => {
  const now = Date.now();
  return { country: 'jap', method: 'airstrip', departedAt: now - 150 * MIN, arrivalAt: now - 1 * MIN, seenAt: now, items: [[206, 0, 724000], [197, 12, 5000]], ...over };
};

describe('POST /api/trips', () => {
  it('saves a signed-in player\'s landing, once', async () => {
    const token = await signIn(5001, 'TRIPkeyTRIPkey01');
    const body = report({ seenAt: Date.now() - 10 * MIN });
    const first = await post(token, body);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });
    // A retry of the same landing (network blip) is accepted but not stored twice.
    expect(await (await post(token, { ...body, seenAt: body.seenAt + 5 * MIN })).json()).toEqual({ ok: true, duplicate: true });
    const rows = await env.DB.prepare(`SELECT country, method, arrival_at, items_json FROM trip_reports`).all<any>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({ country: 'jap', method: 'airstrip', arrival_at: body.arrivalAt });
    expect(JSON.parse(rows.results[0].items_json)).toEqual([[206, 0, 724000], [197, 12, 5000]]);
  });

  it('needs a sign-in', async () => {
    expect((await post(null, report())).status).toBe(401);
  });

  it('rejects bad fields', async () => {
    const token = await signIn(5002, 'TRIPkeyTRIPkey02');
    const now = Date.now();
    for (const bad of [
      { country: 'xyz' },
      { method: 'rocket' },
      { seenAt: now - 7 * 3_600_000 }, // too old
      { departedAt: now, arrivalAt: now - MIN }, // lands before it leaves
      { items: [] },
      { items: [[206, -1, 5]] },
      { items: [[206, 1]] },
      { items: Array.from({ length: 61 }, (_, i) => [i + 1, 1, 1]) },
    ]) {
      const res = await post(token, report(bad));
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM trip_reports`).first<{ n: number }>())!.n).toBe(0);
  });

  it('accepts a landing whose flight wasn\'t seen (no times)', async () => {
    const token = await signIn(5003, 'TRIPkeyTRIPkey03');
    expect((await post(token, report({ method: null, departedAt: null, arrivalAt: null }))).status).toBe(200);
  });

  it('caps reports per player per day', async () => {
    const token = await signIn(5004, 'TRIPkeyTRIPkey04');
    const now = Date.now();
    const user = await env.DB.prepare(`SELECT id FROM users WHERE torn_user_id = 5004`).first<{ id: number }>();
    // 60 earlier landings in other countries/times today.
    await env.DB.batch(Array.from({ length: 60 }, (_, i) =>
      env.DB.prepare(`INSERT INTO trip_reports (user_id, country, seen_at, items_json, created_at) VALUES (?, 'mex', ?, '[]', ?)`).bind(user!.id, now - (i + 31) * MIN, now)));
    expect((await post(token, report())).status).toBe(429);
  });
});

describe('expired sign-in clean-up', () => {
  it('deletes sessions past their expiry and keeps live ones', async () => {
    const { deleteExpiredSessions } = await import('../src/collector/retention');
    await signIn(5200, 'SESSkeySESSkey10');
    const user = await env.DB.prepare(`SELECT id FROM users WHERE torn_user_id = 5200`).first<{ id: number }>();
    const now = Date.UTC(2026, 11, 9, 3, 11);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_used_at) VALUES ('old', ?, 0, ?, 0)`).bind(user!.id, now - 1),
      env.DB.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_used_at) VALUES ('live', ?, 0, ?, 0)`).bind(user!.id, now + 1),
    ]);
    expect(await deleteExpiredSessions(env as any, now)).toBe(1);
    const left = await env.DB.prepare(`SELECT token_hash FROM sessions WHERE token_hash IN ('old', 'live')`).all<{ token_hash: string }>();
    expect(left.results.map((r) => r.token_hash)).toEqual(['live']);
  });
});

describe('inactive player clean-up (30 days after last use)', () => {
  const DAY = 86_400_000;
  it('deletes a player unused for 30+ days with everything linked to them, and keeps active players', async () => {
    const { deleteInactiveUsers } = await import('../src/collector/retention');
    await signIn(5300, 'GONEkeyGONEkey10');
    await signIn(5301, 'HEREkeyHEREkey10');
    const now = Date.UTC(2026, 11, 9, 3, 11);
    const id = async (torn: number) => (await env.DB.prepare(`SELECT id FROM users WHERE torn_user_id = ?`).bind(torn).first<{ id: number }>())!.id;
    const gone = await id(5300);
    const here = await id(5301);
    await env.DB.batch([
      env.DB.prepare(`UPDATE users SET last_seen_at = ? WHERE id = ?`).bind(now - 31 * DAY, gone),
      env.DB.prepare(`UPDATE sessions SET expires_at = ? WHERE user_id = ?`).bind(now - DAY, gone),
      env.DB.prepare(`UPDATE users SET last_seen_at = ? WHERE id = ?`).bind(now - 29 * DAY, here),
      env.DB.prepare(`INSERT INTO trip_reports (user_id, country, seen_at, items_json, created_at) VALUES (?, 'jap', ?, '[]', ?)`).bind(gone, now - 31 * DAY, now - 31 * DAY),
    ]);
    expect(await deleteInactiveUsers(env as any, now)).toBe(1);
    const count = async (sql: string, user: number) => (await env.DB.prepare(sql).bind(user).first<{ n: number }>())!.n;
    for (const table of ['users WHERE id', 'api_keys WHERE user_id', 'sessions WHERE user_id', 'trip_reports WHERE user_id']) {
      expect(await count(`SELECT COUNT(*) AS n FROM ${table} = ?`, gone)).toBe(0);
    }
    expect(await count(`SELECT COUNT(*) AS n FROM users WHERE id = ?`, here)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ?`, here)).toBe(1);
  });

  it('keeps a player whose sign-in is still valid even if last-seen is old', async () => {
    const { deleteInactiveUsers } = await import('../src/collector/retention');
    await signIn(5302, 'LIVEkeyLIVEkey10');
    const now = Date.now();
    await env.DB.prepare(`UPDATE users SET last_seen_at = ? WHERE torn_user_id = 5302`).bind(now - 40 * DAY).run();
    expect(await deleteInactiveUsers(env as any, now)).toBe(0);
  });

  it('the player can sign in again afterwards', async () => {
    const { deleteInactiveUsers } = await import('../src/collector/retention');
    await signIn(5303, 'BACKkeyBACKkey10');
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(`UPDATE users SET last_seen_at = ? WHERE torn_user_id = 5303`).bind(now - 31 * DAY),
      env.DB.prepare(`UPDATE sessions SET expires_at = ? WHERE user_id = (SELECT id FROM users WHERE torn_user_id = 5303)`).bind(now - DAY),
    ]);
    expect(await deleteInactiveUsers(env as any, now)).toBe(1);
    expect(await signIn(5303, 'BACKkeyBACKkey10')).toBeTypeOf('string');
  });
});

describe('old Premium data removed (migration 0010)', () => {
  it('the subscriptions table is gone', async () => {
    const t = await env.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'subscriptions'`).first();
    expect(t).toBeNull();
  });
});

describe('trip report retention (28 days)', () => {
  it('deletes reports older than 28 days and keeps newer ones', async () => {
    const { deleteOldTripReports } = await import('../src/collector/retention');
    await signIn(5100, 'TRIPkeyTRIPkey10');
    const user = await env.DB.prepare(`SELECT id FROM users WHERE torn_user_id = 5100`).first<{ id: number }>();
    const now = Date.UTC(2026, 9, 30, 3, 11);
    const DAY = 86_400_000;
    await env.DB.batch([29, 28.5, 27, 1].map((days) =>
      env.DB.prepare(`INSERT INTO trip_reports (user_id, country, seen_at, items_json, created_at) VALUES (?, 'jap', ?, '[]', ?)`).bind(user!.id, now - days * DAY, now - days * DAY)));
    expect(await deleteOldTripReports(env as any, now)).toBe(2);
    const left = await env.DB.prepare(`SELECT created_at FROM trip_reports ORDER BY created_at`).all<{ created_at: number }>();
    expect(left.results.map((r) => (now - r.created_at) / DAY)).toEqual([27, 1]);
  });

  it('runs once a day at 03:11 UTC only', async () => {
    const { retentionDue } = await import('../src/collector/retention');
    expect(retentionDue(Date.UTC(2026, 8, 26, 3, 11, 30))).toBe(true);
    expect(retentionDue(Date.UTC(2026, 8, 26, 3, 12))).toBe(false);
    expect(retentionDue(Date.UTC(2026, 8, 26, 15, 11))).toBe(false);
  });
});
