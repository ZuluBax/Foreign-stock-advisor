# Prediction engine & benchmark

Code: `prediction-engine/src` (pure TypeScript, no dependencies; shared by the Worker and the scripts).

## Data we use (decided 2026-09-23)

- **Torn's official API has no foreign-stock endpoint** (checked the v2 OpenAPI spec).
- No one publishes downloadable *past* history. So "existing history" = the public community
  feeds, **recorded by us from now on**:
  - **YATA** `https://yata.yt/api/v1/travel/export/`: current stock per country, one report time per country.
  - **Prometheus** `https://api.prombot.co.uk/api/travel`: same shape, plus a published `nextRestock` per item.
- Default ground truth is **YATA only**. Grading Prometheus's predictions against Prometheus's own
  feed would flatter it, and the two feeds sometimes disagree (the benchmark reports how often).
- Recorded by `scripts/collect.mjs` (local, JSONL) or the Worker cron (`worker/src/collector/feeds.ts`, D1).

## Restock detection (`events.ts`)

A restock is a sighting with stock 0 followed by one with stock > 0. It happened somewhere in
`(lastEmptyAt, firstStockedAt]`. Status comes from how tight that gap is:
CONFIRMED ≤ 2 min, PROBABLE ≤ 10 min, otherwise UNCONFIRMED (also if the gap is over 30 min).
Only CONFIRMED/PROBABLE restocks are used for training or scoring.

**The 15-minute tick idea is OFF by default.** Prometheus publishes every restock time on
:00/:15/:30/:45, but on the first day of our own recording, 0 of 7 tightly-seen restocks had
a quarter-hour inside their gap (several landed at about minute 8 of the cycle). The benchmark
keeps checking this. Turn `tickMinutes: 15` on only if the evidence flips.

## Models (`models.ts`)

| Name | Kind | Prediction |
|---|---|---|
| `interval-last` | baseline (simple timer) | last restock + last restock-to-restock gap |
| `interval-median` | baseline (simple timer) | last restock + median gap |
| `empty-median` | ours | sell-out time + median "time spent empty" |
| `empty-conditional` | ours | same, but recency-weighted (7-day half-life) and using only past cycles that lasted *longer than the shelf has already been empty*; window = shortest..longest clean past wait + 2 x range / n each side, odd waits dropped (95% target; see TODO 2026-09-26) |

Why "time spent empty" instead of restock-to-restock: the gap between restocks includes how
long players took to buy the stock out, which changes with demand. The empty spell doesn't.
The benchmark tests whether that reasoning holds on real data.

Every model returns `null` (shown as LOW CONFIDENCE) rather than guessing when it has no history.
Models only see data up to the moment of prediction; a test enforces this.

## Benchmark (`backtest.ts`, `scripts/benchmark.ts`)

For every real restock, we step through the empty spell every 15 minutes. At each step, every
predictor answers using only what it could have known then. Prometheus is scored on the prediction
it had actually published at that moment (ignored if more than 5 minutes old).

Metrics per predictor: hits within ±2/5/10/15 min, median error, window hit rate and width, and the
flight-planner metrics:
- **arrived in time**: land at the predicted time → you were there before the restock.
- **good arrival**: …and waited 15 minutes or less. This is the product's main KPI.

"Head-to-head" tables only use moments where every compared predictor had an answer, so no one
is scored on easier cases. Results are also split by lead time (<30m, 30m–2h, 2h–4h, 4h+), since a
Japan flight needs a prediction about 4 hours ahead.

```bash
npm run collect                              # record locally (leave running)
npm run benchmark -- --item 206              # Xanax only
node scripts/export-d1.mjs && npm run benchmark -- --data data/d1   # from the Worker's history
```

Each item needs at least 3 confirmed restocks before it's scored. Expect about 1–2 weeks of
recording before the numbers mean much.

## Landing aim per shelf (2026-09-29)

Guesses made 1–2 h ahead miss both ways, so a fixed "land +1" found stock only ~40% of the time and left ~half
of players standing abroad before the restock. `bestLandingAim` replays each shelf's own scored guesses (made
20+ min ahead) against how long each restock's stock lasted and picks the landing offset (+1..+5, owner cap) that
found stock most often; fewer than 15 usable guesses = +5 fallback. Walk-forward check
(`node scripts/landing-backtest.mjs`, 3,424 guesses): got stock 39% -> 52%, landed before the restock 49% -> 33%,
sold out 13% -> 15%. Xanax alone (95 guesses): 41% -> 45%. A fixed +5 scored about the same overall (52%); the
per-shelf aim is kept because it can move a shelf earlier once its own history shows that works.

## Restock sightings (2026-09-29)

The feed brackets a restock between two reports and records the middle. Players' open shop pages update live,
so the script sends "0 at X, in stock at Y" (`POST /api/sightings`). The recorder uses the tightest sighting
that overlaps the feed's own bracket (±3/+1 min slack, ≤5 min wide, narrower than the feed's) as the restock
time; sightings matching no feed restock are stored unused — possibly restocks bought out between reports.

## Next

- Ensemble weighted by measured per-item performance, once enough is scored.
- Depletion-rate model for shelves that are still stocked (predict sell-out, then restock).
- Store predictions + results in D1 (`predictions`, `prediction_results`, `model_statistics`) for the admin page.
