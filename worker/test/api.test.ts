import { env, exports } from 'cloudflare:workers';
import { assertNoPendingMocks, blockNetwork, mockFetchOnce } from './fetch-mock';
import { beforeAll, afterEach, describe, expect, it } from 'vitest';

const GOOD_KEY = 'AAAAbbbbCCCC1234';

beforeAll(() => {
  blockNetwork();
});
afterEach(() => assertNoPendingMocks());

function mockTorn(body: unknown) {
  mockFetchOnce('https://torn.test', '/v2/user/basic', 200, JSON.stringify(body));
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  exports.default.fetch(`https://api.test${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('public endpoints', () => {
  it('health', async () => {
    const res = await exports.default.fetch('https://api.test/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });

  it('JSON responses, including errors, tell browsers not to sniff the content type', async () => {
    const ok = await exports.default.fetch('https://api.test/api/health');
    expect(ok.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const missing = await exports.default.fetch('https://api.test/api/nope');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('config returns seeded destinations and items', async () => {
    const res = await exports.default.fetch('https://api.test/api/config');
    const data = await res.json<any>();
    expect(data.destinations).toHaveLength(11);
    expect(data.destinations.find((d: any) => d.id === 'jap').flightMinutes).toBe(213); // Torn's times since June 2026 (migration 0005)
    expect(data.items[0]).toMatchObject({ id: 'xanax', tornItemId: 206 });
    expect([...data.items[0].supportedCountries].sort()).toEqual(['can', 'jap', 'sou', 'uni']);
  });

  it('unknown route is 404 JSON', async () => {
    const res = await exports.default.fetch('https://api.test/api/nope');
    expect(res.status).toBe(404);
    expect((await res.json<any>()).error.code).toBe('not_found');
  });

  it('a browser on a wrong address gets the friendly 404 page (the script still gets JSON)', async () => {
    const res = await exports.default.fetch('https://api.test/', { headers: { Accept: 'text/html,application/xhtml+xml' } });
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(await res.text()).toContain('This page flew to Mexico');
    const api = await exports.default.fetch('https://api.test/api/nope', { headers: { Accept: 'application/json' } });
    expect((await api.json<any>()).error.code).toBe('not_found');
  });
});

describe('auth', () => {
  it('rejects malformed keys without calling Torn', async () => {
    const res = await post('/api/auth/validate', { apiKey: 'bad key!' });
    expect(res.status).toBe(400);
  });

  it('rejects non-JSON bodies', async () => {
    const res = await post('/api/auth/validate', '{nope');
    expect(res.status).toBe(400);
  });

  it('maps Torn "incorrect key" to 401', async () => {
    mockTorn({ error: { code: 2, error: 'Incorrect key' } });
    const res = await post('/api/auth/validate', { apiKey: GOOD_KEY });
    expect(res.status).toBe(401);
    expect((await res.json<any>()).error.code).toBe('invalid_key');
  });

  it('exchanges a valid key for a session, stores only hashes, and authenticates /api/user', async () => {
    mockTorn({ profile: { id: 1234567, name: 'Tester', level: 10, gender: 'Male', status: {} } });
    const res = await post('/api/auth/validate', { apiKey: GOOD_KEY });
    expect(res.status).toBe(200);
    const { token, user } = await res.json<any>();
    expect(user).toMatchObject({ tornUserId: 1234567 });

    // Neither the key nor the token appears in the database.
    const keys = await env.DB.prepare('SELECT key_hash FROM api_keys').all<{ key_hash: string }>();
    expect(keys.results.every((r) => r.key_hash !== GOOD_KEY && r.key_hash.length === 64)).toBe(true);
    const sess = await env.DB.prepare('SELECT token_hash FROM sessions').all<{ token_hash: string }>();
    expect(sess.results.some((r) => r.token_hash === token)).toBe(false);

    const me = await exports.default.fetch('https://api.test/api/user', { headers: { Authorization: `Bearer ${token}` } });
    expect(me.status).toBe(200);
    expect((await me.json<any>()).user.tornUserId).toBe(1234567);
  });

  it('sends no plan fields at all (Premium removed 2026-10-07; v0.25.x compatibility dropped 2026-11-10)', async () => {
    mockTorn({ profile: { id: 7654321, name: 'Anyone', level: 1, gender: 'Female', status: {} } });
    const signIn = await (await post('/api/auth/validate', { apiKey: 'ZZZZyyyyXXXX9876' })).json<any>();
    expect(signIn.user).toEqual({ tornUserId: 7654321, isAdmin: false });
    expect(signIn.payment).toBeUndefined();
    const me = await (await exports.default.fetch('https://api.test/api/user', { headers: { Authorization: `Bearer ${signIn.token}` } })).json<any>();
    expect(me).toEqual({ user: { tornUserId: 7654321, isAdmin: false } });
  });

  it('the old Free/Premium tester switch is gone', async () => {
    expect((await post('/api/tester/plan', { plan: 'free' })).status).toBe(404);
  });

  it('rejects missing, garbage, and expired tokens', async () => {
    expect((await exports.default.fetch('https://api.test/api/user')).status).toBe(401);
    const garbage = await exports.default.fetch('https://api.test/api/user', { headers: { Authorization: 'Bearer xxxxxxxxxxxxxxxxxxxxxxxxxxxx' } });
    expect(garbage.status).toBe(401);

    mockTorn({ profile: { id: 555, name: 'Old', level: 1, gender: 'Male', status: {} } });
    const { token } = await (await post('/api/auth/validate', { apiKey: 'OLDoldOLDold1234' })).json<any>();
    await env.DB.prepare('UPDATE sessions SET expires_at = 0').run();
    expect((await exports.default.fetch('https://api.test/api/user', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
  });
});
