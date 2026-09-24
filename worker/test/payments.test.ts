import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { checkPaymentsIfDue, loadPayments, parseXanaxPayment, premiumDays, paymentInfo } from '../src/collector/payments';
import { loadSubscription } from '../src/auth/sessions';

const DAY = 86_400_000;
const MIN = 60_000;
// Real wording from the owner's events (2026-09-23), raw with striptags=false.
const link = (id: number, name: string) => `<a href="https://www.torn.com/profiles.php?XID=${id}">${name}</a>`;
const one = (id = 3693337) => `You were sent some Xanax from ${link(id, 'MR_SPEAKER')}`;
const many = (n: string, id = 3693337) => `You were sent ${n}x Xanax from ${link(id, 'MR_SPEAKER')}`;

const on = { ...env, PAYMENTS_ENABLED: 'true', TORN_PAYMENT_KEY: 'LIMITEDkey000001', DAYS_PER_XANAX: '15' } as any;
const T0 = Date.UTC(2026, 8, 24, 12, 2);
const s = (t: number) => Math.floor(t / 1000);
const eventsFetcher = (events: { id: string; timestamp: number; event: string }[]) =>
  vi.fn(async () => new Response(JSON.stringify({ events, _metadata: { links: { prev: null, next: null } } }))) as unknown as typeof fetch;

async function premiumUntil(tornId: number, now: number) {
  const u = await env.DB.prepare('SELECT id FROM users WHERE torn_user_id = ?').bind(tornId).first<{ id: number }>();
  return u ? (await loadSubscription(env.DB, u.id, now)).subscriptionExpiresAt : null;
}

describe('parseXanaxPayment', () => {
  it('reads "some" as 1 and "2x" as 2, with the sender id', () => {
    expect(parseXanaxPayment(one())).toEqual({ qty: 1, senderId: 3693337 });
    expect(parseXanaxPayment(many('2'))).toEqual({ qty: 2, senderId: 3693337 });
    expect(parseXanaxPayment(many('1,000'))).toEqual({ qty: 1000, senderId: 3693337 });
  });

  it('ignores everything that is not a named Xanax gift', () => {
    expect(parseXanaxPayment(`${link(3600345, 'CatStevens')} gave $1,100,000 to you from ${link(53228, 'Null & Void')}`)).toBeNull();
    expect(parseXanaxPayment(`You were sent some Xanax Pack from ${link(1, 'x')}`)).toBeNull();
    expect(parseXanaxPayment('You were sent some Xanax from someone')).toBeNull(); // no id: anonymous
    expect(parseXanaxPayment(many('5000'))).toBeNull(); // above the sanity cap
    expect(parseXanaxPayment(`Someone said: You were sent 9x Xanax from ${link(1, 'x')}`)).toBeNull();
  });
});

describe('checkPaymentsIfDue', () => {
  it('does nothing while payments are off (safe to deploy first)', async () => {
    const f = eventsFetcher([]);
    expect(await checkPaymentsIfDue(env as any, T0, f)).toEqual({ skipped: 'payments off' });
    expect(await checkPaymentsIfDue({ ...on, TORN_PAYMENT_KEY: undefined }, T0, f)).toEqual({ skipped: 'payments off' });
    expect(f).not.toHaveBeenCalled();
  });

  it('credits 15 days per Xanax, stacks them, never twice, and never pays out history', async () => {
    // First run: an old gift from before payments were switched on is not credited.
    await checkPaymentsIfDue(on, T0, eventsFetcher([{ id: 'old1', timestamp: s(T0) - 3600, event: many('3', 111) }]));
    expect(await premiumUntil(111, T0)).toBeNull();

    const later = T0 + 5 * MIN;
    const evs = [
      { id: 'p1', timestamp: s(T0) + 60, event: one(222) },
      { id: 'p2', timestamp: s(T0) + 120, event: many('2', 222) },
    ];
    const f = eventsFetcher(evs);
    expect(await checkPaymentsIfDue(on, later, f)).toEqual({ credited: 2, error: null });
    // Key goes in a header, never the URL.
    const [url, init] = (f as any).mock.calls[0];
    expect(url).not.toContain('LIMITEDkey');
    expect(url).toContain('striptags=false');
    expect(init.headers.Authorization).toBe('ApiKey LIMITEDkey000001');
    expect(await premiumUntil(222, later)).toBe(later + 3 * 15 * DAY);

    // The same events again (overlapping window): nothing extra.
    expect(await checkPaymentsIfDue(on, later + 5 * MIN, eventsFetcher(evs))).toEqual({ credited: 0, error: null });
    expect(await premiumUntil(222, later)).toBe(later + 3 * 15 * DAY);
  });

  it('yearly deal: 20 Xanax in ONE send = 365 days; separate sends are not added together', async () => {
    await checkPaymentsIfDue(on, T0, eventsFetcher([]));
    const later = T0 + 5 * MIN;
    await checkPaymentsIfDue(on, later, eventsFetcher([
      { id: 'x20', timestamp: s(T0) + 60, event: many('20', 333) },
      { id: 'a10', timestamp: s(T0) + 60, event: many('10', 444) },
      { id: 'b10', timestamp: s(T0) + 120, event: many('10', 444) },
    ]));
    expect(await premiumUntil(333, later)).toBe(later + 365 * DAY);
    expect(await premiumUntil(444, later)).toBe(later + 300 * DAY); // 2 x (10 x 15)
  });

  it('premiumDays: full years first, the rest at 15 days each; XANAX_PER_YEAR=0 turns the deal off', () => {
    expect([1, 19, 20, 25, 40, 41].map((q) => premiumDays(on, q))).toEqual([15, 285, 365, 440, 730, 745]);
    expect(premiumDays({ ...on, XANAX_PER_YEAR: '0' }, 20)).toBe(300);
    expect(premiumDays({ ...on, XANAX_PER_YEAR: 'nonsense' }, 20)).toBe(365); // bad config falls back to 20
    expect(paymentInfo({ ...on, PAYMENT_RECIPIENT_ID: '3954550' })).toMatchObject({ daysPerXanax: 15, xanaxPerYear: 20 });
  });

  it('keeps anonymous Xanax for the admin page, and keeps the cursor when Torn errors', async () => {
    await checkPaymentsIfDue(on, T0, eventsFetcher([]));
    await checkPaymentsIfDue(on, T0 + 5 * MIN, eventsFetcher([{ id: 'anon', timestamp: s(T0) + 30, event: 'You were sent some Xanax from someone' }]));
    let p = (await loadPayments(env.DB))!;
    expect(p.unmatched.map((u) => u.id)).toEqual(['anon']);
    const cursor = p.cursor;

    await checkPaymentsIfDue(on, T0 + 10 * MIN, (vi.fn(async () => new Response(JSON.stringify({ error: { code: 2, error: 'Incorrect key' } }))) as unknown as typeof fetch));
    p = (await loadPayments(env.DB))!;
    expect(p.error).toMatch(/Incorrect key/);
    expect(p.cursor).toBe(cursor);
  });

  it('checks at most every 5 minutes', async () => {
    const f = eventsFetcher([]);
    await checkPaymentsIfDue(on, T0, f);
    await checkPaymentsIfDue(on, T0 + 2 * MIN, f);
    expect(f).toHaveBeenCalledTimes(1);
  });
});
