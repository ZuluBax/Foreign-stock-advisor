import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { collectFeeds } from '../src/collector/feeds';
import { evaluate, checkHealth, emptyHealth } from '../src/collector/health';

const MIN = 60_000;
// Aligned to a 15-minute prediction slot so tests control when predictions are logged.
const BASE = Math.floor(Date.UTC(2026, 8, 23, 12, 0) / (15 * MIN)) * 15 * MIN;
const at = (m: number) => BASE + m * MIN;
const sec = (m: number) => Math.floor(at(m) / 1000);

const yataFeed = (m: number, qty: number) => ({ stocks: { jap: { update: sec(m), stocks: [{ id: 206, name: 'Xanax', quantity: qty, cost: 830000 }] } } });
const fetcherFor = (yata: unknown): typeof fetch =>
  (async (url: string) => new Response(JSON.stringify(String(url).includes('yata') ? yata : { stocks: {} }))) as unknown as typeof fetch;
const run = (m: number, qty: number, e: any = env) => collectFeeds(e, at(m), fetcherFor(yataFeed(m, qty)));

/** Synthetic history: past restocks, each after an empty spell of `emptyMin` minutes. */
async function seedShelfHistory(n: number, emptyMin = 60) {
  const list = Array.from({ length: n }, (_, i) => [at(-600 + i * 100), emptyMin * MIN]);
  await env.DB.prepare(`INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES ('jap', 206, ?, 0)`).bind(JSON.stringify(list)).run();
}

const log = () => env.DB.prepare('SELECT model, optimal_at, outcome, actual_at, error_s, empty_since FROM prediction_log ORDER BY id').all<any>().then((r) => r.results);
const history = () =>
  env.DB.prepare(`SELECT restocks_json FROM shelf_stats WHERE country = 'jap' AND torn_item_id = 206`).first<{ restocks_json: string }>().then((r) => JSON.parse(r!.restocks_json));

describe('live prediction scoring', () => {
  it('logs predictions for an empty shelf whose sell-out we saw, then scores them at restock', async () => {
    await seedShelfHistory(5, 60);
    await run(-2, 100); // stocked
    await run(-1, 0); // sold out at minute -1 -> spell starts
    await run(0, 0); // new 15-min slot: predictions logged

    const logged = await log();
    // Every live model is logged so each can prove itself.
    expect(logged.map((r: any) => r.model).sort()).toEqual(['empty-conditional', 'empty-recent', 'empty-unweighted', 'interval-median']);
    const cond = logged.find((r: any) => r.model === 'empty-conditional');
    expect(cond.empty_since).toBe(at(-1));
    expect(cond.optimal_at).toBe(at(59)); // sold out at -1, empty ~60 min
    expect(cond.outcome).toBe('open');

    await run(5, 0); // same slot again: nothing new logged
    expect(await log()).toHaveLength(4);

    await run(60, 0);
    await run(61, 250); // restock between minute 60 and 61 -> at = 60.5
    const scored = (await log()).find((r: any) => r.model === 'empty-conditional');
    expect(scored).toMatchObject({ outcome: 'scored', actual_at: at(60.5) });
    expect(scored.error_s).toBe(90); // 1.5 min after our optimal

    const h = await history();
    expect(h).toHaveLength(6);
    expect(h.at(-1)).toEqual([at(60.5), at(60.5) - at(-1)]);
  });

  it('does not log "overdue" or "missed restock" guesses, so they never count in accuracy or landing aims (2026-11-16)', async () => {
    await seedShelfHistory(5, 60); // usual wait 60 min, stock lasts 40 min
    await run(-2, 100);
    await run(-1, 0);
    await run(0, 0); // normal guesses logged here
    await run(75, 0); // empty 76 min: past every usual wait, under 1.3x -> overdue
    await run(105, 0); // empty 106 min: a restock was probably missed
    const rows = await env.DB.prepare(`SELECT model, made_at FROM prediction_log WHERE model LIKE 'empty-%'`).all<any>().then((r) => r.results);
    expect(rows).toHaveLength(3);
    expect(rows.every((r: any) => r.made_at <= at(0))).toBe(true); // all from before the spell ran long
  });

  it('does not predict a spell that was already empty when first seen', async () => {
    await seedShelfHistory(5);
    await run(-1, 0); // first ever sighting: already empty
    await run(0, 0);
    expect(await log()).toHaveLength(0);
  });

  it('marks predictions unverifiable when the restock happened inside a data gap', async () => {
    await seedShelfHistory(5);
    await run(-2, 100);
    await run(-1, 0);
    await run(0, 0);
    await run(45, 300); // 45 min since the last report: too wide to know when it restocked
    expect((await log()).every((r: any) => r.outcome === 'unverifiable')).toBe(true);
    expect(await history()).toHaveLength(5); // not added to history either
  });

  it('keeps only the newest 50 restocks per shelf', async () => {
    await seedShelfHistory(50);
    await run(-2, 100);
    await run(-1, 0);
    await run(0, 0);
    await run(1, 10);
    const h = await history();
    expect(h).toHaveLength(50);
    expect(h.at(-1)[0]).toBe(at(0.5));
  });
});

describe('blips (a few units between restocks)', () => {
  /** Three real restocks of 2,500 through the recorder, so it learns the shelf's usual size. Ends sold out at minute -1. */
  async function learnSizes() {
    await seedShelfHistory(5, 60);
    for (const m of [-200, -130, -60]) {
      await run(m, 0);
      await run(m + 1, 2500);
      await run(m + 15, 0);
    }
    await run(-2, 2500);
    await run(-1, 0); // real sell-out: spell starts here
  }
  const state = () => env.DB.prepare(`SELECT state_json FROM collector_state WHERE provider = 'yata'`).first<{ state_json: string }>().then((r) => JSON.parse(r!.state_json));

  it('ignores a blip: no restock saved, nothing scored, the spell keeps its start', async () => {
    await learnSizes();
    await run(0, 0); // predictions logged for the spell
    const before = (await history()).length;
    await run(3, 1); // blip
    expect((await state()).blips['jap:206']).toBe(1);
    await run(4, 0); // gone again
    expect(await history()).toHaveLength(before);
    const spell = (await log()).filter((r: any) => r.empty_since === at(-1));
    expect(spell.length).toBeGreaterThan(0);
    expect(spell.every((r: any) => r.outcome === 'open')).toBe(true);
    const st = await state();
    expect(st.spells['jap:206']).toBe(at(-1));
    expect(st.blips['jap:206']).toBeUndefined();

    await run(59, 0);
    await run(60, 2500); // the real restock scores the original spell
    const cond = (await log()).find((r: any) => r.model === 'empty-conditional' && r.empty_since === at(-1));
    expect(cond).toMatchObject({ outcome: 'scored', actual_at: at(59.5) });
    expect((await history()).at(-1)).toEqual([at(59.5), at(59.5) - at(-1)]);
  });

  it('counts a real restock that lands on top of a blip', async () => {
    await learnSizes();
    await run(3, 1);
    await run(4, 2500);
    expect((await history()).at(-1)).toEqual([at(3.5), at(3.5) - at(-1)]);
    expect((await state()).blips['jap:206']).toBeUndefined();
  });

  it("counts everything until it knows the shelf's usual size", async () => {
    await seedShelfHistory(5, 60);
    await run(-2, 100);
    await run(-1, 0);
    await run(0, 1);
    expect(await history()).toHaveLength(6);
  });
});

describe('health', () => {
  const ok = { countries: 1, rows: 0, prevRunAt: at(-1), newestReportAt: at(0) };

  it('flags a feed that has been failing for 10+ minutes, not before', () => {
    const first = evaluate({ yata: { countries: 0, rows: 0, error: 'HTTP 503' } }, emptyHealth(), at(0));
    expect(first.problems).toEqual({});
    const later = evaluate({ yata: { countries: 0, rows: 0, error: 'HTTP 503' } }, { ...emptyHealth(), failingSince: first.failingSince }, at(10));
    expect(Object.keys(later.problems)).toEqual(['feed_down:yata']);
  });

  it('flags stale data, the write cap, and missed runs', () => {
    const r = evaluate({ yata: { ...ok, capped: true, newestReportAt: at(-40), prevRunAt: at(-20) } }, emptyHealth(), at(0));
    expect(Object.keys(r.problems).sort()).toEqual(['capped', 'stale']);
    expect(r.events[0]!.message).toContain('(cron stopped, or YATA failing) — history has a gap.');
  });

  it('pings the webhook once per problem, and again when it is resolved', async () => {
    const hook = vi.fn(async () => new Response('ok'));
    const e = { ...env, ALERT_WEBHOOK_URL: 'https://discord.test/hook' } as any;
    const failing = { yata: { countries: 0, rows: 0, error: 'HTTP 503' } };
    await checkHealth(e, failing, at(0), hook as any);
    await checkHealth(e, failing, at(10), hook as any);
    await checkHealth(e, failing, at(11), hook as any);
    expect(hook).toHaveBeenCalledTimes(1);
    expect(JSON.parse((hook.mock.calls[0] as any)[1].body).content).toMatch(/yata feed has failed/);
    await checkHealth(e, { yata: { ...ok, prevRunAt: at(11) } }, at(12), hook as any);
    expect(hook).toHaveBeenCalledTimes(2);
    expect(JSON.parse((hook.mock.calls[1] as any)[1].body).content).toMatch(/Resolved/);
  });

  it('costs no writes when everything is healthy', async () => {
    await checkHealth(env, { yata: ok }, at(0));
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM collector_state WHERE provider = 'health'`).first<{ n: number }>();
    expect(row!.n).toBe(0);
  });
});
