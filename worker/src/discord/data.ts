// Data for the bot, from the SAME route functions the userscript's API uses, so both always agree.
//
// Short per-isolate caches: item autocomplete fires on every keystroke and a busy server can run
// many commands a minute, while the Free plan caps D1 reads (5M/day, account-wide). The API itself
// answers with max-age=60, so a 60 s copy here is no staler than what the userscript sees.

import type { Env } from '../env';
import { getItem, getStock } from '../routes/stock';
import { getAllPredictions } from '../routes/predictions';
import { getShelfLives } from '../routes/shelfLives';
import { getAccuracy } from '../routes/accuracy';

const TTL_MS = 60_000;
const MAX_ENTRIES = 300; // one per shelf looked up, plus a few lists; bounded so memory can't grow
const cache = new Map<string, { at: number; value: unknown }>();

export const resetDiscordCache = () => cache.clear();

async function cached<T>(key: string, load: () => Promise<Response>, now = Date.now()): Promise<T> {
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.value as T;
  const value = (await (await load()).json()) as T;
  if (cache.size >= MAX_ENTRIES) cache.clear();
  cache.set(key, { at: now, value });
  return value;
}

const u = (path: string) => new URL(`https://internal${path}`);

export interface StockItem {
  id: number;
  name: string;
  qty: number;
  price: number;
  marketPrice: number | null;
  category?: string;
}
export interface StockCountry {
  id: string;
  updatedAt: number;
  stale: boolean;
  items: StockItem[];
}

export const loadStock = (env: Env) => cached<{ countries: StockCountry[] }>('stock', () => getStock(env, u('/api/stock')));

// lite=1: skips the price history read (the biggest per-call D1 read); the bot doesn't show price ranges.
export const loadItem = (env: Env, country: string, itemId: number) =>
  cached<ItemDetail>(`item:${country}:${itemId}`, () => getItem(env, u(`/api/item?country=${country}&item=${itemId}&lite=1`)));

export const loadPredictions = (env: Env) =>
  cached<{ shelves: { country: string; itemId: number; prediction: any; confidence: string }[] }>('predictions', () => getAllPredictions(env));

export const loadShelfLives = (env: Env) =>
  cached<{ shelves: { country: string; itemId: number; lives: number[]; lastRestockAt: number }[] }>('lives', () => getShelfLives(env));

export const loadAccuracy = (env: Env) =>
  cached<{ models: { model: string; scored: number; within5m: number; windowHitRate: number; medianAbsErrorMin: number }[]; baseline: string }>('accuracy', () => getAccuracy(env));

/** The parts of GET /api/item the bot uses. */
export interface ItemDetail {
  item: { id: number; name: string };
  current: { qty: number; price: number; seenAt: number; stale: boolean } | null;
  prediction: any;
  confidence: { label: 'HIGH' | 'MEDIUM' | 'LOW'; reasons: string[] } | null;
  stats: {
    restocksSeen: number;
    lastRestockAt: number | null;
    cycle: { medianMinutes: number; spreadMinutes: number } | null;
    shelfLives: number[];
    sellOutSeen: boolean | null;
  };
  accuracy: { scored: number; within5m: number; medianErrorMinutes: number } | null;
}
