// Records foreign-stock history from public community feeds, once a minute.
//
//   node scripts/collect.mjs            (runs until stopped; Ctrl+C flushes cleanly)
//
// Writes JSONL to data/:
//   snapshots-YYYY-MM-DD.jsonl  {provider,country,itemId,qty,price,t}
//     Only changes are written, plus the LAST sighting of the old value right before a
//     change — that's what pins down "last seen empty", so restock timing stays exact
//     without storing a row per minute per item.
//   published-YYYY-MM-DD.jsonl  {source,country,itemId,asOf,predicted}
//     Prometheus's own restock predictions whenever they change, so we can grade them later.
//
// Etiquette: one request per feed per minute, identifying User-Agent, backs off on errors.

import { appendFileSync, mkdirSync } from 'node:fs';

const FEEDS = [
  { provider: 'yata', url: 'https://yata.yt/api/v1/travel/export/' },
  { provider: 'prometheus', url: 'https://api.prombot.co.uk/api/travel' },
];
const INTERVAL_MS = 60_000;
const UA = 'tfsfa-collector/0.1 (Torn Foreign Stock Flight Advisor; history for restock research)';

mkdirSync('data', { recursive: true });
const day = (t) => new Date(t).toISOString().slice(0, 10);
const write = (kind, t, row) => appendFileSync(`data/${kind}-${day(t)}.jsonl`, JSON.stringify(row) + '\n');

/** key -> { last written row, latest unwritten sighting } */
const shelves = new Map();
const lastCountryUpdate = new Map();
const lastPublished = new Map();
const backoff = new Map();

function record(row) {
  const key = `${row.provider}:${row.country}:${row.itemId}`;
  const s = shelves.get(key);
  if (!s) {
    write('snapshots', row.t, row);
    shelves.set(key, { written: row, pending: null });
    return;
  }
  if (row.qty === s.written.qty && row.price === s.written.price) {
    s.pending = row; // same value, just remember the latest sighting
    return;
  }
  if (s.pending) write('snapshots', s.pending.t, s.pending);
  write('snapshots', row.t, row);
  shelves.set(key, { written: row, pending: null });
}

function flushPending() {
  for (const s of shelves.values()) if (s.pending) write('snapshots', s.pending.t, s.pending), (s.written = s.pending), (s.pending = null);
}

async function poll({ provider, url }) {
  const until = backoff.get(provider) ?? 0;
  if (Date.now() < until) return;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const now = Date.now();
    let n = 0;
    for (const [country, block] of Object.entries(body.stocks ?? {})) {
      const t = Number(block.update) * 1000;
      // Sanity: skip missing/future timestamps rather than invent a time.
      if (!Number.isFinite(t) || t > now + 120_000) continue;
      const ck = `${provider}:${country}`;
      if (lastCountryUpdate.get(ck) === t) continue; // nobody reported this country since last poll
      lastCountryUpdate.set(ck, t);
      for (const s of block.stocks ?? []) {
        if (!Number.isInteger(s.id) || !Number.isInteger(s.quantity) || s.quantity < 0) continue;
        record({ provider, country, itemId: s.id, qty: s.quantity, price: Number(s.cost) || 0, t });
        n++;
        if (provider === 'prometheus' && s.nextRestock) {
          const predicted = Date.parse(s.nextRestock);
          const pk = `${country}:${s.id}`;
          if (Number.isFinite(predicted) && lastPublished.get(pk) !== predicted) {
            lastPublished.set(pk, predicted);
            write('published', t, { source: 'prometheus', country, itemId: s.id, asOf: t, predicted });
          }
        }
      }
    }
    backoff.delete(provider);
    process.stdout.write(`${new Date().toISOString()} ${provider}: ${n} item sightings\n`);
  } catch (err) {
    const wait = Math.min((backoff.has(provider) ? 2 : 1) * 5 * 60_000, 30 * 60_000);
    backoff.set(provider, Date.now() + wait);
    process.stderr.write(`${new Date().toISOString()} ${provider} failed (${err.message}); pausing ${wait / 60_000}m\n`);
  }
}

async function tick() {
  await Promise.all(FEEDS.map(poll));
}

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => (flushPending(), process.exit(0)));
// Flush last-sightings every 15 min so a crash loses little.
setInterval(flushPending, 15 * 60_000);
setInterval(tick, INTERVAL_MS);
tick();
