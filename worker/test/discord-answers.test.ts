import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { accuracyAnswer, bestTripsAnswer, findItem, itemChoices, restockAnswer, stockAnswer } from '../src/discord/answers';
import { resetDiscordCache } from '../src/discord/data';
import { flightMinutes, BOOK_FACTOR } from '../src/discord/travel';
import { tct, when } from '../src/discord/format';
import { COMMANDS } from '../src/discord/commands';
import { resetPredictionsCache } from '../src/routes/predictions';
import { seedJapan } from './discord-helpers';

const MIN = 60_000;
const NOW = Date.now();
const standard = { method: 'standard', travelBook: false, methodChosen: true };
const airstrip = { method: 'airstrip', travelBook: false, methodChosen: true };
const seed = () => seedJapan(NOW);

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
    expect(restock.options[0]).toMatchObject({ name: 'item', autocomplete: true, required: true });
    expect(restock.options[1]).toMatchObject({ name: 'country', required: false });
    expect(restock.options[1].choices).toHaveLength(11);
  });

  it('required options come before optional ones (Discord rejects the list otherwise)', () => {
    for (const c of COMMANDS) {
      const req = ((c as { options?: { required?: boolean }[] }).options ?? []).map((o) => Boolean(o.required));
      expect(req).toEqual([...req].sort((a, b) => Number(b) - Number(a)));
    }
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

describe('player error messages', () => {
  it('every one is a bold Torn joke followed by a plain sentence', async () => {
    const { MSG } = await import('../src/discord/messages');
    for (const [key, m] of Object.entries(MSG)) {
      const text = typeof m === 'function' ? (m as (...a: unknown[]) => string)('Japan', 'Xanax') : m;
      expect(text, key).toMatch(/^\S+ \*\*[^*]+\*\* \S/);
      expect(text.length, key).toBeLessThan(400);
    }
  });
});
