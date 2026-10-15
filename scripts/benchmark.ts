// Benchmarks our models vs simple interval timers vs published third-party predictions,
// on recorded history in data/*.jsonl (see scripts/collect.mjs).
//
//   node scripts/benchmark.ts                    all items with enough data
//   node scripts/benchmark.ts --item 206         Xanax only
//   node scripts/benchmark.ts --out docs/benchmark-latest.md
//   node scripts/benchmark.ts --data data/d1       (history exported from the Worker; default data/)
//   node scripts/benchmark.ts --truth prometheus   (default yata; "merged" mixes both)
//
// Ground truth defaults to YATA alone: grading Prometheus's predictions against
// Prometheus's own feed would flatter it, and the two feeds sometimes disagree.
//
// Runs on plain Node 22.6+/24 (built-in TypeScript type stripping).

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  BASELINE_MODELS,
  DEFAULT_CONFIG,
  backtest,
  backtestPrice,
  byLead,
  commonRows,
  detectEvents,
  describe,
  score,
  type PublishedPrediction,
  type Score,
  type Snapshot,
} from '../prediction-engine/src/index.ts';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const onlyItem = opt('--item') ? Number(opt('--item')) : null;
const outFile = opt('--out');
const truth = opt('--truth') ?? 'yata';
const dataDir = opt('--data') ?? 'data';
if (!['yata', 'prometheus', 'merged'].includes(truth)) throw new Error('--truth must be yata, prometheus or merged');
const MIN = 60_000;

function readJsonl(prefix: string): any[] {
  const rows: any[] = [];
  for (const f of readdirSync(dataDir).filter((f) => f.startsWith(prefix) && f.endsWith('.jsonl')).sort()) {
    for (const line of readFileSync(`${dataDir}/${f}`, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch {
        // A half-written last line after a crash; skip it.
      }
    }
  }
  return rows;
}

const snaps = readJsonl('snapshots-');
const pubs = readJsonl('published-');

const series = new Map<string, Snapshot[]>();
for (const r of snaps) {
  if (onlyItem && r.itemId !== onlyItem) continue;
  if (truth !== 'merged' && r.provider !== truth) continue;
  const k = `${r.country}:${r.itemId}`;
  series.set(k, [...(series.get(k) ?? []), { t: r.t, qty: r.qty, price: r.derived ? undefined : r.price, provider: r.provider }]);
}
const published = new Map<string, PublishedPrediction[]>();
for (const p of pubs) {
  const k = `${p.country}:${p.itemId}`;
  published.set(k, [...(published.get(k) ?? []), { source: p.source, asOf: p.asOf, predicted: p.predicted }]);
}

const pct = (x: number) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '–');
const num = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : '–');
function table(scores: Score[]): string {
  const head = '| Predictor | n | ±5m | ±15m | median err (min) | window hit | median window (min) | arrived in time | good arrival (≤15m wait) |\n|---|---|---|---|---|---|---|---|---|';
  const order = (p: string) => (p.startsWith('published') ? 2 : BASELINE_MODELS.includes(p) ? 0 : 1);
  return [head, ...scores.sort((a, b) => order(a.predictor) - order(b.predictor)).map((s) =>
    `| ${s.predictor} | ${s.n} | ${pct(s.within5m)} | ${pct(s.within15m)} | ${num(s.medianAbsErrorMin)} | ${pct(s.windowCoverage)} | ${num(s.medianWindowMin)} | ${pct(s.arrivedInTime)} | ${pct(s.goodArrival)} |`)].join('\n');
}

// Feed agreement: sightings from the two feeds under 2 minutes apart where one says empty and the other stocked.
function disagreement() {
  const byKey = new Map<string, any[]>();
  for (const r of snaps) byKey.set(`${r.country}:${r.itemId}`, [...(byKey.get(`${r.country}:${r.itemId}`) ?? []), r]);
  let pairs = 0;
  let clash = 0;
  for (const rows of byKey.values()) {
    rows.sort((a, b) => a.t - b.t);
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1];
      const b = rows[i];
      if (a.provider === b.provider || b.t - a.t > 2 * MIN) continue;
      pairs++;
      if ((a.qty === 0) !== (b.qty === 0)) clash++;
    }
  }
  return { pairs, clash };
}
const agree = disagreement();
// reduce, not Math.min(...): spreading 100k+ sightings overflows the call stack.
const allTimes = snaps.map((s) => s.t);
const firstT = allTimes.reduce((a, b) => Math.min(a, b), Infinity);
const lastT = allTimes.reduce((a, b) => Math.max(a, b), -Infinity);
const header: string[] = [
  '# Restock prediction benchmark',
  '',
  `Generated ${new Date().toISOString()} from ${snaps.length} recorded sightings` +
    (allTimes.length ? ` between ${new Date(firstT).toISOString()} and ${new Date(lastT).toISOString()}` : '') + '.',
  '',
  `Ground truth feed: **${truth}**. Feed disagreement: ${agree.clash} of ${agree.pairs} close-in-time YATA/Prometheus sighting pairs disagreed on empty vs stocked.`,
  '',
  'Scored at every 15 minutes while a shelf is empty, using only data available at that moment.',
  '"Good arrival" = if you timed your flight to land at the predicted time, you landed before the restock and waited 15 minutes or less.',
  '',
];
const out: string[] = [];

let tickTotal = 0;
let tickOk = 0;
// Where inside each 15-minute cycle tight restocks land (minute 0–14). A spike at one
// minute would mean a grid offset from the quarter-hour.
const phase = new Array(15).fill(0);
const TICK_CFG = { ...DEFAULT_CONFIG, tickMinutes: 15 };
const pooled: ReturnType<typeof backtest> = [];

for (const [key, s] of [...series].sort()) {
  const ev = detectEvents(s, DEFAULT_CONFIG).restocks;
  const good = ev.filter((r) => r.status !== 'UNCONFIRMED');
  // Only tightly-observed restocks can test the tick idea: a bracket wider than 15 min always contains a tick.
  const tight = detectEvents(s, TICK_CFG).restocks.filter((r) => r.firstStockedAt - r.lastEmptyAt < 15 * MIN);
  tickTotal += tight.length;
  tickOk += tight.filter((r) => r.tickConsistent).length;
  for (const r of tight.filter((r) => r.firstStockedAt - r.lastEmptyAt <= 3 * MIN)) {
    phase[Math.floor(((r.lastEmptyAt + r.firstStockedAt) / 2 / MIN) % 15)]++;
  }
  if (good.length < 3) continue; // not enough cycles to say anything
  const rows = backtest(s, published.get(key) ?? [], { cfg: DEFAULT_CONFIG, stepMs: 15 * MIN, publishedMaxAgeMs: 5 * MIN });
  pooled.push(...rows);
  const empties = good.filter((r) => Number.isFinite(r.soldOutAt)).map((r) => (r.at - r.soldOutAt) / MIN);
  const d = describe(empties);
  out.push(`## ${key}`, '', `Restocks: ${ev.length} detected, ${good.length} confirmed/probable. Empty spell (min): median ${num(d.median)}, p10 ${num(d.p10)}, p90 ${num(d.p90)}, n ${d.n}.`, '', table(score(rows)), '');
}

// Price: our estimate vs "just use the current price", at typical flight lengths.
const priceRows = [...series.values()].flatMap((s) =>
  backtestPrice(s.filter((x) => x.price).map((x) => ({ t: x.t, price: x.price! })), [30 * MIN, 120 * MIN, 240 * MIN]),
);
const pctErr = (a: number, b: number) => Math.abs(a - b) / b;
const priceSection = ['## Estimated price on arrival', ''];
if (priceRows.length) {
  priceSection.push('| Horizon | n | median error: our estimate | median error: current price | actual inside our range |', '|---|---|---|---|---|');
  for (const h of [30, 120, 240]) {
    const rs = priceRows.filter((r) => r.horizonMs === h * MIN);
    if (!rs.length) continue;
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    priceSection.push(`| ${h} min | ${rs.length} | ${(med(rs.map((r) => pctErr(r.estimate, r.actual))) * 100).toFixed(2)}% | ${(med(rs.map((r) => pctErr(r.naive, r.actual))) * 100).toFixed(2)}% | ${pct(rs.filter((r) => r.inRange).length / rs.length)} |`);
  }
} else priceSection.push('Not enough data yet.');
priceSection.push('');

const predictors = [...new Set(pooled.map((r) => r.predictor))];
const pubNames = predictors.filter((p) => p.startsWith('published:'));
out.unshift(...header,
  '## Is restock timing on a 15-minute tick?',
  '',
  `Restocks seen within 3 min, by minute inside the 15-min cycle (0 = :00/:15/:30/:45): ${phase.map((n, i) => `${i}:${n}`).join(' ')}`,
  '',
  tickTotal ? `${tickOk} of ${tickTotal} tightly-observed restocks (seen empty, then stocked, less than 15 min apart) had a :00/:15/:30/:45 tick inside the gap (${pct(tickOk / tickTotal)}).` : 'Not enough data yet.',
  '',
  '## All items pooled',
  '',
  pooled.length ? table(score(pooled)) : 'Not enough data yet — each item needs at least 3 confirmed restocks.',
  '',
  ...priceSection,
);
if (pubNames.length) {
  const fairSet = ['interval-median', 'empty-conditional', ...pubNames];
  const fair = commonRows(pooled, fairSet);
  out.push('## Head-to-head (only moments where all of these had a prediction)', '', table(score(fair)), '');
  out.push('### By lead time (how far before the restock the prediction was made)', '');
  for (const b of byLead(fair)) if (b.scores.length) out.push(`**${b.label}**`, '', table(b.scores), '');
}

const report = out.join('\n');
if (outFile) writeFileSync(outFile, report);
console.log(report);
