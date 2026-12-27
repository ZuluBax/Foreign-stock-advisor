import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { FEED_RUNS_CHUNK, FEED_RUNS_RETENTION_DAYS, deleteOldFeedRuns } from '../src/collector/retention';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 27, 3, 11);
const CUTOFF = NOW - FEED_RUNS_RETENTION_DAYS * DAY;

async function seed(rows: Array<[string, number, number]>) {
  // [country, item, first_seen_at] in id order, like the recorder writes them (oldest first).
  await env.DB.batch(
    rows.map(([c, i, t]) =>
      env.DB.prepare(`INSERT INTO feed_runs (provider, country, torn_item_id, qty, price, first_seen_at, kind) VALUES ('yata', ?, ?, 0, 0, ?, 'change')`).bind(c, i, t),
    ),
  );
}
const count = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM feed_runs').first<{ n: number }>())!.n;

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM feed_runs').run();
});

describe('feed_runs retention (owner decision 2026-12-26: 28 days)', () => {
  it('keeps 28 days of raw history', () => {
    expect(FEED_RUNS_RETENTION_DAYS).toBe(28);
  });

  it('deletes rows older than the cutoff and keeps newer ones', async () => {
    await seed([
      ['jap', 206, CUTOFF - 2 * DAY],
      ['uni', 197, CUTOFF - 1],
      ['jap', 206, CUTOFF + 1],
      ['can', 258, NOW - DAY],
    ]);
    expect(await deleteOldFeedRuns(env as any, NOW)).toBe(2);
    const left = (await env.DB.prepare('SELECT first_seen_at FROM feed_runs ORDER BY id').all<{ first_seen_at: number }>()).results.map((r) => r.first_seen_at);
    expect(left).toEqual([CUTOFF + 1, NOW - DAY]);
  });

  it('does nothing (and deletes nothing) when everything is recent or the table is empty', async () => {
    expect(await deleteOldFeedRuns(env as any, NOW)).toBe(0);
    await seed([['jap', 206, NOW - DAY]]);
    expect(await deleteOldFeedRuns(env as any, NOW)).toBe(0);
    expect(await count()).toBe(1);
  });

  it('works through a backlog in capped chunks, so one run cannot flood the daily write limit', async () => {
    const old = Array.from({ length: FEED_RUNS_CHUNK * 2 + 10 }, (_, k): [string, number, number] => ['jap', 206, CUTOFF - 10 * DAY + k]);
    await seed([...old, ['jap', 206, NOW - DAY]]);
    const deleted = await deleteOldFeedRuns(env as any, NOW, 1); // one chunk allowed
    expect(deleted).toBe(FEED_RUNS_CHUNK);
    expect(await count()).toBe(old.length - FEED_RUNS_CHUNK + 1);
    expect(await deleteOldFeedRuns(env as any, NOW, 10)).toBe(old.length - FEED_RUNS_CHUNK); // rest, then stops
    expect(await count()).toBe(1);
  });
});
