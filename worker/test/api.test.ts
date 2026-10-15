import { SELF, env, fetchMock } from 'cloudflare:test';
import { beforeAll, afterEach, describe, expect, it } from 'vitest';

const GOOD_KEY = 'AAAAbbbbCCCC1234';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => fetchMock.assertNoPendingInterceptors());

function mockTorn(body: unknown) {
  fetchMock.get('https://torn.test').intercept({ path: '/v2/user/basic' }).reply(200, JSON.stringify(body));
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  SELF.fetch(`https://api.test${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('public endpoints', () => {
  it('health', async () => {
    const res = await SELF.fetch('https://api.test/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });

  it('config returns seeded destinations and items', async () => {
    const res = await SELF.fetch('https://api.test/api/config');
    const data = await res.json<any>();
    expect(data.destinations).toHaveLength(11);
    expect(data.destinations.find((d: any) => d.id === 'jap').flightMinutes).toBe(213); // Torn's times since June 2026 (migration 0005)
    expect(data.items[0]).toMatchObject({ id: 'xanax', tornItemId: 206 });
    expect([...data.items[0].supportedCountries].sort()).toEqual(['can', 'jap', 'sou', 'uni']);
  });

  it('unknown route is 404 JSON', async () => {
    const res = await SELF.fetch('https://api.test/api/nope');
    expect(res.status).toBe(404);
    expect((await res.json<any>()).error.code).toBe('not_found');
  });

  it('a browser on a wrong address gets the friendly 404 page (the script still gets JSON)', async () => {
    const res = await SELF.fetch('https://api.test/', { headers: { Accept: 'text/html,application/xhtml+xml' } });
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(await res.text()).toContain('This page flew to Mexico');
    const api = await SELF.fetch('https://api.test/api/nope', { headers: { Accept: 'application/json' } });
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

    const me = await SELF.fetch('https://api.test/api/user', { headers: { Authorization: `Bearer ${token}` } });
    expect(me.status).toBe(200);
    expect((await me.json<any>()).user.tornUserId).toBe(1234567);
  });

  it('tells older userscripts (v0.25.x) every player has full access, with no end date and no payment box', async () => {
    mockTorn({ profile: { id: 7654321, name: 'Anyone', level: 1, gender: 'Female', status: {} } });
    const signIn = await (await post('/api/auth/validate', { apiKey: 'ZZZZyyyyXXXX9876' })).json<any>();
    expect(signIn.user).toMatchObject({ subscriptionStatus: 'premium', subscriptionExpiresAt: null, promo: false });
    expect(signIn.payment).toBeUndefined();
    const me = await (await SELF.fetch('https://api.test/api/user', { headers: { Authorization: `Bearer ${signIn.token}` } })).json<any>();
    expect(me.user).toMatchObject({ subscriptionStatus: 'premium', subscriptionExpiresAt: null, promo: false, isAdmin: false });
    expect(me.payment).toBeUndefined();
  });

  it('the old Free/Premium tester switch is gone', async () => {
    expect((await post('/api/tester/plan', { plan: 'free' })).status).toBe(404);
  });

  it('rejects missing, garbage, and expired tokens', async () => {
    expect((await SELF.fetch('https://api.test/api/user')).status).toBe(401);
    const garbage = await SELF.fetch('https://api.test/api/user', { headers: { Authorization: 'Bearer xxxxxxxxxxxxxxxxxxxxxxxxxxxx' } });
    expect(garbage.status).toBe(401);

    mockTorn({ profile: { id: 555, name: 'Old', level: 1, gender: 'Male', status: {} } });
    const { token } = await (await post('/api/auth/validate', { apiKey: 'OLDoldOLDold1234' })).json<any>();
    await env.DB.prepare('UPDATE sessions SET expires_at = 0').run();
    expect((await SELF.fetch('https://api.test/api/user', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
  });
});
