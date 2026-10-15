import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { accuracyAnswer, bestTripsAnswer, findItem, itemChoices, restockAnswer, stockAnswer } from '../src/discord/answers';
import { resetDiscordCache } from '../src/discord/data';
import { flightMinutes, BOOK_FACTOR } from '../src/discord/travel';
import { tct, when } from '../src/discord/format';
import { COMMANDS } from '../src/discord/commands';
import { resetPredictionsCache } from '../src/routes/predictions';

const MIN = 60_000;
const NOW = Date.now();
const standard = { method: 'standard', travelBook: false, methodChosen: true };
const airstrip = { method: 'airstrip', travelBook: false, methodChosen: true };

// Synthetic test data only (same shape as stock.test.ts): Japan Xanax sold out 30 min ago after
// 5 restocks that each followed a 2h empty spell; Japan Axe and Canada Xanax in stock.
async function seed() {
  const soldOut = NOW - 30 * MIN;
  const state = {
    countries: { jap: NOW - 2 * MIN, can: NOW - 2 * MIN },
    shelves: { 'jap:206': [0, 830000], 'jap:8': [5, 4200], 'can:206': [120, 860000] },
    names: { 206: 'Xanax', 8: 'Axe' },
    published: {},
    snapshotSlot: 0,
    day: '',
    writes: 0,
    capped: false,
    spells: { 'jap:206': soldOut },
    lastLogged: {},
    predictSlot: 0,
  };
  await env.DB.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('yata', ?, ?)`).bind(JSON.stringify(state), NOW).run();
  const restocks = [5, 4, 3, 2, 1].map((h) => [NOW - h * 5 * 60 * MIN, 120 * MIN]);
  await env.DB.prepare(`INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES ('jap', 206, ?, ?)`).bind(JSON.stringify(restocks), NOW).run();
  for (const [at, qty] of [[NOW - 5 * 60 * MIN, 300], [soldOut, 0]]) {
    await env.DB.prepare(
      `INSERT INTO feed_runs (provider, country, torn_item_id, qty, price, first_seen_at, prev_last_seen_at, kind) VALUES ('yata', 'jap', 206, ?, 830000, ?, NULL, 'change')`,
    ).bind(qty, at).run();
  }
}

beforeEach(() => {
  resetDiscordCache();
  resetPredictionsCache();
});

describe('flight times', () => {
  it('uses the table for the travel role', () => {
    expect(flightMinutes('jap', standard)).toBe(213);
    expect(flightMinutes('jap', airstrip)).toBe(149);
  });
  it('a travel book makes it 25% shorter', () => {
    expect(BOOK_FACTOR).toBe(0.75);
    expect(flightMinutes('jap', { ...airstrip, travelBook: true })).toBe(Math.round(149 * 0.75));
  });
  it('unknown country or method: null, never a guess', () => {
    expect(flightMinutes('zzz', standard)).toBeNull();
    expect(flightMinutes('jap', { method: 'rocket', travelBook: false })).toBeNull();
  });
});

describe('format', () => {
  it('shows TCT plus Discord local-time and countdown tags', () => {
    const t = Date.UTC(2026, 9, 15, 16, 57);
    expect(tct(t)).toBe('16:57');
    expect(when(t)).toBe(`**16:57 TCT** (<t:${t / 1000}:t>, <t:${t / 1000}:R>)`);
  });
});

describe('command list', () => {
  it('has every country as a fixed choice (Discord allows 25) and item autocomplete', () => {
    const restock = COMMANDS.find((c) => c.name === 'restock')!;
    expect(restock.options[0].choices).toHaveLength(11);
    expect(restock.options[1]).toMatchObject({ name: 'item', autocomplete: true });
  });
});

describe('findItem', () => {
  const items = [{ id: 206, name: 'Xanax', qty: 0, price: 1, marketPrice: 2 }, { id: 8, name: 'Axe', qty: 5, price: 1, marketPrice: 2 }];
  it('by id (autocomplete pick), exact name, or part of a name', () => {
    expect(findItem(items, '206')?.name).toBe('Xanax');
    expect(findItem(items, 'axe')?.id).toBe(8);
    expect(findItem(items, 'xan')?.id).toBe(206);
    expect(findItem(items, 'plushie')).toBeNull();
  });
});

describe('/restock', () => {
  it('sold-out shelf: restock time, confidence and a leave plan for the player', async () => {
    await seed();
    const text = await restockAnswer(env, airstrip, 'jap', '206', NOW);
    expect(text).toContain('**Xanax** · Japan');
    expect(text).toContain('Airstrip · 2h 29m flight');
    expect(text).toContain('Restock ≈');
    expect(text).toMatch(/Leave at|LEAVE NOW|Too late|Low confidence/);
    expect(text).toContain('<t:');
    expect(text).toContain('Beta');
    expect(text.length).toBeLessThanOrEqual(2000);
  });

  it('in-stock shelf: says so and when you would land', async () => {
    await seed();
    const text = await restockAnswer(env, standard, 'jap', '8', NOW);
    expect(text).toContain('In stock now:** 5');
    expect(text).toContain('If you leave now you land');
  });

  it('item typed by name works too', async () => {
    await seed();
    expect(await restockAnswer(env, standard, 'jap', 'xanax', NOW)).toContain('**Xanax**');
  });

  it('item not sold there: a clear message, no crash', async () => {
    await seed();
    expect(await restockAnswer(env, standard, 'jap', 'plushie', NOW)).toContain("doesn't sell");
    expect(await restockAnswer(env, standard, 'zzz', '206', NOW)).toContain('Unknown country');
  });

  it('no travel role: uses Standard and says where to pick one', async () => {
    await seed();
    const text = await restockAnswer(env, { ...standard, methodChosen: false }, 'jap', '206', NOW);
    expect(text).toContain('Channels & Roles');
  });
});

describe('/stock', () => {
  it('lists the country shelves, sold-out marked', async () => {
    await seed();
    const text = await stockAnswer(env, 'jap', NOW);
    expect(text).toContain('**Japan**');
    expect(text).toContain('**Xanax**: **sold out**');
    expect(text).toContain('**Axe**: 5 in stock');
  });
});

describe('item autocomplete', () => {
  it("suggests that country's items, sold-out first, filtered by what's typed", async () => {
    await seed();
    const all = await itemChoices(env, 'jap', '');
    expect(all.map((c) => c.value)).toEqual(['206', '8']);
    expect(all[0]!.name).toBe('Xanax (sold out)');
    expect(await itemChoices(env, 'jap', 'ax')).toEqual([
      { name: 'Xanax (sold out)', value: '206' },
      { name: 'Axe (5 in stock)', value: '8' },
    ]);
    expect(await itemChoices(env, 'jap', 'zzz')).toEqual([]);
  });
});

describe('/besttrips and /accuracy', () => {
  it('besttrips answers without crashing and stays under 2000 chars', async () => {
    await seed();
    const text = await bestTripsAnswer(env, airstrip, NOW);
    expect(text).toContain('Best trips if you leave now');
    expect(text.length).toBeLessThanOrEqual(2000);
  });

  it('accuracy says so when nothing has been checked yet', async () => {
    expect(await accuracyAnswer(env)).toContain('Not enough');
  });
});
