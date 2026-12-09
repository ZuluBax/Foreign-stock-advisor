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
  Account box for allow-listed players (`TESTER_TORN_IDS`, currently the owner and one tester) flips their own plan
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

- **v0.28.0 (2026-11-15) — "landed 13 min before the restock" (owner, Japan Xanax).** Replayed ~1,200 real Xanax
  restocks: the guess is unbiased and no other predictor beat it (Torn's wait after a sell-out is random in ~110–130
  min); the misses are late-skewed and Japan Xanax now sells out in ~3–4 min. Changes: Xanax bias shift OFF
  (`BIAS_SHIFT_ITEMS: ""`), landing aim = latest within 3 points of the best, slow-selling shelves (stock 30+ min)
  may aim up to +10. Xanax walk-forward: got 43% -> 51%, early 42% -> 32%, sold out 15% -> 16%. Details:
  docs/prediction-model.md. Old installs still clamp the aim at +5 until they update (harmless).
  **Re-check in ~2 weeks:** `node scripts/landing-backtest.mjs 206`.
  Same release: ⏱ **"Max wait abroad"** setting (owner, max 20 min, default don't wait): server sends an aim per
  choice (`prediction.aims`), the panel uses the player's. Xanax walk-forward: got stock 52% -> 67% (5 min) ->
  76% (10) -> 80% (20), typical wait 2–5 min. Discord bot (2026-11-17, owner chose a per-command option, not a
  role): optional `wait` on `/restock` and `/besttrips`; a Remind-me button keeps the wait (5th part of its id,
  `discord_reminders.max_wait_min`, migration 0009) so the DM answer uses it. Needs `npm run discord:register`
  and `npm run discord:channels` (guide line) after the Worker deploy.
  **v0.28.1** (owner bug report 2026-11-16, "it's not showing when to leave"): **missed restocks**. (Userscript 0.28.0 was
  uploaded to GreasyFork before the Worker was deployed: harmless, its Max wait falls back to "don't wait" on the old server.) Japan Xanax
  sells out in 1.5–5 min, so a restock can come and go between checks; the spell then outlasts every usual wait and
  the models returned nothing (Japan ~48 h in total). Now: past the longest wait = "overdue, any minute"; past 1.3x
  the usual = assume a missed restock and predict on from it (MISSED_RESTOCK in models.ts, max 3 steps, wider
  window, confidence never HIGH, card says so). These guesses are NOT logged/scored. Japan walk-forward: 18 of 27
  within ±15 min (was: no prediction). Canada weaker (13 of 40). **Re-check later:** is "overdue" at 1.3x right?
- **Maintenance 2026-11-10** (no version bump; userscript unchanged, GreasyFork stays 0.27.0):
  - Health check first: all tests passed, live API and recorder fine, GreasyFork version = repo version.
  - `npm audit` 13 -> 0 (dev tools only, nothing shipped to players): vitest 3 -> 4.1, happy-dom 18 -> 21,
    wrangler 4.20 -> 4.159, `@cloudflare/vitest-pool-workers` (deprecated) -> its renamed successor
    `@cloudflare/vitest-plugin` 1.6. The new plugin has no `fetchMock` (-> `worker/test/fetch-mock.ts`) and no
    automatic per-test storage (-> `reset()` + migrations before each test in `worker/test/apply-migrations.ts`).
  - `worker/src/index.ts`: pass-through routes now `await` their handler. The new plugin flagged instant
    rejections (bad-request 400s) as unhandled; the replies were already correct. Commit 79d893b.
  - Worker deployed (version 7e6db7a1) with `wrangler deploy` only; live checks passed and the recorder kept saving.
  - `ALERT_WEBHOOK_URL` set again (it was missing after the 2026-11-05 secret changes); test message reached Discord.
  - `LEGACY_PLAN` removed (commit ff67373, worker 39d33869): sign-in and `/api/user` send only
    `{ tornUserId, isAdmin }`. Installs still on v0.25.x hide predictions again until they update.
  - Follow-ups done the same day: worker tests use `env` / `exports.default.fetch` from `cloudflare:workers`
    (the `cloudflare:test` versions are deprecated); esbuild + workerd install scripts denied in
    `package.json` `allowScripts` (they only download a binary npm already installs; deny = no warning, less
    risk; approve one only if its binary goes missing); wrangler's D1 "config differs" warning documented as
    expected in `docs/deployment.md` → Deploy (can't be fixed without breaking the `tfsfa` commands).
  - Tests now: 188 userscript + 74 engine + 166 worker.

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
3. ~~**Xanax payments**~~ **REMOVED in v0.26.0 (2026-10-07): everything is free.** History kept below for the record.
   **Xanax payments — BUILT (v0.8.0), switched OFF.** Torn staff said item payments are OK (2026-09-23;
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
- **v0.28.3 (2026-12-09, owner request):** the closed-panel 🌎 button can be dragged anywhere (arrow keys too) and
  remembers its spot (`panel.launcherX/Y` in prefs). Userscript only, Worker unchanged. Upload to GreasyFork.
- **v0.28.2 legal/privacy/accessibility pass (2026-12-09), NOT released yet.** Full privacy notice `docs/PRIVACY.md`,
  report `docs/COMPLIANCE.md`, expired sessions deleted daily, players deleted 30 days after last use, old Premium
  data removed (migration 0010, runs with `npm run release`), panel contrast/label/target-size fixes, max-wait claim
  corrected. Owner steps (in order): `npm run release` (Worker), upload the GreasyFork build + paste
  `docs/greasyfork-description.md`, `npm run discord:channels`, add the privacy URL in the Discord Developer Portal,
  then the open decisions in `docs/COMPLIANCE.md` (inactive player deletion, ICO self-assessment).
- **Discord community server + bot (FSA)** — **LIVE since v0.27.0 (2026-10-16)**: 5 commands, country channels,
  daily limit + ⏰ Remind me, YATA verification (works since 2026-10-17), Pi presence service. Owner setup done
  except: optional step 4 (untick Manage Channels, mod role ids), check Torn's rules on bots, pick 1–2 mods.
  Next for Claude: private beta, then paid extra requests (waiting on Torn staff), v2 shared role-ping alerts.
  **Details: "⏸ Where we left off" + "Owner to-do" in `docs/discord-plan.md`.**
- Collect ≥ 1–2 weeks, then read the benchmark and pick/weight models per item.
- Ensemble weighted by measured accuracy per shelf; depletion model ("still in stock when I land?").
- ~1 day in: pull real Xanax cycle counts per country and give dated estimates for LOW/MEDIUM/HIGH confidence.
- Share the script (Free plan) with ~5 testers for feedback (feed owners have approved).
- Before GreasyFork: licence holder name in LICENSE (now "Lord Zulu", set 2026-12-04), privacy note,
  TornPDA support (built v0.19.0 — test in the app), @homepageURL/@supportURL.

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
  and sold out in 8–9 min. Result: **HIT.** Real restock ≈17:34 TCT (empty 17:33:37, 1,797 at 17:34:52);
  owner landed 17:36 TCT (~2 min after, inside +1..+4) and saw 1,458 in stock. The 2-restocks-ahead plan
  was spot on even though the batch in between (15:27) came ~7 min later than the raw guess.
  Note: the 15:27 batch sold out in ~4 min (1,142 seen 15:28, 0 at 15:32) — sell-outs are getting faster.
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

## Everything free: Premium removed (v0.26.0, 2026-10-07) — owner decision — RELEASED 2026-10-15 (worker c6307dc5, GreasyFork 0.26.0)
- **From now on release with `npm run release`** (scripts/release.mjs, 2026-10-15): tests → build → deploy → live
  check → commit + tag, then upload the file on GreasyFork by hand. Made so the Worker can't be forgotten again.
- Every feature is free for everyone, signed in or not. Sign-in only for trip reports and admin.
- Server: no `PREDICTION_ACCESS`, `FREE_PREMIUM_UNTIL`, `TESTER_TORN_IDS` or payment vars any more. `/api/item` and
  `/api/predictions` are public (`Cache-Control: public, max-age=60`). Deleted `collector/payments.ts` and `routes/tester.ts`
  (`/api/tester/plan` is now 404). Admin "Users" shows the total only; payments section gone.
- Kept on purpose: the `subscriptions` table and the `payments` collector_state row (unused, no migration needed);
  `LEGACY_PLAN` in `worker/src/auth/sessions.ts` tells v0.25.x installs they're "premium" so they unlock everything
  until they auto-update. **Remove `LEGACY_PLAN` around mid-November** once GreasyFork installs are on 0.26+.
- Script: no Premium labels, plan line, tester buttons, payment box or free-period banner. `@antifeature payment` removed.
- **Release order matters: deploy the Worker FIRST, then upload 0.26.0 to GreasyFork.** v0.26 against the old Worker
  would show "Not enough history" and a predictions error to anyone not Premium.
  1. ✅ 2026-10-15: deployed (c6307dc5); `/api/predictions` answers 200 without sign-in. Found because the owner saw
     no restock ETA / leave time: the live Worker was still the Premium-gated one while signed out.
  2. `API_BASE=https://tfsfa-api.flightadvisor.workers.dev node scripts/build-userscript.mjs --release` → upload `dist/…user.js`.
  3. Paste `docs/greasyfork-description.md` into the GreasyFork description (Premium/Xanax sections removed).
  4. Optional: rotate/delete the never-used Limited key if one was made for `TORN_PAYMENT_KEY` (`wrangler secret delete TORN_PAYMENT_KEY`).
- Rollback: `npx wrangler rollback` brings back Premium gating. Fine before the script upload; after it, v0.26 users would lose predictions, so roll the script back too.

## Recorder alert tells "YATA down" from "cron stopped" (v0.25.2, 2026-10-02) — owner bug report — worker LIVE (0ca53a64), GreasyFork upload pending
- Alert "Last recorded 5 min ago, run triggers deploy" fired at ~12:57 UTC. Cloudflare cron history showed the cron ran every
  minute (1–2 ms CPU); YATA was failing 12:52–13:02 UTC. A triggers deploy would not have helped.
- The recorder saves its state every run even with no new reports, so "nothing saved" = cron stopped OR the YATA request failed.
  `/api/stock` now returns `recorderFeedFailingSince` (health row `failingSince.yata`); the admin alert and banner say
  "⚠️ YATA feed not answering … nothing to do" in that case (`recorderDownMessage` in userscript/src/services/recorderWatch.js).
- Limit: if the cron stops during a YATA outage, failingSince stays frozen and the YATA wording sticks — the message says
  "still down after an hour? run triggers deploy".
- Also seen: YATA gaps of 10–40 min nearly every night ~03:00 UTC since 2026-09-25 (health events). Harmless, small history hole.
- Cron history check (needs wrangler login): GraphQL `workersInvocationsScheduled` with the token from `npx wrangler auth token`.

## Per-shelf landing aim + player restock sightings (v0.25.0, 2026-09-29) — owner request — worker LIVE (e0d1d6d4), migration 0007 applied, on GreasyFork
- Owner picked "land where stock was found most often" (cap +5 min) and "learn from players' shop pages".
  Details and numbers: docs/prediction-model.md. Walk-forward: got stock 39% -> 52% (all shelves), Xanax 41% -> 45%.
- Live aims on 2026-09-29 (Xanax): Japan +1 (35%, 46 guesses, after the −4 min bias shift), South Africa +5 (30%, 23);
  Canada and UK too few guesses -> +5 fallback. Chances are low: the guesses themselves are the limit.
- Best trips reads a 2,000-row sample across all shelves, so a quiet shelf may show +5 there while its item card
  shows a measured aim. Harmless for now; fix by caching aims if players notice.
- Sightings: script re-reads an open shop every 15 s (SHOP_RECHECK_MS in main.js) so "still 0" stays fresh.
  Trust rule (owner): used only when the feed saw the same restock.
- **v0.25.1 (worker 84748596): admin view of unused sightings** — 📊 Admin → Restock sightings: counts + newest 20
  unused, each with why (classifySighting in collector/sightings.ts): waiting for the feed (<30 min old), times too
  far apart (>5 min), feed restock N min away (<=10), or ⚠️ no feed restock nearby = possible restock bought out
  between feed reports (the suspected cause of 30+ min "late" misses). 0 sightings so far: needs players on 0.25.x.
- Sell-out sightings (stock -> 0) would sharpen shelf lives the same way. Not built.
- Privacy wording updated in the panel (TOS box + switch label) and docs/greasyfork-description.md: paste on upload.

## "Restocked" alerts only in the country you're in (v0.24.2, 2026-09-29) — owner bug report — on GreasyFork
- Owner: in Torn (not flying) a "restocked" alert is useless: the shelf is sold out again before you could land.
  Now 🟢 restocked only fires for a watched item in the country you're standing in (`abroadIn`); in Torn you get
  only "time to leave" (Premium). Also none for another country when you're abroad.
- Trade-off: Free players in Torn now get no alerts at all (time to leave is Premium). Fine while Premium is free
  for everyone (to 31 Oct 2026); revisit when that ends.

## Item categories filter (v0.24.0, 2026-09-29) — owner request — worker LIVE (64e1e69e), on GreasyFork (with 0.22–0.23)
- Chips under the stock filter: All + only the categories that country sells. Owner's list: Plushies, Flowers,
  Drugs, Weapons, Temporary, Defensive, Other. Saved pick in prefs `category`; a pick the country doesn't sell = All.
- Source: the hourly Torn /torn/items call the Worker already makes (no extra Torn calls). Mapping checked against
  Torn's OpenAPI spec 2026-09-28: type Weapon + sub_type Temporary = Temporary, other Weapon = Weapons,
  Armor = Defensive, Plushie/Flower/Drug as named, everything else = Other. `itemCategory` in worker/src/collector/market.ts.
- Needs TORN_MARKET_KEY (already set). Without categories the chip row simply doesn't show.

## "Restock soon" alert when already abroad (v0.23.0, 2026-09-28) — owner request — on GreasyFork
- Owner: once landed in Japan, an alert ~10 min before the restock gives time to get the cash to buy. Premium
  (needs the prediction), watched items only, only for the country you're standing in, once per empty spell.
  `HEADS_UP_MIN` in alerts.js. "Time to leave" is skipped for that country (you're already there).
- "Standing in" = the last trip-log entry is a landing there (shop page seen), under 6 h old (`abroadIn` in
  tripLog.js). The 6 h cap is because a trip home isn't always logged.
- Aims at the prediction's middle; restocks can come ~5 min either side, so the alert can arrive ~5–15 min ahead.

## While flying: no restock alerts, only the landing country (v0.22.1, 2026-09-28) — owner bug report — on GreasyFork
- Owner: "restocked" alerts while in the air are wasted (nothing can be bought). Now paused while the flight is in
  the air (`inAir` in alerts.js); the shelf is still tracked, so a mid-flight restock does not alert late after landing.
  **v0.24.1 (2026-09-29, owner):** "time to leave" alerts pause while flying too (no one can take off mid-flight);
  the prediction isn't fetched during the flight either.
- Flying abroad: the panel locks to the landing country (no country picker, no Best trips) until landing time
  (`flyingAbroadTo` in flightTracker.js). Flights home and flights to a not-yet-known city stay unlocked.
- Limit: we only know about a flight once Torn's travel page has been seen during it (same as the ✈ in-air box).

## Best trips: still in stock when you land, top 10 (v0.22.0, 2026-09-27) — owner request — worker LIVE (d59e8287), on GreasyFork
- Best trips now lists the 10 most profitable items (profit/hour) that should still be on the shelf when you land
  if you leave now. In-stock AND predicted-restock rows need chanceStillStocked ≥ 70% (MIN_LANDING_CHANCE in
  userscript/src/util/bestTrips.js), from each shelf's recent stock lives. Why: Japan Xanax sold out in ~1.5 min
  after some restocks (26–27 Sep), so "in stock now" sent people to empty shelves.
- Owner decisions: 70% cut-off (the item card's green band); shelves with too little history are shown flagged "?"
  after all checked rows; the sell-out check is free for everyone (new public GET /api/shelf-lives, 5-min shared
  cache, ≤ ~60k D1 reads/day). Shelves with no sell-out on record count as "steady" (never run out).
- Watch: "steady" is only as good as our history (records began 2026-09-23).

## Funny error messages (v0.21.1, 2026-09-26) — owner request — LIVE (worker 1c8c0633, GreasyFork 0.21.1)
- Panel load errors show a Torn-style joke headline with the real reason underneath in small print
  (`userscript/src/ui/oops.js`: 404 flew to Mexico, 5xx mugged abroad, 429 breather, 401 passport control,
  no connection = lost signal). "Collecting data" stays plain. A browser on a wrong server address gets a
  friendly 404 page (`notFoundPage` in worker/src/index.ts); the script still gets JSON.

## Free Premium for the faction until 31 Oct 2026 (v0.21.0, 2026-09-26) — LIVE (worker 3204eacb, GreasyFork 0.21.0)
- Owner decision: every signed-in player is Premium until `FREE_PREMIUM_UNTIL` ("2026-10-31T23:59:59Z" in
  worker/wrangler.jsonc). Ends by itself. Panel: banner for players not signed in; plan says "free for everyone".
  Trip reports (automatic on landing) replace asking players for manual logs.
- Known limit: during the period a tester's "view as Free" still shows Premium.
- **Capacity (measured 2026-09-26):** D1 read 1,558,275 rows in 24 h with 1–2 players (free limit 5M/day), mostly
  /api/item every 30 s (~450 rows each). v0.21.0 re-reads item details every 5 min (live stock still from the
  30 s list) — about 10x fewer item reads. Rough ceiling now ~30 players with the panel open all day on the free
  plan (D1 and Workers' 100k requests/day). If the faction push goes past that: Workers Paid, $5/month (owner
  decision). Watch `npx wrangler d1 info tfsfa` (rows_read_24h) after sharing.
- Market averages (v0.19): 15 of 15 identical to market_value to the dollar (19:23 TCT). **Owner 2026-09-26: keep
  them for now.** Re-check in a few days (📊 Admin → Market prices); if still identical, suggest switching off. Was: if still identical after ~1 h of
  batches, switch them off (30 Torn calls/hour for nothing).

## Ideas from Travel Stock Alert (GreasyFork 572795, MIT, read in full 2026-09-26) — v0.20.0, script only
- **Instant restock alert from the shop page** (`alerter.onShopPage`, called from main.js when the page's numbers
  change): a ⭐ item going 0 -> in stock on the page you have open alerts at once (~1 min before the feed).
  10-min quiet window per shelf so the feed catching up doesn't alert again. The page can't tell blips.
- **Alerts stay on screen** until clicked (no GM_notification timeout; `tag` keeps them through a reload,
  per Tampermonkey's docs), clicking focuses Torn. ⚙ Settings → **Send a test alert**.
- **Travel page read on every page change**, not only at load (fix for Torn switching to the travel page
  without a reload; not confirmed that Torn does this — the fix is harmless either way).
- **Answered (owner, 2026-09-26):** Torn's shop DOES update stock without a reload (Japan Xanax counts down as
  it sells). So the panel and the instant alert follow the page live while the player is in the shop.
- Not taken: its `data-tt-*` selectors (added by TornTools, per our own torn-pages.md notes), watch list UI.

## Ideas from Torn Travel Companion (GreasyFork 596950, MIT, read in full 2026-09-26) — v0.19.0, CODE DONE, NOT DEPLOYED
1. **Chance of stock when you land** — `prediction-engine/src/depletion.ts`. Server sends `stats.shelfLives`
   (minutes stock lasted after the last 10 restocks, incl. the newest if it already sold out); the panel works
   out the chance with the player's own flight time, newest lives weighted most (0.7 per step back: Tourism
   Day made Japan Xanax lives drop from ~15 to ~1.5 min). Shown for "leave now" (in stock) and "land +1"
   (with the prediction). Lives are only ~1-min precise (feed updates). Not yet in ✈ In the air or Best trips.
2. **"In stock X% of the time"** — `inStockShare`, item detail row, red under 25%. Needs 5 full cycles.
3. **Item Market averages** — `worker/src/collector/market.ts`: every 10 min, 5 calls to Torn
   `/v2/market/{id}/itemmarket` (Public key, verified in Torn's OpenAPI spec) for the 30 most profitable foreign
   items, stalest first; used for 3 h, else Torn market value. Torn doesn't document how `average_price` is
   computed: **owner to compare the two in 📊 Admin → Market prices** before trusting it.
4. **Torn PDA** — `userscript/src/services/pda.js`. Checked against PDA's own README/GMforPDA: the placeholder
   is the string `###PDA-APIKEY###` (the other script's `PDA_API_KEY` is not what PDA's docs say). One-tap
   sign-in button (never automatic). PDA stores GM values in torn.com localStorage (readable by other scripts)
   — warned in the panel and the GreasyFork description. PDA turns GM_notification into a confirm() box.
   **Not tested on a real phone yet** — needs the owner to install it in Torn PDA.
Not taken: their predictor (last restock + median gap = our interval-median baseline, 0% window hits), ticket
cost editor, category filter, company +5 slot, manual Tourism Day box, languages, remote kill switch.

## Narrower 95% windows + fair scoring (v0.18.0, 2026-09-26) — deployed 5bc34dc5 — CODE DONE, WORKER NOT DEPLOYED YET
- Owner: "try close that window as much as possible" while keeping 95%. Found (34k feed rows): 14% of recorded
  waits are odd. Short ones (<1/4 of the shelf's usual, 161 seen) are false 0s in the feed (China 276:
  7,034 -> 0 -> 6,147 in a minute). Long ones (>1.7x) are ~2x with no stock seen in between: a restock bought
  out between our one-minute checks. Both stretched the windows.
- New window (models.ts `fromEmptyDurations`): odd waits dropped (`ODD_SPELL`), then shortest..longest clean
  wait + `windowPadPerSample` (2) x range / n each side. Replayed on 1,357 real restocks through the real code:
  **right 96.2%, typical width 12.5 min** (old 2.5–97.5% quantiles: really 86.9%, 16 min, widest tenth 95 min).
  Tried and rejected: middle ± 3 x spread (95.4% but Japan Xanax 51 min wide), narrower-of-both (93%).
  Shelves with <8 restocks seen: ~93%.
- Fair scoring: scores against an odd restock are left out of every track record (`scoredOnRealSpells`:
  /api/item, /api/predictions, /api/accuracy). The restock cycle for long flights drops fake restocks
  (`realRestocks`) and doubled gaps (`restockCycle`).
- Not done: the recorder still SAVES fake restocks (the reads skip them). A recorder-side filter would also
  stop predictions being logged for fake spells — only worth it if the reads' filtering proves not enough.
- **To go live:** `cd worker && npx wrangler deploy`. Undo: `npx wrangler rollback`.

## 95% restock windows, every item (2026-09-26) — deployed 9e75218e
- **Owner decision:** windows target 95% (was 80%), all items. `windowCoverage` in prediction-engine/src/types.ts.
  Confidence labels follow it: HIGH needs ~90%+ window hits, MEDIUM 75%+ (were 80% / 60%), `accuracy.ts`.
- Measured before the change (11,364 scored predictions): shelves with 20+ restocks need ±8 min for 95% (±3 for
  80%); Japan Xanax ±14 min from sell-out. 99% rejected: the last 1% (missed restocks, data gaps) needs hours.
- Wider windows don't move "Leave at" (aims +1 after the middle guess). Real accuracy work is below (honest score,
  score the later-restock guess).
- Deployed 2026-09-26 15:59 UTC (version 9e75218e). First 12 guesses after: 20.6 min wide vs 7.3 before.
- For ~1–2 days after deploy each shelf's "right N of M times" mixes old 80% windows with new 95% ones
  (last 400 scored rows per shelf), so labels may read low until the old rows age out.

## Prediction accuracy — findings 2026-09-26 (next work, not started)
- Score flatters us: half the scored rows were made <15 min before the restock (86% hit). Made 1–2 h ahead: 61%,
  2–4 h: 58%, 4 h+: 30%. Next: score only predictions made ≥ the player's flight time ahead, one per restock.
- Tested and NOT better than the plain median of past empty spells: time-of-day, last spell, last-3, blends.
  The 3 empty-* models are all ~75%. Japan Xanax empty spell 108–132 min: Torn's own randomness.
- Long flights (Japan Airstrip 2h29m > ~2h empty spell) rely on the later-restock guess, which is never scored.
  Next: log + score it, then try "next restock + typical time on shelf + typical empty time" vs the median gap.
- 4 h+ predictions were 87 min late (median) — suspected missed restocks between polls; not checked yet.

## Aim +1 instead of +3 (v0.17.0, 2026-09-26)
- **Owner decision:** "Leave at" and "time to leave" alerts aim to land **+1 min** after the predicted restock,
  always (not just on event days). Window unchanged: any leave time landing +1..+4 is still "go".
  `LANDING_WINDOW.aimMin` in prediction-engine/src/flight.ts. Trigger: the 1-minute Japan Xanax sell-out below.
- Known trade-off (flagged to owner): 2026-09-24 backtest got stock 46% at +1 vs 55% at +3, because a restock
  that comes later than guessed leaves a +1 lander waiting abroad. Re-run `node scripts/landing-backtest.mjs 206`
  in a week (after Tourism Day, leaving those days out) and show the owner the +1 vs +3 numbers again.

## Tourism Day (26–28 Sept, double carry) — plan agreed in part, not built yet
- Confirmed: panel carry limit read 56 today (normally 28). Guides: "generally between 26 and 28 September",
  capacity doubled. Exact start/end: Torn API `/v2/torn/calendar` (Public key; some events use each player's own
  start time, `fixed_start_time: false`) — not read yet, no key on this PC; the Worker's TORN_MARKET_KEY can.
- Planned: (1) Worker reads the calendar daily and stores event windows; (2) scripts leave event days out by
  default; (3) later-restock cycle ignores event days; (4) panel note during the event + remember the normal
  carry limit so "Cash to take" isn't doubled after the event ends (money risk until the next shop visit).

## Panel showed 2,334 Xanax, shop had 0 (v0.16.5, 2026-09-26)
- Owner bug (Japan, Airstrip, screenshot at 13:33:20 TCT): panel said 2,334 "Updated 1m ago · 13:32:10", shop showed 0.
  Real data (feed_runs jap/206 + trip_reports id 3): YATA 0 at 13:31:09 → **2,334 at 13:32:10** → 0 at 13:33:12.
  Owner departed 11:03:47, landed 13:32:47, shop showed **15** at 13:32:48. The whole restock sold out in ~1 minute.
  The panel was right about the feed; the feed was simply behind the shop.
- Fix: while the player is in a foreign shop, the panel uses the stock read off Torn's page (the same read-only
  read the trip reports already do, no extra requests): list, item detail and "From the shop you're in · HH:MM TCT".
  Newest wins: page numbers are dated when they first appear/change, so a page left open stops overriding once
  the feed has something newer (`observeShop` / `withPage` in userscript/src/services/stockService.js).
  **Answered (owner, 2026-09-26):** the shop updates stock live without a reload, so the panel follows it
  while the player is in the shop.
- **For the owner to decide (not changed):** this restock lasted ~1 min, so the +3 landing target would have got
  nothing, and even +1 only just caught the last 15. Earlier today's 1,429 restock lasted ~4–6 min. One case only —
  run `node scripts/landing-backtest.mjs 206` after a few more days and look at how fast Japan Xanax sells out now.

## Panel showed sold-out stock for 2 min (v0.16.4, 2026-09-26)
- Owner bug: landed in Switzerland, panel said Chamois Plushie 14 at 09:28 BST (08:28 TCT), shop had 0; panel
  took ~2 min to show 0. Real data (feed_runs, swi/273): YATA last saw stock 08:27:01, recorder saw 0 at 08:28:05 —
  the server was ~1 min behind, the PANEL added up to 2 more: 60 s timer + browser reusing /api/stock (max-age=60).
- Fix: panel refreshes every 30 s via stock.refresh() (unique URL, no cache); panel and alerts share a fresh copy
  younger than 20 s, so at most ~2 stock requests/min per open tab. Panel lag now ≤30 s on top of the server's ~1 min.
- Workers Free = 100k requests/day: one player with the panel open all day ≈ 2,900. Fine now; watch it if users grow.
- Still left: YATA's own delay + our 60 s recorder poll. Idea (owner decision): while the player is IN a foreign
  shop, read the real stock off Torn's page (read-only, no extra requests) and show that instead — zero delay.

## Trip report retention (v0.16.3, 2026-09-25)
- Owner decision: trip reports are deleted automatically after **28 days** (cron, once a day at 03:11 UTC,
  worker/src/collector/retention.ts). Stated in the panel key box, the @antifeature text and the GreasyFork
  description ("About the tracking label") — change all of them together. Any analysis that needs longer than
  28 days must keep its own anonymous summary, not the raw reports.

## Faster restock alerts (v0.16.1, 2026-09-25)
- Owner bug: Japan Xanax restocked ~18:34 BST but the 🟢 restocked alert came ~18:36. Stacked delays: YATA saw it
  ~40 s after Torn, recorder polls YATA every 60 s, the script cached the stock list 60 s, alerts checked every 60 s,
  and /api/stock says max-age=60 (browser may reuse it). Fix: alerts check every 30 s and start each check with a
  fresh read (stock.refresh(): unique ?t= URL, skips every cache). Left: YATA delay + 60 s recorder poll (~1 min typical).
  Browsers can still slow timers in hidden tabs to about once a minute.

## Flight tracker + trip reports (v0.16.0, 2026-09-25)
- Owner idea. **✈ In the air** box at the top of the panel while a flight is up (+10 min after landing):
  landing time + countdown, and for the item shown (Premium) 🟢 lands 1–4 min after the restock /
  🟠 early / 🔴 late, against the nearest projected restock (`flightCheck` in userscript/src/services/flightTracker.js).
- Only knows about a flight once the player opens Torn's travel page mid-flight (read-only, as before).
  The flight page names CITIES; cities come from the Travel Agency list ("Japan - Tokyo", every destination),
  or from the first landing after a flight. Method + departure come from the Agency pick just before leaving.
  Not verified yet on the live site: the in-flight "Torn to <city>" text for outbound flights (only
  "Zurich to Torn" observed) — the code reads whatever city is shown, but check it on the next flight.
- **Trip reports** (owner: keep locally AND send): on landing, POST /api/trips (signed-in, validated, 60/day cap,
  same-landing dedupe) -> D1 `trip_reports` (migration 0006, applied 2026-09-25). "Share trip reports" switch in
  ⚙ Settings → Your trips, on by default. Failed sends retried for up to 6 h (tripReporter.js).
  Declared `@antifeature tracking` (GreasyFork: "custom tracking code that reports user activity to the script
  author" must be declared) + privacy text updated. Worker deployed (063ec848).
- Next: use trip_reports to score "did the leave-at advice work" per real trip (replaces owner's manual reports).
- Not done (owner decision needed): tracking a flight WITHOUT opening the travel page needs a Minimal-access key
  kept in the browser (Torn /v2/user/travel) — changes the promise "key not kept in your browser".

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
- One unexplained failure of the full `npm test` run on 2026-09-23; didn't recur in 3 later runs.
- **CAUSE FOUND 2026-09-25:** the ruflo-core plugin's PostToolUse hook (`ruflo-hook.cjs`) passes every Bash command
  to `npx ruflo` through cmd.exe (`shell: true`), and cmd.exe runs the `>`, `|`, `&&` inside it for real. That
  truncated `userscript/src/main.js` and `torn/pages.js` (restored from git) and made junk files (`44`, `20`, `{}`).
  Until it is switched off: check `git status` before committing; commit files by explicit path.
- A click landing mid-redraw can be lost (seen once right after page load; not proven). Redraws were reduced;
  if it recurs, stop rebuilding the list on every render.
