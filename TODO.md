# TODO / where we left off

## Done — Stage 1 (spec §36 steps 1–10), 2026-09-23
- Repo structure, userscript panel (move, resize, minimise, close, reopen launcher, remembers all prefs)
- Destination + item config (client JS and D1 seed), travel-method flight times
- Mock stock provider behind a `ForeignStockProvider` interface; UI shows a DEMO badge for mock data
- Worker skeleton, full D1 schema with the spec's indexes, API-key → session-token auth, server-side Premium check
- 25 userscript tests + 9 worker tests passing; `tsc` clean; verified end-to-end locally via `scripts/dev-harness.mjs`

## Decisions needed (owner)
1. **Data source.** Torn's official API v2 has NO foreign-stock endpoint (checked the OpenAPI
   spec). Options: (a) YATA's public travel export (community data, ask/credit its owner);
   (b) userscript records stock when a player is abroad and *themselves* opens the shop page;
   (c) both. Recommended: (c).
2. **Xanax payments.** Confirm with Torn staff/rules that selling script access for items is allowed
   before building the `torn_items` payment provider.
3. **Flight times.** Values in config are community figures; confirm in-game (e.g. via `/v2/user/travel`
   after a real flight) before Premium flight advice ships.
4. **Which countries sell Xanax.** Seeded as Japan only; confirm from real data.

## Next — Stage 2 (spec phase 2)
- `POST /api/observation` with validation + per-user rate limit; `GET /api/stock`, `GET /api/history`
- Real provider(s) replacing `MockStockProvider` once decision 1 is made
- Cron Trigger to collect observations if a third-party source is approved

## Known small issues
- Windows doesn't draw flag emojis (shows "JP" letters). Swap to small inline SVG flags later.
- The API-key box is `type=password`, so browser password managers may pop up over it.
- `@cloudflare/vitest-pool-workers` bundles an older wrangler that warns about `ratelimits` in tests (harmless; the limiter is skipped in tests).
