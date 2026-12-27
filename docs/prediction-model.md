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

**Revised 2026-11-15 (v0.28.0, owner):** replay of ~1,200 real Xanax restocks (2026-09-23..11-15) showed the
waits after a sell-out are random within ~110–130 min (no time-of-day pattern, consecutive waits barely
correlated, stable for 7 weeks), and three alternative predictors did no better than the current one. Guesses miss
late more than early (Japan by Airstrip, last 28 days: p25 −7, p75 +18 min), so stock-found is nearly flat from +1
to +8 while "landed before the restock" keeps falling. Now: take the LATEST aim within 3 points of the best
(`LANDING_AIM.nearBest`), and let shelves whose stock usually lasts 30+ min aim up to +10. Also the Xanax bias
shift was turned off (it moved guesses earlier; the raw miss is now +1..+2 min late). Walk-forward on Xanax
(189 guesses): got stock 43% -> 51%, landed before the restock 42% -> 32%, sold out 15% -> 16%. All shelves
(8,787): per-shelf aim 59% got, 33% early, 8% sold out. Limit: Japan Xanax now sells out in ~3–4 min (was
10–13 in October) and Airstrip guesses two restocks ahead (±12 min), so ~1 in 4 lands inside the stock there
whatever the aim; landing early means a typical ~15 min wait abroad.

## Missed restocks (2026-11-16, v0.28.1)

Owner bug report: Japan Xanax showed no "Leave at". The shelf had been empty 179 min (usual 108–132): a restock had
come and sold out between our checks (Japan Xanax now lasts 1.5–5 min). The conditional models keep only past waits
longer than the time already waited, so past the longest one they returned null. Such spells are ~2x (sometimes 3x)
the usual: Japan 13 of 146 in November, Canada 24 of 131, rising as Xanax sells faster.
`MISSED_RESTOCK` (models.ts): past the longest usual wait but under 1.3x the median the guess is "overdue" (now, to
when we'd assume a miss); past 1.3x it assumes a restock at the usual wait that sold out after the usual stock life,
and predicts on from there (up to 3 times; window widened 10 min each side per step). Never assumed while that
missed restock would still be in stock now (slow-selling shelves). `measuredConfidence` caps these at MEDIUM and
gives the reason first; the recorder does not log them, so they never enter accuracy, bias or landing aims.
Walk-forward (scratch replay of the Xanax feed): Japan 27 spells, 18 within ±15 min, median miss +1.7 min;
switching at 1.0x instead put 13 of 40 a whole restock too late. Canada 13 of 40 within ±15 (messier gaps).

## Max wait abroad (2026-11-15, v0.28.0)

Owner request after the analysis above: let the player trade time standing abroad for a better chance of stock.
`bestLandingAim(..., maxWaitMin)` counts a landing up to that many minutes BEFORE the restock as a hit (the player
waits), so the aim can be negative (land before the guess); it reports `maxWaitMin` and `typicalWaitMin`.
`landingAims` returns one aim per choice (`WAIT_CHOICES` 0/5/10/15/20, owner max 20); `/api/item` and
`/api/predictions` send them as `prediction.aims` next to `prediction.aim` (= no wait, so old installs and the
Discord bot are unchanged). The panel's ⚙ Settings choice swaps the aim in `stockService` (`util/waitAim.js`),
so the item card, alerts, Best trips and the in-air check all follow it. Default: don't wait.
Walk-forward on Xanax (189 guesses, same method as landing-backtest.mjs): got stock 52% (no wait), 67% (5),
76% (10), 78% (15), 80% (20); typical actual wait 2–5 min.

## Accuracy re-check on 13 weeks of data (2026-12-26) — no code changed

Re-checked with fresh data (YATA history of Xanax + 4 other items pulled from D1; 311k scored live guesses).
**Result: the next-restock guess is already at its natural limit; nothing tested beat it.**

- **The wait after a sell-out is genuinely random.** Every Xanax shelf: 108–131 min (IQR 12–15, sd ~7–8 min).
  Same spread when the sell-out was seen to within 90 s, so it is not blurred by our checks. No link to the previous
  wait (corr −0.09..+0.08), how long the stock lasted (−0.08..+0.17), time of day (4 h blocks within ~3 min), week
  (stable for 13 weeks), or other countries' waits (corr −0.18..+0.23 on 28–133 pairs). No quarter-hour or
  minute-of-hour pattern in ~2,000 tightly-seen (within 2 min) restocks. Consequence: even a perfect model is within ±5 min only
  ~40% of the time and within ±10 min ~80%. Live Xanax (20+ min ahead): ±5 36%, ±10 70%, median error +0.6 min
  (unbiased), window hit 88%. Japan, counted against the actual restock: ±10 81%.
- **Why the live "big miss" numbers look worse than they are:** of Xanax guesses 20+ min ahead, 12% were off by
  25+ min. Japan's late ones (all ~4 h) are restocks bought out between our checks (the guess was right, the
  feed missed it). The early ones (mostly South Africa/Canada/UK) come from false readings: a stale-looking small
  quantity after a sell-out (e.g. SA 2026-12-08: 329 at 06:10, 0 at 06:12, real restock 07:12) or a false 0
  (e.g. Canada 2,271 -> 0 -> 2,229). A false reading is scored as if it were a restock, so the (correct) guess made
  before it counts as a miss, and the guess made after it really is 40–90 min early. Across all items since
  2026-11-28: 1,162 of 9,757 guesses 20+ min ahead were 25+ min early; 233 of those were false zeros (restock
  "arrived" within 30 min of the sell-out). Scoring and landing-aim training still include these.
- **Tested, NOT adopted:**
  - *Ignore a small reading that comes well before the usual wait* (causal, like the blip rule; small = under 50–70%
    of the shelf's usual first reading, early = before 0.5–0.85 x the median wait). It does fire (removes 3–5% of
    detected restocks on Canada/UK/SA, halves their short-wait samples) but next-restock accuracy against an
    independent truth (full-size restocks or ones at the usual wait) moved <= 1 point on Xanax and on 4 other items.
    A first replay that looked at the NEXT reading and used a truth built with the same rule showed Canada 71% ->
    76% within ±10 min; that was look-ahead and a circular truth, not a real gain. Do not repeat that test.
  - *Better "later restock" for long flights* (last restock + median gap vs predicted + usual life + usual wait vs
    constants): Japan ~20 min typical miss for all variants. Slow shelves are far worse (Canada/SA/UK: 50–80 min)
    because how long stock lasts there swings between minutes and hours (sd 60–90 min).
  - *Selling-rate extrapolation while stocked* (only the 30-minute snapshots are stored): cut the slow-shelf miss
    by roughly a third (SA 85 -> 56, Canada 165 -> 90 min at 60 min after restock) but is still only ~60% within
    ±30 min. Not built; revisit only if per-minute stock history is ever stored.
  - Recency weighting vs pooled shelves/unweighted: the live `empty-unweighted` model scores the same as
    `empty-conditional` (MAE 25.2 both), so there is nothing to gain there.
- **Real levers left (owner decisions, not model changes):** "Max wait abroad" (Xanax: stock found 52% -> 67/76/80%
  at 5/10/20 min); scoring/aim training that skips spells shorter than 0.25 x the shelf's median wait (false
  readings); a fresher view of missed restocks if the feed is ever polled faster.

## Restock sightings (2026-09-29)

The feed brackets a restock between two reports and records the middle. Players' open shop pages update live,
so the script sends "0 at X, in stock at Y" (`POST /api/sightings`). The recorder uses the tightest sighting
that overlaps the feed's own bracket (±3/+1 min slack, ≤5 min wide, narrower than the feed's) as the restock
time; sightings matching no feed restock are stored unused — possibly restocks bought out between reports.

## Next

- Ensemble weighted by measured per-item performance, once enough is scored.
- Depletion-rate model for shelves that are still stocked (predict sell-out, then restock).
- Store predictions + results in D1 (`predictions`, `prediction_results`, `model_statistics`) for the admin page.

## Raw feed history is kept 28 days (2026-12-26)

`feed_runs` (the recorder's raw empty/stocked changes and 30-minute snapshots) is trimmed once a day at 03:11 UTC
by `deleteOldFeedRuns` in `worker/src/collector/retention.ts`, alongside the trip-report clean-up. Why: the only live
route that reads it (`routes/stock.ts`, price lookback) needs the last day; the rest is for owner analysis, which
works from a local export. The restock history the predictions use lives in `shelf_stats` (last 50 restocks per
shelf) and is NOT trimmed by this. It removes at most 20,000 rows per run so a big backlog cannot use up the free
plan's daily write limit; the backlog clears over several days. It walks the table by id because no index starts
with `first_seen_at` (a plain date filter would re-scan the whole table daily). No personal data is in this table,
so the privacy notice is unchanged. Not yet committed or deployed (needs the owner's go-ahead).
