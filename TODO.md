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

- **Userscript v0.2.0 on live data** (2026-09-23): panel lists every item in the chosen country
  (stock, price, filter), item detail shows price now / est. on arrival / range, Beta restock
  prediction, and departure plan for the chosen travel method. API: `GET /api/stock`, `GET /api/item`.
  **v0.3.0:** `PREDICTION_ACCESS=premium` (predictions only for server-verified Premium). Tester switch in the
  Account box for allow-listed players (`TESTER_TORN_IDS`, currently the owner 3954550 and Shyden 4052910) flips their own plan
  Free/Premium via real subscription rows (provider `tester`). Remove the owner from the list before launch if unwanted.
  Install: `dist/torn-foreign-stock-advisor.user.js` (build: `API_BASE=https://tfsfa-api.flightadvisor.workers.dev node scripts/build-userscript.mjs --release`).

- **v0.4.0** (2026-09-23): live prediction scoring (prediction_log, every 15 min, scored at restock),
  📊 Admin section in the panel (ADMIN_TORN_IDS), recorder health checks + optional Discord alerts,
  backups via D1 Time Travel (7 days, no extra storage), real flag images (Twemoji), MIT licence,
  `@antifeature payment` declared for GreasyFork. Cron CPU cut from 9–15 ms to 4–6 ms by polling
  Prometheus every 5 min in lean mode and not fully parsing other feeds' state each run.

- **v0.5.0** (2026-09-23) — feature Group 1: 4 live models scored (empty-conditional, empty-unweighted,
  empty-recent, interval-median), best-proven model chosen per shelf, confidence measured from each
  shelf's window hit rate, 6-min minimum window, public GET /api/accuracy + footer line, ⭐ watch list
  with restocked (free) and time-to-leave (Premium) alerts via GM_notification.
  Live scoreboard at release: our main model 80% within ±5 min (60 checked) vs simple timer 43% (56).

- **v0.13.0** (2026-09-24) — **owner rule: land 1–4 min AFTER the predicted restock** (`LANDING_WINDOW` in
  `prediction-engine/src/flight.ts`). Early = standing abroad with cash (mugged); late = empty shelf.
  Applies to the planner, later-restock projection, alerts and best trips (no more "land early and wait").
  Leave window is now 3 min wide; alerts re-check the prediction every 5 min in the last 20 min, one per spell.
  Trigger (real data, Japan Xanax, Airstrip): alert at 08:28 TCT said leave 08:23–09:03 aiming at ≈11:09;
  real restock 10:52:37, sold out 11:11. Owner landed ~10:59 and got 839. Leaving at 09:03 would have missed.
  **Open risk:** the new rule leans hard on the prediction. That morning the projected later restock was 17 min
  late, so the new leave time (08:41) would have landed 11:10 — 1 min before sell-out. Improving the
  "later restock" guess (projections 2+ restocks ahead) is now the most valuable prediction work.
- **v0.13.1** (2026-09-24) — "Leave at" and alerts now aim to land **+3 min** (window still +1..+4).
  Tested on real data (`node scripts/landing-backtest.mjs [itemId]`): got stock +1: 46%, +3: 55%, +4: 58%;
  sold out barely moves (15→16→17%). Also tested and **rejected** (no clear gain, ~1.5 days of data):
  other restock-gap guesses for the later-restock projection (median 5/3, last gap, mean, blends: all
  ~9 min typical miss; 2-ahead projections get stock only ~1 in 3), and shifting each shelf's prediction
  by its past median miss (46%→48% = noise; Xanax looked better but only 8 cases). **Re-test both after
  1–2 weeks of data** — Xanax misses were mostly early (−5…−15 min), which a per-shelf shift would fix if it holds.

## Early findings (first ~10 minutes of real data, 2026-09-23 — NOT conclusive)
- Restocks did not land on :00/:15/:30/:45 (0 of 7), even though Prometheus publishes them that way.
- 39 of 63 Prometheus predictions were already in the past when fetched.
- YATA and Prometheus disagree on empty/stocked in ~2% of close-in-time sightings.

## Decisions needed (owner)
1. ~~Turn on 24/7 recording~~ **LIVE since 2026-09-23 11:16 UTC** on the Cloudflare Free plan:
   Worker `tfsfa-api` (https://tfsfa-api.flightadvisor.workers.dev), D1 `tfsfa` (dbd89771-…, account "flightadvisor"), lean mode,
   cap 60k rows/day. Steady state measured ~7 rows/min + 30-min snapshots ≈ 35k/day.
   Cron CPU 4–6 ms per run since v0.4.0 (Free guideline 10 ms). Missed runs now raise a health alert.
   Check in ~1–2 weeks: `node scripts/export-d1.mjs && npm run benchmark -- --data data/d1`.
2. ~~YATA / Prometheus permission~~ **both APPROVED 2026-09-23.**
   - YATA: Kivou [2000607] — **APPROVED 2026-09-23** ("No problem, enjoy :)"). Keep the YATA credit in the panel.
   - Prometheus: owner -R3x- [483525], built by EddyCro [2310495] — **APPROVED 2026-09-23**: fine with the
     current polling rate; asked to be credited (credit added to the panel footer).
   - If either asks: poll less often = change the cron in `worker/wrangler.jsonc`; stop storing
     Prometheus predictions = drop the `published_predictions` insert in `worker/src/collector/feeds.ts`;
     stop using a feed entirely = remove it from `FEEDS` there. Our own predictions only need YATA.
3. **Xanax payments — BUILT (v0.8.0), switched OFF.** Torn staff said item payments are OK (2026-09-23;
   paste their exact reply here for the record). How it works: `worker/src/collector/payments.ts` reads the
   owner's /user/events every 5 min with a LIMITED key (secret `TORN_PAYMENT_KEY`) and adds 15 days per Xanax
   to the sender ("some Xanax" = 1, "2x Xanax" = 2 — wording checked against real events). Each Torn event id
   is credited once. Anonymous sends can't be credited: they show under admin → payments → unmatched.
   Gifts from before the switch-on are NOT back-paid. **Any** Xanax sent to the owner buys Premium.
   To switch on: (a) owner makes a new Limited key and sets it as secret `TORN_PAYMENT_KEY`;
   (b) update the @antifeature wording (below) — no required wording, just drop "(not on sale yet)";
   (c) set `PAYMENTS_ENABLED` to "true" in `worker/wrangler.jsonc` and deploy.
   - **GreasyFork `@antifeature payment`: MODERATOR ANSWERED 2026-09-23 — it is REQUIRED** (JasonBarnabe:
     "Yes."; other scripts without it are just unreported). No special wording required. When payments go on,
     change it in `scripts/build-userscript.mjs` to: "Optional Premium, paid with in-game Xanax (1 Xanax = 15 days, 20 in one send = 1 year):
     restock predictions and flight planning. Stock, prices and profit are free."
     Thread: https://greasyfork.org/en/discussions/greasyfork/340329-antifeature-payment
   - (Old note) (owner asked in their
     forum, 2026-09-23) whether in-game items count as "payment". Their rule says "pay the script author" and
     doesn't mention money or items; no written ruling found. Another Torn script (CAT Script v3) charges Xanax
     without the tag, which shows it's possible, not that it's allowed. Remove the tag from
     `scripts/build-userscript.mjs` only if a moderator says it isn't needed. When Premium goes on sale, drop
     "(not on sale yet)" from its wording.
4. **Flight times**: confirm in-game.
5. ~~Move to its own Cloudflare account~~ **MOVED 2026-09-23** to account "flightadvisor" →
   https://tfsfa-api.flightadvisor.workers.dev (v0.9.0). TORN_MARKET_KEY re-added (prices refreshing, 190 items).
   OLD Worker + D1 `tfsfa` (96a85e00-…) in the old-account account DELETED 2026-09-23 at the owner's request.
   Careful: `account_id` in wrangler.jsonc beats CLOUDFLARE_ACCOUNT_ID — to act on another account, use a
   separate config file with `-c`. Original plan, for reference: The server address
   `tfsfa-api.<account subdomain>.workers.dev` is inside the userscript (public on GreasyFork's Code tab), and
   the current account subdomain is the owner's email prefix. Moving to a new free account under the same
   Cloudflare login fixes that AND gives this project its own D1 daily limits (today it shares them with the
   Shaka Workers). Blocked until the Cloudflare login is 7+ days old ("Your user account must be at least 7
   days old to create a new Account") — owner retries Accounts → Create Account every few days.
   Don't change the old account's subdomain instead: Shaka Guard hard-codes shaka-guard-reputation.<subdomain>.
   Steps: new account + neutral workers.dev subdomain → D1 `tfsfa` there (data is ~0.7 MB: `wrangler d1 export`,
   import with scripts/d1-run-sql.mjs) → account_id in wrangler.jsonc → secrets (new API_KEY_PEPPER is fine;
   players just sign in again; owner re-adds TORN_MARKET_KEY and later TORN_PAYMENT_KEY) → deploy, check the
   cron → rebuild the userscript with the new API_BASE (also scripts/dev-harness.mjs comment) → set
   COLLECTOR_ENABLED=false on the old Worker → owner decides when to delete the old Worker + D1.

## Next
- Collect ≥ 1–2 weeks, then read the benchmark and pick/weight models per item.
- Ensemble weighted by measured accuracy per shelf; depletion model ("still in stock when I land?").
- ~1 day in: pull real Xanax cycle counts per country and give dated estimates for LOW/MEDIUM/HIGH confidence.
- Share the script (Free plan) with ~5 testers for feedback (feed owners have approved).
- Optional: Discord webhook for alerts (see docs/deployment.md → Alerts).
- Before GreasyFork: licence holder name in LICENSE (currently "Torn player [3954550]"), privacy note,
  TornPDA support, @homepageURL/@supportURL.

## Feature plan (agreed 2026-09-23) — remaining
- **Group 2**: profit calculations only (server needs the owner's *Public-only* Torn API key as a secret;
  Torn API v2 `/torn/items` gives every item's `value.market_price` in one call).
  **Owner decision 2026-09-23: NO Discord webhooks for players** — don't build per-player Discord alerts.
- **Group 3** (needs a look at real Torn pages first — never guess their layout): community observations
  from the abroad shop page; personal flight history.
- **Travel tools:** "best trip right now" ranking (profit per hour incl. flight time and restock timing).
- **Reads watch:** alerts use lite item calls ≤ every 30 min per watched empty shelf. If players grow, move
  the Worker to a custom domain so the Cache API works (it's a no-op on workers.dev) before reads climb.

## Xanax bias shift (v0.15.0, 2026-09-24)
- Owner chose it after two Japan Xanax long-flight misses that day (both guesses ~15–20 min too late;
  the afternoon restock fell in the recorder outage, so its exact time is unknown).
- Xanax predictions are moved by the shelf's median past miss (≥3 restocks, cap ±15 min), setting
  `BIAS_SHIFT_ITEMS` ("206"; "" = off). Clean-data backtest: Xanax got stock 30%→40%, sold out 40%→20%,
  but only 10 cases; ALL shelves got worse (57%→53%), so it's Xanax only. The panel says "Moved N min earlier".
- **Re-check after 1–2 weeks** with the backtest; turn off if it doesn't hold up. The two-ahead projection
  still uses the ~132-min median gap while recent Japan gaps were 116–128 — the shift only fixes part of it.
- Also cleaned 195 more near-duplicate prediction_log rows (saved seconds apart; backups in data/dedupe-2026-09-24/).

## Trip 2026-09-25: landed too EARLY (Japan Xanax)
- Owner left 08:12 TCT, landed 10:40 TCT, 0 Xanax. Raw prediction for that spell was 10:41; the Xanax bias
  shift (−5 min) moved it to ~10:36, aim-to-land ≈10:39. Real restock ≈10:57 (first seen 10:57:43 with 1,659).
  Spell 08:45 → 10:57 = 2 h 12 min, the longest on record for this shelf (earlier 1 h 48 – 2 h 03).
  Owner (waiting in Japan) saw it in stock in-game at 10:59 TCT (11:59 BST), ~2 min after YATA showed it.
- Trip 2 (afternoon): app said leave 15:08 TCT by Airstrip (149 min), aiming 2 restocks ahead (~17:34 TCT,
  land ~17:37). Owner left on time. Today's restocks ran ~15 min later than the raw guess twice (10:57, 13:16)
  and sold out in 8–9 min. Result: (fill in after landing).
- So the shift that fixed "too late" made this one worse. Keep it in the 1–2 week re-check of BIAS_SHIFT.

## Blips (v0.15.2, 2026-09-25)
- A shelf showing a few units for a minute (Japan Xanax: 1 unit at 08:46 TCT) was saved as a restock: it split
  the empty spell, taught the models a fake gap, re-scored predictions against it, and fired a false
  "restocked" alert. 44 such blips in history on 166 shelves.
- Fix: `BLIP` / `isBlip` in `prediction-engine/src/events.ts` — under 10% of the shelf's own usual restock size
  (median of last 5, needs 3), not judged after a data gap, and a blip that grows into a real restock counts.
  Recorder keeps the spell open (`state.blips`, `state.restockQtys`); API flags `blip: true`; alerts ignore it.
  Worker deployed (version dfaa340c). **Userscript 0.15.2 built — upload to GreasyFork.**
- **Cleaned 2026-09-25 ~11:05 UTC (owner approved):** 39 old blips removed from shelf_stats on 23 shelves,
  94 predictions re-scored against the real restock, restock sizes seeded for 166 shelves. Re-running
  `node scripts/cleanup-blips.mjs` now finds 0. Backups + D1 restore bookmark in `data/blip-cleanup-2026-09-25/`.
- Judgement call: some "blips" sat for ~1 h (e.g. Japan 429: 3 units vs usual 50). They're treated as leftovers,
  not restocks. Revisit if those low-value shelves predict badly.

## LEAVE NOW (v0.15.3, 2026-09-25)
- Bug (owner): on long flights ("later restock" box) the panel only ever said WAIT, then jumped to the restock after
  once the leave window passed; only the notification said go. Now inside the leave window (+1..+4 landing) the
  label is green "🟢 LEAVE NOW — best time to fly" with a green "Fly now" line (both paths). Checked on screen.

## Cash to take (v0.15.4, 2026-09-25)
- Owner idea. Item card row "Cash to take": items you will buy (full load, or what is on the shelf if less)
  x the TOP of the likely price on arrival, rounded up to the next $10,000 (`cashToTake` in userscript/src/util/profit.js).
  Needs the carry limit; the carry box now shows even without a market value. Note warns cash abroad can be mugged.

## Cron CPU (Free limit 10 ms) — measured 2026-09-24
- Before: median 5 ms (evening of 09-23) rising to 8 ms; predictions+Prometheus(+snapshot) minutes 21 ms.
- Heavy jobs split onto their own minutes (commit 90a8c26). After (26 runs): YATA-only 6.9 ms ✅,
  Prometheus (every 5 min) 11 ms ❌ → now polled every 15 min (v0.15.1), prediction logging (every 15 min) 14–16 ms ❌, hourly market prices 24 ms ❌.
  About 1 run in 3 still goes over. No run has been killed yet (all "success").
- Local profile: warm runs ~2 ms, first run in a fresh process ~20 ms → cold starts are a big part.
- Duplicate guard: 0 skipped saves in 10 live runs. Earlier gaps 03:06–03:16 and 13:57–14:08 were YATA
  failing (cron ran, saved nothing), not cron stops; health message reworded to say so.
- Options: poll Prometheus every 15 min (it only feeds research data), trim prediction logging, or
  Workers Paid ($5/month) which lifts the cron CPU limit to 30 s.

## Duplicate-rows incident (2026-09-24)
- Two recorder runs sometimes processed the same YATA report → doubled rows. Fixed with a save-if-unchanged
  guard (commit 8523df8, live in version 5f6bb3c5 — checked in the downloaded live code).
- Cleaned up the same day: 295 feed_runs, 72 prediction_log, 20 published_predictions, 42 doubled restocks
  on 18 shelves (shelf_stats). Deleted rows + old shelf_stats saved in `data/dedupe-2026-09-24/` (git-ignored).
  D1 restore point before the cleanup: bookmark in `data/dedupe-2026-09-24/RESTORE_POINT.txt` (Time Travel keeps 7 days).
- Accuracy numbers and the landing backtest from earlier that day included the duplicates; re-run
  `node scripts/landing-backtest.mjs` for clean figures.
- **Cron stopped 16:24:20 → 17:19:03 UTC (~55 min, cause unknown).** Cloudflare's cron history
  (GraphQL `workersInvocationsScheduled`) showed no runs at all, no errors, no status-page incident. Came back
  ~5 min after `npx wrangler triggers deploy` (run from `worker/`). First run back: 49.5 ms CPU (Free limit 10 ms).
  **Gap in monitoring:** the health check runs inside the cron, so a stopped cron raises no alert. Next: an
  outside check — BUILT in v0.14.0 (admin banner + one desktop notification per outage). Also watch how often runs are
  `raced` (the 17:21 run didn't save state) and why cron CPU rose to 14–26 ms before any of that day's deploys.

## Known small issues
- API-key box is `type=password`; password managers may pop up over it.
- `@cloudflare/vitest-pool-workers` bundles an older wrangler that warns about `ratelimits` (harmless).
- One unexplained failure of the full `npm test` run on 2026-09-23; didn't recur in 3 later runs.
- **CAUSE FOUND 2026-09-25:** the ruflo-core plugin's PostToolUse hook (`ruflo-hook.cjs`) passes every Bash command
  to `npx ruflo` through cmd.exe (`shell: true`), and cmd.exe runs the `>`, `|`, `&&` inside it for real. That
  truncated `userscript/src/main.js` and `torn/pages.js` (restored from git) and made junk files (`44`, `20`, `{}`).
  Until it is switched off: check `git status` before committing; commit files by explicit path.
- A click landing mid-redraw can be lost (seen once right after page load; not proven). Redraws were reduced;
  if it recurs, stop rebuilding the list on every render.
