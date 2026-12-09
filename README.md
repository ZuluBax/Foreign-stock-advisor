# Torn Foreign Stock Flight Advisor (TFSFA)

Userscript + Cloudflare Worker for Torn City travel traders. It shows foreign-market stock, prices
and profit, predicts restocks (Beta), and tells a player **when to start their flight** so
they land **1–4 minutes after** the predicted restock (aiming for +1). Informational only: it never
travels, buys, sells or loads Torn pages by itself.

GreasyFork: https://greasyfork.org/en/scripts/597089-torn-foreign-stock-flight-advisor
(live version check: add `.json` to that URL and read `version`).

Full product spec: `docs/spec.md` (the original brief). **Where things stand and what's next: `TODO.md`.**

## What it does (v0.28.3)

**Everything is free for everyone, signed in or not** (owner decision 2026-10-07: Premium, the tester
plan switch and Xanax payments were removed). Sign-in is only needed for trip reports and the admin section.

| Feature | Who |
|---|---|
| Stock, prices, profit per item / per trip, "best trips right now" (incl. sold-out items predicted to restock on landing) | Everyone |
| Category filter per country: Plushies, Flowers, Drugs, Weapons, Temporary, Defensive, Other (from Torn's item types) | Everyone |
| Restock prediction + "leave at" time, confidence, measured accuracy (Beta) | Everyone |
| ⭐ Watch list: "restocked" alerts (only for the country you are standing in, instant from its shop page), "time to leave" alerts and, when already standing in that country, "restock soon" 10 min before the predicted restock. Alerts stay until clicked; test button in ⚙ Settings | Everyone |
| Learns the player's real flight times from Torn's Travel Agency page | Everyone |
| ✈ In the air: landing time, early / on time / late vs the restock. While flying abroad the panel shows only the landing country (no Best trips) and all alerts pause ("restocked" and "time to leave") | Everyone |
| Cash to take for a full load (top of the likely price) | Everyone |
| ⏱ "Max wait abroad" (⚙ Settings: don't wait / up to 5, 10, 15, 20 min): land a little before the restock and wait, for a better chance of stock | Everyone |
| Chance of stock when you land: "if you leave now" (in stock) / "if you land +1" (with the prediction) | Everyone |
| "In stock X% of the time" (red under 25%) | Everyone |
| Market price: Torn Item Market average (fresh, top items) else Torn market value | Everyone |
| Torn PDA: one-tap sign-in with the key PDA provides (`services/pda.js`) | Everyone |
| Trip reports sent on landing (switch in ⚙ Settings, on by default) | Signed in |
| Closed panel = a 🌎 button: drag it anywhere (or focus it and use the arrow keys); its spot is remembered | Everyone |
| Admin section; desktop alert if the server's stock recorder stops | Admins only |

- **Landing rule (owner 2026-09-24, per-shelf aim since 2026-09-29, revised 2026-11-15):** "Leave at" aims for the
  LATEST landing time (+1..+5 min after the predicted restock; up to +10 on shelves whose stock lasts 30+ min) whose
  stock-found rate on that shelf's own past guesses is within 3 points of the best (`bestLandingAim` in
  `prediction-engine/src/accuracy.ts`); +5 when a shelf has too little history. Early = standing abroad with cash
  (mugged); late = empty shelf. Window and fallback: `landingWindow` / `LANDING_WINDOW` in `prediction-engine/src/flight.ts`.
- **Restock sightings** (2026-09-29): a shelf going 0 -> stock on a player's open shop page is sent to the server
  (same "Share trip reports" switch). The recorder uses it for the restock time only when the feed saw the same
  restock (`worker/src/collector/sightings.ts`); the rest are kept for review. Deleted after 28 days.
- **Long flights** (flight longer than the gap between restocks, e.g. Japan by Airstrip) need a
  "two restocks ahead" guess. These are the least reliable; the panel labels them "less certain".
- **Xanax bias shift is OFF since 2026-11-15** (`BIAS_SHIFT_ITEMS: ""`): on 7 weeks of data the raw guess runs
  slightly late, so moving it earlier made landings earlier. The code stays; set `"206"` to turn it back on.
- **Blips are not restocks** (v0.15.2): a few units showing for a minute (under 10% of that shelf's usual
  restock) are ignored for history, scoring and alerts. `BLIP` in `prediction-engine/src/events.ts`.
- **No Premium (since v0.26.0, 2026-10-07).** The Xanax payment code and `/api/tester/plan` were deleted
  (git history has them). The `subscriptions` table and the old `payments` collector_state row were deleted
  by migration 0010 (2026-12-09). Since 2026-11-10 `/api/user` and sign-in send only `{ tornUserId, isAdmin }`: the old
  `subscriptionStatus: 'premium'` kept for v0.25.x installs (`LEGACY_PLAN`) was removed, so those old
  installs hide predictions again until they update from GreasyFork.

## Layout

| Path | What |
|---|---|
| `userscript/src` | Panel UI, watch alerts, recorder watch (admins), Torn page readers, API client |
| `userscript/test` | Vitest tests (panel DOM, alerts, pages, profit, best trips, recorder watch) |
| `worker/src` | Cloudflare Worker: API routes, the per-minute feed recorder (cron), health |
| `worker/test` | Worker tests against a real local D1 (`@cloudflare/vitest-plugin`, fresh database per test; `test/fetch-mock.ts` blocks real network) |
| `prediction-engine/src` | Restock detection, models, flight planner, accuracy/model choice, bias shift |
| `database/migrations` | D1 schema (source of truth) + seed config |
| `docs/` | `deployment.md` (ops), `prediction-model.md`, `torn-pages.md` (observed Torn layouts), `greasyfork-description.md` |

API routes: `GET /api/health`, `/api/config`, `/api/stock`, `/api/item`, `/api/accuracy`,
`/api/predictions`, `/api/user`, `/api/admin/summary`; `POST /api/auth/validate`, `/api/trips`, `/api/sightings`.

Scripts:

| Script | What |
|---|---|
| `scripts/build-userscript.mjs` | Bundles the userscript into one readable `.user.js` for GreasyFork |
| `scripts/landing-backtest.mjs` | "If players land N min after our guess, how often do they get stock?" on real logged predictions |
| `scripts/export-d1.mjs` + `scripts/benchmark.ts` | Pull recorded history and score models vs timers vs Prometheus |
| `scripts/d1-run-sql.mjs` | Run a `.sql` file against the live D1 (works around a wrangler login limit) |
| `scripts/collect.mjs` | Local feed recorder to `data/` (the Worker cron does this in production) |
| `scripts/dev-harness.mjs` | Fake Torn page + Torn API stub for local end-to-end testing |

## Commands

```bash
npm install
npm test                       # userscript + prediction engine + worker tests

# RELEASE (normal way): bump "version" in package.json, then
npm run release
# -> tests, build, deploy Worker, check the live API, commit + tag. Then upload
#    dist/torn-foreign-stock-advisor.user.js on GreasyFork (the script prints the link).
#    Stops before deploying if tests fail; if the live check fails: cd worker && npx wrangler rollback

# Release build of the userscript only (what players install)
API_BASE=https://tfsfa-api.flightadvisor.workers.dev node scripts/build-userscript.mjs --release
# -> dist/torn-foreign-stock-advisor.user.js   (bump "version" in package.json first)

# Deploy the Worker (run inside worker/)
cd worker && npx wrangler deploy

# How good are the predictions? (206 = Xanax; leave it off for all items)
node scripts/landing-backtest.mjs 206

# Local end-to-end
cp worker/.dev.vars.example worker/.dev.vars   # then set a long random API_KEY_PEPPER
(cd worker && npx wrangler d1 migrations apply tfsfa --local)
npm run dev:worker             # Worker on :8787
node scripts/dev-harness.mjs   # open http://127.0.0.1:5173, sign in with DEVdevDEVdev0001
```

## Live setup

- Worker `tfsfa-api` → https://tfsfa-api.flightadvisor.workers.dev, D1 `tfsfa`, Cloudflare account
  "flightadvisor" (Workers **Free** plan). Settings live in `worker/wrangler.jsonc`.
- A cron runs every minute and records the YATA feed. Heavy jobs have their own minutes:
  Prometheus :00/:15/:30/:45, full snapshots :04/:34, prediction logging :08/:23/:38/:53.
- **Free plan limit: 10 ms CPU per cron run.** Normal runs use ~7 ms; the heavy jobs above still go
  over (11–24 ms) a few times an hour. Workers Paid ($5/month) would remove the limit — owner decision.
- More in `docs/deployment.md` (secrets, backups, alerts, rollback).

## When something goes wrong

**Recorder watchdog (Raspberry Pi).** `scripts/recorder-watchdog/` runs on the Pi every 5 min (systemd
`tfsfa-watchdog.timer`, files in `~/tfsfa-watchdog`). If the recorder hasn't saved for 30 min it sends
the same cron-schedule PUT as `npx wrangler triggers deploy`, at most once an hour. It can't fix YATA
itself being down. Needs a Cloudflare API token with only **Workers Scripts: Edit**, stored with
`ssh -t overclocked-potato /home/admin/tfsfa-watchdog/set-token.sh`. Tests: `python3 -m unittest discover -s
scripts/recorder-watchdog`. If `worker/wrangler.jsonc` crons change, update `CRONS` in `watchdog.py`
and copy it to the Pi (the test fails until they match).

| Symptom | What to do |
|---|---|
| Admin alert "⚠️ YATA feed not answering" | YATA is failing; our cron is fine. Wait: it usually comes back on its own (2026-10-02: 10 min; most nights ~03:00 UTC: 10–40 min). Still down after an hour? Run the triggers deploy below — the cron may have stopped too. |
| Admin alert "⚠️ Stock recorder stopped" / red banner in the panel | Automatic since 2026-12-04: the Pi watchdog (above) runs the triggers deploy after 30 min. By hand: in `worker/` run `npx wrangler triggers deploy`. Took ~5 min to recover on 2026-09-24. Cloudflare's cron history (GraphQL `workersInvocationsScheduled`) shows whether the cron ran at all. |
| Did the watchdog act? | `ssh overclocked-potato journalctl -u tfsfa-watchdog --since today` (silent when all is well). |
| Health note "saved nothing between…" | Either the cron stopped, or it ran but YATA was down (runs of 1–2 ms CPU). The cron history tells which. |
| Bad deploy | `npx wrangler rollback` in `worker/`, or redeploy an earlier git commit. |
| Bad data change | D1 Time Travel keeps 7 days: `npx wrangler d1 time-travel restore tfsfa --timestamp=…` |
| Prediction tweak not helping | Turn it off in `wrangler.jsonc` (e.g. `BIAS_SHIFT_ITEMS: ""`) and deploy. |

Windows note: some shell commands in this environment have run twice on their own. Keep edit scripts
idempotent, check files really contain a change before committing, and commit by explicit path.

## Security model (short)

- The Torn API key is sent once to `/api/auth/validate`, checked with Torn (`/v2/user/basic`,
  key in a header), stored only as `HMAC-SHA256(pepper, key)`, then **discarded**. The
  script keeps only our session token (GM storage, never the DOM).
- Session tokens are stored server-side as SHA-256 hashes; 30-day expiry.
- There are no paid features, so nothing the userscript sends can unlock anything. Admin access is
  checked on the server (`ADMIN_TORN_IDS`).
- No secrets in the userscript. `API_KEY_PEPPER` is a Worker secret.

## Licence

MIT — see `LICENSE`. Bundled flag images are Twemoji (CC-BY 4.0). Stock data from YATA and
Prometheus is used with their owners' permission (2026-09-23) and credited in the panel.
