import { env, exports } from 'cloudflare:workers';
import { assertNoPendingMocks, blockNetwork, mockFetchOnce } from './fetch-mock';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { collectFeeds } from '../src/collector/feeds';
import { deleteOldTripReports } from '../src/collector/retention';
import { classifySighting, matchSighting, sightingRestockAt, type RecentSighting } from '../src/collector/sightings';

const MIN = 60_000;
const SEC = 1_000;

beforeAll(() => {
  blockNetwork();
});
afterEach(() => assertNoPendingMocks());

describe('matchSighting (owner rule: only when the feed saw the same restock)', () => {
  // Feed: still 0 at minute 10, stocked at minute 12 -> it would record minute 11.
  const prevUpdate = 10 * MIN;
  const feedT = 12 * MIN;
  const s = (emptyAt: number, stockedAt: number, over: Partial<RecentSighting> = {}): RecentSighting => ({ id: 1, country: 'jap', itemId: 206, emptyAt, stockedAt, ...over });

  it('uses a tight sighting inside the feed bracket, at the middle of its own bracket', () => {
    const seen = matchSighting([s(10 * MIN + 30 * SEC, 10 * MIN + 45 * SEC)], 'jap', 206, prevUpdate, feedT)!;
    expect(sightingRestockAt(seen)).toBe(10 * MIN + 37.5 * SEC);
  });

  it('allows for the feed running a little behind the page', () => {
    expect(matchSighting([s(8 * MIN, 8 * MIN + 20 * SEC)], 'jap', 206, prevUpdate, feedT)).not.toBeNull();
  });

  it('ignores sightings far from the feed restock, of another shelf, or no tighter than the feed', () => {
    expect(matchSighting([s(40 * MIN, 40 * MIN + 10 * SEC)], 'jap', 206, prevUpdate, feedT)).toBeNull(); // a restock the feed never saw
    expect(matchSighting([s(10.5 * MIN, 10.6 * MIN, { itemId: 197 })], 'jap', 206, prevUpdate, feedT)).toBeNull();
    expect(matchSighting([s(10.5 * MIN, 10.6 * MIN, { country: 'uni' })], 'jap', 206, prevUpdate, feedT)).toBeNull();
    expect(matchSighting([s(9 * MIN, 12 * MIN)], 'jap', 206, prevUpdate, feedT)).toBeNull(); // 3 min wide vs the feed's 2
  });

  it('picks the tightest of several players', () => {
    const list = [s(10 * MIN, 11 * MIN, { id: 1 }), s(10.5 * MIN, 10.6 * MIN, { id: 2 })];
    expect(matchSighting(list, 'jap', 206, prevUpdate, feedT)!.id).toBe(2);
  });
});

describe('classifySighting (admin review of unused sightings)', () => {
  const now = 1_000 * MIN;
  it('waits while young, then says too wide / near a feed restock / no feed restock nearby', () => {
    expect(classifySighting({ emptyAt: now - 10 * MIN, stockedAt: now - 9.9 * MIN }, [], now)).toEqual({ kind: 'waiting' });
    expect(classifySighting({ emptyAt: now - 60 * MIN, stockedAt: now - 50 * MIN }, [], now)).toEqual({ kind: 'too-wide' });
    const s = { emptyAt: now - 60 * MIN - 5 * SEC, stockedAt: now - 60 * MIN + 5 * SEC }; // middle: now - 60 min
    expect(classifySighting(s, [now - 200 * MIN, now - 66 * MIN], now)).toEqual({ kind: 'near-feed', offMin: 6 });
    expect(classifySighting(s, [now - 200 * MIN], now)).toEqual({ kind: 'no-feed-restock', nearestMin: 140 });
    expect(classifySighting(s, [], now)).toEqual({ kind: 'no-feed-restock', nearestMin: null });
  });
});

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
  exports.default.fetch('https://api.test/api/sightings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

describe('POST /api/sightings', () => {
  const sighting = (over: Record<string, unknown> = {}) => {
    const now = Date.now();
    return { country: 'jap', itemId: 206, emptyAt: now - 30 * SEC, stockedAt: now - 15 * SEC, qty: 1659, ...over };
  };

  it("saves a signed-in player's sighting, once", async () => {
    const token = await signIn(6001, 'SIGHTkeySIGHT001');
    const body = sighting();
    expect(await (await post(token, body)).json()).toEqual({ ok: true });
    expect(await (await post(token, body)).json()).toEqual({ ok: true, duplicate: true }); // retry after a blip
    const rows = await env.DB.prepare('SELECT country, torn_item_id, empty_at, stocked_at, qty, used FROM restock_sightings').all<any>();
    expect(rows.results).toEqual([{ country: 'jap', torn_item_id: 206, empty_at: body.emptyAt, stocked_at: body.stockedAt, qty: 1659, used: 0 }]);
  });

  it('needs sign-in', async () => {
    expect((await post(null, sighting())).status).toBe(401);
  });

  it('refuses nonsense: unknown country, old or future times, a backwards or huge bracket, bad qty', async () => {
    const token = await signIn(6002, 'SIGHTkeySIGHT002');
    const now = Date.now();
    for (const over of [
      { country: 'mars' },
      { itemId: 0 },
      { stockedAt: now - 60 * MIN, emptyAt: now - 61 * MIN },
      { stockedAt: now + 10 * MIN },
      { emptyAt: now },
      { emptyAt: now - 30 * MIN },
      { qty: 0 },
      { qty: 1.5 },
    ]) {
      const res = await post(token, sighting(over));
      expect(res.status, JSON.stringify(over)).toBe(400);
    }
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM restock_sightings').first<{ n: number }>())!.n).toBe(0);
  });
});

describe('recorder uses a matching sighting for the restock time', () => {
  const BASE = Math.floor(Date.UTC(2026, 8, 23, 12, 0) / (15 * MIN)) * 15 * MIN;
  const at = (m: number) => BASE + m * MIN;
  const yataFeed = (m: number, qty: number) => ({ stocks: { jap: { update: Math.floor(at(m) / 1000), stocks: [{ id: 206, name: 'Xanax', quantity: qty, cost: 830000 }] } } });
  const run = (m: number, qty: number) =>
    collectFeeds(env as any, at(m), (async (url: string) => new Response(JSON.stringify(String(url).includes('yata') ? yataFeed(m, qty) : { stocks: {} }))) as unknown as typeof fetch);
  const history = () =>
    env.DB.prepare(`SELECT restocks_json FROM shelf_stats WHERE country = 'jap' AND torn_item_id = 206`).first<{ restocks_json: string }>().then((r) => JSON.parse(r!.restocks_json));

  async function addSighting(emptyAt: number, stockedAt: number) {
    await env.DB.prepare('INSERT OR IGNORE INTO users (id, torn_user_id, created_at, last_seen_at) VALUES (77, 7777, 0, 0)').run();
    await env.DB.prepare('INSERT INTO restock_sightings (user_id, country, torn_item_id, empty_at, stocked_at, qty, created_at) VALUES (77, ?, 206, ?, ?, 1659, ?)')
      .bind('jap', emptyAt, stockedAt, stockedAt).run();
  }

  it('records the restock at the player-seen time and marks the sighting used', async () => {
    await run(-2, 100);
    await run(-1, 0); // sold out
    await run(60, 0);
    await addSighting(at(60) + 40 * SEC, at(60) + 50 * SEC); // seen on the page between 60:40 and 60:50
    await run(62, 1659); // feed: somewhere between 60 and 62 -> would be 61
    expect((await history()).at(-1)[0]).toBe(at(60) + 45 * SEC);
    expect((await env.DB.prepare('SELECT used FROM restock_sightings').first<{ used: number }>())!.used).toBe(1);
  });

  it("keeps the feed's time when no sighting agrees, and leaves the odd sighting for review", async () => {
    await run(-2, 100);
    await run(-1, 0);
    await run(60, 0);
    await addSighting(at(30), at(30) + 10 * SEC); // a "restock" the feed never saw
    await run(62, 1659);
    expect((await history()).at(-1)[0]).toBe(at(61));
    expect((await env.DB.prepare('SELECT used FROM restock_sightings').first<{ used: number }>())!.used).toBe(0);
  });

  it('retention deletes sightings older than 28 days along with trip reports', async () => {
    const now = Date.UTC(2026, 9, 30);
    await env.DB.prepare('INSERT OR IGNORE INTO users (id, torn_user_id, created_at, last_seen_at) VALUES (77, 7777, 0, 0)').run();
    await env.DB.prepare('INSERT INTO restock_sightings (user_id, country, torn_item_id, empty_at, stocked_at, qty, created_at) VALUES (77, ?, 206, 1, 2, 5, ?), (77, ?, 206, 1, 2, 5, ?)')
      .bind('jap', now - 29 * 86_400_000, 'jap', now - 1 * 86_400_000).run();
    expect(await deleteOldTripReports(env as any, now)).toBe(1);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM restock_sightings').first<{ n: number }>())!.n).toBe(1);
  });
});
