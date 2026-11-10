import { env, exports } from 'cloudflare:workers';
import { describe, expect, it, beforeEach } from 'vitest';
import { getItem } from '../src/routes/stock';
import { _resetAccuracyCache, getAccuracy, refreshAccuracy } from '../src/routes/accuracy';

const MIN = 60_000;
const NOW = Date.now();

async function seedShelf() {
  const soldOut = NOW - 30 * MIN;
  const state = {
    countries: { jap: NOW - MIN }, shelves: { 'jap:206': [0, 830000] }, names: { 206: 'Xanax' },
    published: {}, snapshotSlot: 0, day: '', writes: 0, capped: false, spells: { 'jap:206': soldOut }, lastLogged: {}, predictSlot: 0,
  };
  await env.DB.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('yata', ?, ?)`).bind(JSON.stringify(state), NOW).run();
  const restocks = [6, 5, 4, 3, 2, 1].map((h) => [NOW - h * 3 * 60 * MIN, 60 * MIN]);
  await env.DB.prepare(`INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES ('jap', 206, ?, 0)`).bind(JSON.stringify(restocks)).run();
}

/** Synthetic scored predictions: errMin = actual - optimal; window is ±5 min around optimal. */
async function seedScored(model: string, errs: number[]) {
  for (const e of errs) {
    const optimal = NOW - 100 * MIN;
    await env.DB.prepare(
      `INSERT INTO prediction_log (country, torn_item_id, model, made_at, empty_since, optimal_at, earliest_at, latest_at, sample_size, outcome, actual_at, error_s, resolved_at)
       VALUES ('jap', 206, ?, 0, 0, ?, ?, ?, 5, 'scored', ?, ?, 0)`,
    ).bind(model, optimal, optimal - 5 * MIN, optimal + 5 * MIN, optimal + e * MIN, e * 60).run();
  }
}

const item = async () => (await getItem(env, new URL('https://api.test/api/item?country=jap&item=206'))).json<any>();

describe('per-shelf model choice', () => {
  it('uses the default model and a clearly-unmeasured confidence until there is a record', async () => {
    await seedShelf();
    const body = await item();
    expect(body.model.name).toBe('empty-conditional');
    expect(body.confidence.measured).toBe(false);
    expect(body.confidence.label).not.toBe('HIGH');
  });

  it('switches to whichever model has actually been best on this shelf, and says why', async () => {
    await seedShelf();
    await seedScored('empty-conditional', Array(12).fill(12));
    await seedScored('empty-recent', Array(12).fill(1));
    const body = await item();
    expect(body.model.name).toBe('empty-recent');
    expect(body.model.reason).toMatch(/100% within ±5 min over 12/);
    expect(body.prediction.model).toBe('empty-recent');
    expect(body.accuracy).toMatchObject({ scored: 12, within5m: 1, windowHitRate: 1 });
    expect(body.confidence).toMatchObject({ label: 'MEDIUM', measured: true });
  });
});

describe('GET /api/accuracy', () => {
  beforeEach(() => _resetAccuracyCache());

  it('reports every model\'s real record, best first, for everyone', async () => {
    await seedScored('interval-median', [9, 12, 1, 20]);
    await seedScored('empty-conditional', [1, 2, -1, 8]);
    const res = await exports.default.fetch('https://api.test/api/accuracy');
    expect(res.status).toBe(200);
    const body = await res.json<any>();
    expect(body.models.map((m: any) => m.model)).toEqual(['empty-conditional', 'interval-median']);
    expect(body.models[0]).toMatchObject({ scored: 4, within5m: 0.75 });
    expect(body.baseline).toBe('interval-median');
  });

  it('is empty (not made up) before anything has been checked', async () => {
    const body = await (await exports.default.fetch('https://api.test/api/accuracy')).json<any>();
    expect(body.models).toEqual([]);
  });

  it('serves the cron-saved answer instead of reading every prediction again', async () => {
    await seedScored('empty-conditional', [1, 2, -1, 8]);
    await refreshAccuracy(env, NOW);
    await seedScored('interval-median', [9, 12]); // arrives after the save: not shown until the next one
    const body = await (await getAccuracy(env, NOW + MIN)).json<any>();
    expect(body.models.map((m: any) => m.model)).toEqual(['empty-conditional']);
    expect(body.generatedAt).toBe(NOW);
  });

  it('works it out live when the saved answer is over an hour old (cron stopped)', async () => {
    await refreshAccuracy(env, NOW - 61 * MIN);
    await seedScored('empty-conditional', [1, 2]);
    const body = await (await getAccuracy(env, NOW)).json<any>();
    expect(body.models.map((m: any) => m.model)).toEqual(['empty-conditional']);
  });
});
