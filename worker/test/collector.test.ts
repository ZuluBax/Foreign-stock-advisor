import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { collectFeeds, parseFeed } from '../src/collector/feeds';

const S = 1_790_150_000; // feed timestamps are seconds

function feed(update: number, xanaxQty: number, nextRestock: string | null = null, extra: object[] = []) {
  return {
    stocks: {
      jap: { update, stocks: [{ id: 206, name: 'Xanax', quantity: xanaxQty, cost: 830000, nextRestock }, { id: 8, name: 'Axe', quantity: 5, cost: 4200 }, ...extra] },
    },
  };
}

function fetcherFor(yata: unknown, prom: unknown): typeof fetch {
  return (async (url: string) =>
    new Response(JSON.stringify(String(url).includes('yata') ? yata : prom), { status: 200 })) as unknown as typeof fetch;
}

const runs = () =>
  env.DB.prepare(`SELECT provider, qty, first_seen_at, prev_last_seen_at FROM feed_runs WHERE torn_item_id = 206 AND provider = 'yata' ORDER BY id`).all<any>();

describe('parseFeed', () => {
  it('drops bad rows and future timestamps instead of inventing data', () => {
    const now = S * 1000;
    const out = parseFeed(
      {
        stocks: {
          jap: { update: S, stocks: [{ id: 206, quantity: 3, cost: 1 }, { id: 'x', quantity: 1 }, { id: 1, quantity: -1 }] },
          uni: { update: S + 3600, stocks: [{ id: 206, quantity: 1, cost: 1 }] },
          'bad key': { update: S, stocks: [] },
        },
      },
      now,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.items).toHaveLength(1);
  });

  it('throws on a feed with the wrong shape', () => {
    expect(() => parseFeed({ nope: 1 }, Date.now())).toThrow();
  });
});

describe('collectFeeds', () => {
  const now = (S + 600) * 1000;

  it('records only changes and pins the last sighting of the old value', async () => {
    const prom = feed(S, 0, '2026-09-23T10:00:00.000Z');
    await collectFeeds(env, now, fetcherFor(feed(S, 0), prom));
    await collectFeeds(env, now, fetcherFor(feed(S + 60, 0), prom)); // same value, new report
    await collectFeeds(env, now, fetcherFor(feed(S + 60, 0), prom)); // no new report at all
    await collectFeeds(env, now, fetcherFor(feed(S + 120, 250), prom)); // restock

    const r = (await runs()).results;
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ qty: 0, first_seen_at: S * 1000, prev_last_seen_at: null });
    // The empty shelf was last seen at S+60, which is exactly what restock timing needs.
    expect(r[1]).toMatchObject({ qty: 250, first_seen_at: (S + 120) * 1000, prev_last_seen_at: (S + 60) * 1000 });

    // Every item is recorded by default, not just drugs/flowers/plushies.
    const axe = await env.DB.prepare(`SELECT COUNT(*) AS n FROM feed_runs WHERE torn_item_id = 8 AND provider = 'yata'`).first<{ n: number }>();
    expect(axe!.n).toBe(1);

    // Prometheus repeated the same prediction 4 times; it's stored once.
    const pubs = await env.DB.prepare(`SELECT COUNT(*) AS n FROM published_predictions WHERE source = 'prometheus'`).first<{ n: number }>();
    expect(pubs!.n).toBe(1);
  });

  it('can be limited to drugs/flowers/plushies', async () => {
    await collectFeeds({ ...env, RECORD_ALL_ITEMS: 'false' } as any, now, fetcherFor(feed(S, 0), feed(S, 0)));
    const axe = await env.DB.prepare('SELECT COUNT(*) AS n FROM feed_runs WHERE torn_item_id = 8').first<{ n: number }>();
    const xan = await env.DB.prepare('SELECT COUNT(*) AS n FROM feed_runs WHERE torn_item_id = 206').first<{ n: number }>();
    expect(axe!.n).toBe(0);
    expect(xan!.n).toBe(2);
  });

  it('keeps going when one feed is down', async () => {
    const fetcher = (async (url: string) =>
      String(url).includes('yata') ? new Response('oops', { status: 503 }) : new Response(JSON.stringify(feed(S + 300, 7)))) as unknown as typeof fetch;
    const summary = await collectFeeds(env, now, fetcher);
    expect(summary.yata!.error).toMatch(/503/);
    expect(summary.prometheus!.error).toBeUndefined();
  });
});
