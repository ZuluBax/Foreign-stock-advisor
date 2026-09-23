import { SELF, env, fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { isTester } from '../src/auth/sessions';
import { setTesterPlan } from '../src/routes/tester';
import { getItem } from '../src/routes/stock';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => fetchMock.assertNoPendingInterceptors());

async function signIn(tornId: number, key: string) {
  fetchMock.get('https://torn.test').intercept({ path: '/v2/user/basic' }).reply(200, JSON.stringify({ profile: { id: tornId, name: 'T', level: 1, gender: 'Male', status: {} } }));
  const res = await SELF.fetch('https://api.test/api/auth/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey: key }),
  });
  return (await res.json<any>()).token as string;
}

const testerEnv = { ...env, TESTER_TORN_IDS: '111, 222' } as any;

describe('isTester', () => {
  it('parses the comma-separated allow-list', () => {
    expect(isTester(testerEnv, 222)).toBe(true);
    expect(isTester(testerEnv, 333)).toBe(false);
    expect(isTester({ ...env, TESTER_TORN_IDS: undefined } as any, 111)).toBe(false);
  });
});

describe('tester plan switch', () => {
  const user = (tornUserId: number, userId: number) => ({ userId, tornUserId, subscriptionStatus: 'free' as const, subscriptionExpiresAt: null, isTester: isTester(testerEnv, tornUserId), isAdmin: false });

  it('refuses non-testers', async () => {
    await expect(setTesterPlan(testerEnv, user(999, 1), { plan: 'premium' })).rejects.toMatchObject({ status: 403 });
  });

  it('rejects anything but free/premium', async () => {
    await expect(setTesterPlan(testerEnv, user(111, 1), { plan: 'gold' })).rejects.toMatchObject({ status: 400 });
  });

  it('switches a tester to Premium and back, and /api/item follows it', async () => {
    await signIn(111, 'TESTtestTEST0111');
    const { id } = (await env.DB.prepare('SELECT id FROM users WHERE torn_user_id = 111').first<{ id: number }>())!;
    const u = user(111, id);

    const on = await (await setTesterPlan(testerEnv, u, { plan: 'premium' })).json<any>();
    expect(on.user.subscriptionStatus).toBe('premium');

    // Premium-gated item endpoint: with this user's token, no premiumRequired.
    const state = { countries: { jap: Date.now() }, shelves: { 'jap:206': [0, 1] }, names: { 206: 'Xanax' }, published: {}, snapshotSlot: 0, day: '', writes: 0, capped: false };
    await env.DB.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('yata', ?, 0)`).bind(JSON.stringify(state)).run();
    const token = await signIn(111, 'TESTtestTEST0111');
    const req = () => new Request('https://api.test/api/item?country=jap&item=206', { headers: { Authorization: `Bearer ${token}` } });
    const gated = { ...testerEnv, PREDICTION_ACCESS: 'premium' };
    expect((await (await getItem(gated, req(), new URL(req().url))).json<any>()).premiumRequired).toBe(false);

    const off = await (await setTesterPlan(testerEnv, u, { plan: 'free' })).json<any>();
    expect(off.user.subscriptionStatus).toBe('free');
    expect((await (await getItem(gated, req(), new URL(req().url))).json<any>()).premiumRequired).toBe(true);
  });

  it('the HTTP route needs a signed-in user', async () => {
    const res = await SELF.fetch('https://api.test/api/tester/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: 'premium' }),
    });
    expect(res.status).toBe(401);
  });
});
