import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { collectFeeds, parseFeed, SNAPSHOT_OFFSET_MS, PREDICT_OFFSET_MS } from '../src/collector/feeds';

const S = 1_790_150_000; // feed timestamps are seconds
const MIN = 60_000;

function feed(update: number, xanaxQty: number, nextRestock: string | null = null, xanaxPrice = 830000) {
  return {
    stocks: {
      jap: {
        update,
        stocks: [
          { id: 206, name: 'Xanax', quantity: xanaxQty, cost: xanaxPrice, nextRestock },
          { id: 8, name: 'Axe', quantity: 5, cost: 4200 },
        ],
      },
    },
  };
}

function fetcherFor(yata: unknown, prom: unknown = { stocks: {} }): typeof fetch {
  return (async (url: string) =>
    new Response(JSON.stringify(String(url).includes('yata') ? yata : prom), { status: 200 })) as unknown as typeof fetch;
}

const rows = (item = 206, provider = 'yata') =>
  env.DB.prepare(`SELECT qty, price, first_seen_at, prev_last_seen_at, kind FROM feed_runs WHERE torn_item_id = ? AND provider = ? ORDER BY id`)
    .bind(item, provider)
    .all<any>()
    .then((r) => r.results);

// Timestamps chosen so all calls fall in one 30-min snapshot slot unless stated.
const base = Math.floor((S * 1000) / (30 * MIN)) * 30 * MIN + 60_000;
const at = (m: number) => base + m * MIN;
const sec = (m: number) => Math.floor(at(m) / 1000);

describe('parseFeed', () => {
  it('drops bad rows and future timestamps instead of inventing data', () => {
    const out = parseFeed(
      {
        stocks: {
          jap: { update: S, stocks: [{ id: 206, quantity: 3, cost: 1 }, { id: 'x', quantity: 1 }, { id: 1, quantity: -1 }] },
          uni: { update: S + 3600, stocks: [{ id: 206, quantity: 1, cost: 1 }] },
          'bad key': { update: S, stocks: [] },
        },
      },
      S * 1000,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.items).toHaveLength(1);
  });

  it('throws on a feed with the wrong shape', () => {
    expect(() => parseFeed({ nope: 1 }, Date.now())).toThrow();
  });
});

describe('collectFeeds — lean mode (default)', () => {
  it('writes only empty<->stocked changes, and pins when the empty shelf was last seen', async () => {
    await collectFeeds(env, at(0), fetcherFor(feed(sec(0), 0)));
    await collectFeeds(env, at(1), fetcherFor(feed(sec(1), 0))); // still empty
    await collectFeeds(env, at(2), fetcherFor(feed(sec(1), 0))); // no new report
    await collectFeeds(env, at(3), fetcherFor(feed(sec(3), 250))); // restock
    await collectFeeds(env, at(4), fetcherFor(feed(sec(4), 180, null, 831000))); // sales + price move: not written in lean

    const r = await rows();
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ qty: 0, kind: 'change', prev_last_seen_at: null });
    expect(r[1]).toMatchObject({ qty: 250, kind: 'change', first_seen_at: sec(3) * 1000, prev_last_seen_at: sec(1) * 1000 });
  });

  it('takes a full snapshot of every shelf each 30-minute slot', async () => {
    await collectFeeds(env, at(0), fetcherFor(feed(sec(0), 100)));
    await collectFeeds(env, at(31), fetcherFor(feed(sec(31), 90, null, 835000)));
    const r = await rows();
    expect(r.map((x: any) => x.kind)).toEqual(['change', 'snapshot']);
    expect(r[1]).toMatchObject({ qty: 90, price: 835000 });
    expect(await rows(8)).toHaveLength(2); // Axe too: every item is recorded
  });

  // at(4) and at(9) fall on the 5-minute beat when lean mode polls Prometheus.
  it('records Prometheus predictions (once each) but not its stock', async () => {
    // at(14) and at(29) are :15 and :30 — Prometheus minutes (every 15 min in lean mode).
    const prom = feed(sec(14), 0, '2026-09-23T10:00:00.000Z');
    await collectFeeds(env, at(14), fetcherFor(feed(sec(14), 0), prom));
    await collectFeeds(env, at(29), fetcherFor(feed(sec(29), 0), feed(sec(29), 0, '2026-09-23T10:00:00.000Z')));
    const pubs = await env.DB.prepare(`SELECT COUNT(*) AS n FROM published_predictions`).first<{ n: number }>();
    expect(pubs!.n).toBe(1);
    expect(await rows(206, 'prometheus')).toHaveLength(0);
  });

  it('stops writing history at the shared daily budget, but keeps state moving', async () => {
    const tight = { ...env, DAILY_WRITE_BUDGET: '10' } as any;
    await collectFeeds(tight, at(0), fetcherFor(feed(sec(0), 0), feed(sec(0), 0, '2026-09-23T10:00:00.000Z')));
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM feed_runs').first<{ n: number }>();
    const p = await env.DB.prepare('SELECT COUNT(*) AS n FROM published_predictions').first<{ n: number }>();
    // Run 1 (off the Prometheus beat, so YATA only): (2 rows + state) x2 = 6 <= 10, fits.
    expect(n!.n).toBe(2);
    await collectFeeds(tight, at(1), fetcherFor(feed(sec(1), 50), feed(sec(1), 0, '2026-09-23T11:00:00.000Z')));
    const n2 = await env.DB.prepare('SELECT COUNT(*) AS n FROM feed_runs').first<{ n: number }>();
    const p2 = await env.DB.prepare('SELECT COUNT(*) AS n FROM published_predictions').first<{ n: number }>();
    expect(n2!.n).toBe(2); // restock NOT written: over budget
    expect(p2!.n).toBe(p!.n);
    const st = await env.DB.prepare(`SELECT state_json FROM collector_state WHERE provider = 'yata'`).first<{ state_json: string }>();
    const state = JSON.parse(st!.state_json);
    expect(state.capped).toBe(true);
    expect(state.shelves['jap:206'][0]).toBe(50); // state still tracks reality
  });
});

describe('collectFeeds — full mode', () => {
  it('writes every qty/price change from both feeds', async () => {
    const full = { ...env, COLLECTOR_MODE: 'full' } as any;
    await collectFeeds(full, at(0), fetcherFor(feed(sec(0), 100), feed(sec(0), 100)));
    await collectFeeds(full, at(1), fetcherFor(feed(sec(1), 90), feed(sec(1), 90)));
    await collectFeeds(full, at(2), fetcherFor(feed(sec(2), 90, null, 831000), feed(sec(2), 90)));
    expect(await rows()).toHaveLength(3);
    expect(await rows(206, 'prometheus')).toHaveLength(2);
  });
});

describe('collectFeeds — lean polling', () => {
  it('asks Prometheus only every 15 minutes in lean mode', async () => {
    const calls: string[] = [];
    const f = (async (url: string) => {
      calls.push(String(url).includes('yata') ? 'yata' : 'prom');
      return new Response(JSON.stringify(feed(sec(0), 1)));
    }) as unknown as typeof fetch;
    for (let m = 0; m < 30; m++) await collectFeeds(env, at(m), f); // minutes :01 to :30
    expect(calls.filter((c) => c === 'yata')).toHaveLength(30);
    expect(calls.filter((c) => c === 'prom')).toHaveLength(2);
  });
});

describe('collectFeeds — resilience', () => {
  it('can be limited to drugs/flowers/plushies', async () => {
    await collectFeeds({ ...env, RECORD_ALL_ITEMS: 'false' } as any, at(0), fetcherFor(feed(sec(0), 0)));
    expect(await rows(8)).toHaveLength(0);
    expect(await rows(206)).toHaveLength(1);
  });

  it('keeps going when one feed is down', async () => {
    const fetcher = (async (url: string) =>
      String(url).includes('yata') ? new Response('oops', { status: 503 }) : new Response(JSON.stringify(feed(sec(0), 7)))) as unknown as typeof fetch;
    const summary = await collectFeeds(env, at(14), fetcher); // :15, a Prometheus minute
    expect(summary.yata!.error).toMatch(/503/);
    expect(summary.prometheus!.error).toBeUndefined();
  });

  it('two runs at once write each report only once (duplicates seen live 2026-09-24)', async () => {
    await collectFeeds(env, at(0), fetcherFor(feed(sec(0), 0)));
    // Both runs read the same saved state, then both try to record the same restock.
    const [a, b] = await Promise.all([
      collectFeeds(env, at(1), fetcherFor(feed(sec(1), 250))),
      collectFeeds(env, at(1) + 500, fetcherFor(feed(sec(1), 250))),
    ]);
    const r = await rows();
    expect(r.map((x: any) => x.qty)).toEqual([0, 250]);
    expect([a.yata!.raced, b.yata!.raced].filter(Boolean)).toHaveLength(1);
    expect(a.yata!.error ?? b.yata!.error).toBeUndefined(); // losing a race is not a feed failure
    // The next run carries on normally from the winner's state.
    await collectFeeds(env, at(2), fetcherFor(feed(sec(2), 0)));
    expect((await rows()).map((x: any) => x.qty)).toEqual([0, 250, 0]);
  });

  it('recovers from corrupt saved state instead of failing every minute', async () => {
    await env.DB.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('yata', '{not json', 0)`).run();
    const s = await collectFeeds(env, at(0), fetcherFor(feed(sec(0), 3)));
    expect(s.yata!.error).toBeUndefined();
    expect(await rows()).toHaveLength(1);
  });
});

describe('collectFeeds — heavy jobs on separate minutes (cron CPU, 2026-09-24)', () => {
  it('never runs Prometheus, payments, snapshots and prediction logging in the same minute', () => {
    for (let m = 0; m < 60; m++) {
      const ms = m * MIN;
      const jobs = [
        m % 15 === 0 && 'prometheus',
        m % 5 === 2 && 'payments',
        (ms - SNAPSHOT_OFFSET_MS) % (30 * MIN) === 0 && 'snapshot',
        (ms - PREDICT_OFFSET_MS) % (15 * MIN) === 0 && 'predictions',
      ].filter(Boolean);
      expect(jobs.length, `minute ${m}: ${jobs.join(' + ')}`).toBeLessThanOrEqual(1);
    }
  });
});
