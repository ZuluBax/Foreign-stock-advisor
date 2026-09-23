# TODO / where we left off

## Done
- **Stage 1** (2026-09-23): userscript panel, config, mock provider, Worker auth, D1 schema.
- **Stage 2/3 start** (2026-09-23): own prediction engine + benchmark. See `docs/prediction-model.md`.
  - Recorder for YATA + Prometheus feeds (local `npm run collect`; Worker cron, **off** by default).
  - Restock detection, 2 baseline timers, 2 of our own models, walk-forward backtest that also grades Prometheus's published predictions.
  - Xanax countries fixed from real data: Canada, UK, Japan, South Africa.
  - Tests: 25 userscript + 14 engine + 13 worker.

- **All items** (2026-09-23): recorder now records every foreign item in every country (232 shelves).
  Added estimated price on arrival (recency-weighted, with a range; benchmarked vs "current price")
  and the departure planner (WAIT / FLIGHT WINDOW OPEN / LATE / LOW CONFIDENCE / IN STOCK).

## Early findings (first ~10 minutes of real data, 2026-09-23 — NOT conclusive)
- Restocks did not land on :00/:15/:30/:45 (0 of 7), even though Prometheus publishes them that way.
- 39 of 63 Prometheus predictions were already in the past when fetched.
- YATA and Prometheus disagree on empty/stocked in ~2% of close-in-time sightings.

## Decisions needed (owner)
1. **Turn on 24/7 recording on the Cloudflare FREE plan** (lean mode, ~35k D1 rows/day, hard cap 60k/day to
   protect shaka-control-centre / live-solar-system). Needs a fresh `npx wrangler login` (token lacks
   `d1:write`) and a go-ahead to deploy. Steps in `docs/deployment.md`. Upgrade to Paid + full mode later.
2. **Tell/credit YATA and Prometheus** before recording at scale or showing their data to users.
3. **Xanax payments**: confirm with Torn staff that selling script access for items is allowed.
4. **Flight times**: confirm in-game.

## Next
- Collect ≥ 1–2 weeks, then read the benchmark and pick/weight models per item.
- Ensemble + depletion model; store predictions & scores in D1 for the admin page.
- `/api/stock`, `/api/history`, `/api/prediction` endpoints, then swap the panel off mock data.

## Known small issues
- Windows shows flag emojis as letters. Swap to inline SVG flags later.
- API-key box is `type=password`; password managers may pop up over it.
- `@cloudflare/vitest-pool-workers` bundles an older wrangler that warns about `ratelimits` (harmless).
- One unexplained failure of the full `npm test` run on 2026-09-23; didn't recur in 3 later runs.
