# Product spec (condensed from the owner's original brief, 2026-09-23)

**Goal:** tell a Torn player when to START a flight so they land just before a predicted
foreign restock (Xanax first). Primary KPI: how accurately we predict restocks early enough to fly.

## Hard rules
- Informational only. Never auto-travel, buy, sell, or automate any game action.
- Never scrape pages the player hasn't loaded; no prohibited requests to Torn; follow Torn's scripting/API rules.
- Never say "WILL spawn at 12:43". Say "Predicted restock: approximately 12:43", "Likely window: 12:39–12:48".
- Never fabricate observations. Every observation records its source.
- Don't show a "91%" unless it is a measured statistic. Prefer HIGH/MEDIUM/LOW + "Historical accuracy: X% within ±5 min".
- No secrets in the userscript. Premium validated server-side only. API keys hashed, never plaintext.
- All backend times UTC. No manual timezone offsets. Test DST.
- Don't release Premium until data proves predictions are useful.
- Payment (1 Xanax = 15 days Premium) stays disabled until confirmed allowed by Torn rules; keep it behind a `PaymentProvider` abstraction (Torn items, external, manual admin, promo codes).

## Free vs Premium
- Free: countries, items, current stock/price, last observation, basic history, status.
- Premium: restock prediction window, flight calculator (earliest/optimal/latest departure, expected arrival, early/late risk, confidence, historical accuracy).
- Flight states: WAIT, FLIGHT WINDOW OPEN, LATE, LOW CONFIDENCE.
- Premium teaser must not spam.

## Prediction engine (phase 3)
- Restock = transition stock 0 → >0; status CONFIRMED / PROBABLE / UNCONFIRMED by configured evidence rules.
- Per item+destination stats: counts, mean/median/min/max/stddev interval, recent + rolling stats, distribution, prediction error.
- Window width scales with historical accuracy.
- Confidence considers: sample size, interval consistency, data age, recent observations, source quality, prediction error, current stock, model agreement.
- Multiple models (historical median, rolling median, weighted recent, distribution-based, depletion-based), tracked separately; ensemble weighted by measured performance.
- Every prediction stored and scored against the actual restock: accuracy within ±2/5/10/15 min, mean/median error, per model version.

## API (Cloudflare Workers + D1)
GET /api/health, /api/config, /api/stock, /api/history, /api/prediction, /api/user;
POST /api/observation, /api/auth/validate, /api/subscription/verify, /api/feedback. Admin endpoints protected separately.
Tables: users, subscriptions, api_keys, destinations, items, stock_observations, restock_events, predictions, prediction_results, model_statistics, api_usage, system_events.

## Admin dashboard (later)
Users (free/premium/active/expiring), predictions today/tested/accuracy, observations, restocks detected, API requests, errors, per-model performance (e.g. Japan/Xanax: 250 predictions, 89% within ±5 min, median error 2m 04s).

## Phases
1 structure + userscript + UI + config + basic stock (no premium/prediction) ·
2 Worker + D1 + observations + history ·
3 restock detection + interval analysis + prediction + accuracy tracking ·
4 flight calculator ·
5 auth + subscriptions (payments disabled) ·
6 Premium UI + validation on real data ·
7 optional Discord bot (/track, /stop, /status, /history).
Each stage: run tests, check errors, document, don't advance until it works.

## Tests required
Restock detection, intervals, prediction windows, flight calc, timezones/DST, auth, subscription expiry, key validation, invalid/missing data, low confidence — especially UK, Japan, Canada, South Africa.
