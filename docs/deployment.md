# Deployment (Cloudflare)

## Plan: start on Workers Free (lean mode), upgrade when needed

The recorder checks the YATA + Prometheus feeds every minute. How much it *writes* depends on
`COLLECTOR_MODE` in `worker/wrangler.jsonc`:

| Mode | What's written | D1 rows/day | Plan |
|---|---|---|---|
| `lean` (default) | Every empty↔stocked change (exact to the minute), a snapshot of every shelf's stock + price every 30 min, Prometheus's published predictions | **~35k** (measured locally 2026-09-23) | Workers Free |
| `full` | Every stock/price change from both feeds | ~290k | Workers Paid ($5/mo) |

What lean mode loses: minute-by-minute sell rates and per-minute price moves (30-min snapshots
instead), and the YATA-vs-Prometheus disagreement check (Prometheus stock isn't stored).
Restock timing is **not** affected.

**Hard safety cap:** `DAILY_WRITE_BUDGET` (default 60,000 rows/day across both feeds). When
reached, history writes stop until 00:00 UTC. This matters because since 2026-09-01 the Free plan
blocks **all D1 queries on the account** once 100k rows/day is passed. Since 2026-09-23 this project
has its **own** Cloudflare account ("flightadvisor", id c10ef50a…, set as `account_id` in
`worker/wrangler.jsonc`), so it no longer shares that allowance with the Shaka apps. The cap stays as a
safety net. The same Cloudflare login owns both accounts, so Wrangler needs `account_id` (or
`CLOUDFLARE_ACCOUNT_ID`) to know which one to use.

Free plan CPU limit is 10 ms per cron run. Parsing a feed measured 0.06 ms, so there's room, but
watch `npx wrangler tail` for "exceeded CPU" after the first deploy.

### When to upgrade to full

When we want per-minute sell rates for the "will it still be in stock when I land?" (depletion)
model, or when history plus the other apps get close to the cap. Upgrade = Workers Paid in the
dashboard, then set `"COLLECTOR_MODE": "full"` and `"DAILY_WRITE_BUDGET": "1500000"`, then deploy.

### Rejected: Railway free plan

$1/month credit, 0.5 GB RAM, 0.5 GB volume. An always-on process uses about that much alone,
Railway stops all workloads when credit hits zero, and ~10 MB/day of history fills 0.5 GB in weeks.

## One-time setup (owner)

Refresh wrangler's login (the current token lacks `d1:write`): `npx wrangler login`

## Deploy

```bash
cd worker
npx wrangler d1 create tfsfa                  # copy the database_id into wrangler.jsonc
npx wrangler d1 migrations apply tfsfa --remote
# Set the pepper from a temp JSON file, then delete the file. Do NOT pipe the value into
# `wrangler secret put` on Windows: on 2026-09-23 that silently stored an empty value and
# sign-in failed with "Server is not configured".
node -e 'require("fs").writeFileSync("pepper.json", JSON.stringify({API_KEY_PEPPER: require("crypto").randomBytes(48).toString("base64url")}))'
npx wrangler secret bulk pepper.json && rm pepper.json
# set "COLLECTOR_ENABLED": "true" in wrangler.jsonc
npx wrangler deploy
```

**Expected warning on every deploy** (since wrangler 4.159): "The local configuration ... differs from the
remote configuration", showing `database_name` and `migrations_dir` under `d1_databases`. Cloudflare doesn't
store those two fields, so they always look "different". Harmless: the same database (`database_id`) stays
connected and secrets are untouched. Don't remove them to silence it; the `wrangler d1 ... tfsfa` commands,
migrations and the release script need them. Any *other* field in that warning is a real difference: check it.

## Check it's working

```bash
npx wrangler tail                              # live logs; feed errors and "budget reached" show here
npx wrangler d1 execute tfsfa --remote --command "SELECT provider, json_extract(state_json,'$.writes') AS writes_today, json_extract(state_json,'$.capped') AS capped FROM collector_state"
```

Dashboard → D1 → tfsfa → Metrics: rows written per day. Expect ~35k in lean mode
(plus ~500 once on the first run).

## Pull history down for the benchmark

```bash
node scripts/export-d1.mjs
npm run benchmark -- --data data/d1
```

## Backups (7 days, nothing extra stored)

Owner decision (2026-09-23): keep backups for at most 5–7 days, storing as little as possible.
D1 **Time Travel** does exactly that with zero extra storage: it's always on, free, and on the
Workers Free plan can restore the database to any minute in the **last 7 days**. We keep no other copies.

```bash
cd worker
npx wrangler d1 time-travel info tfsfa                                  # current restore point
npx wrangler d1 time-travel restore tfsfa --timestamp=<UNIX_SECONDS>    # roll back (see warning)
```

⚠️ Restore **overwrites the live database** (everything after that moment is lost) and cancels
in-flight queries. It prints the previous bookmark, so a restore can itself be undone. Before
restoring, set `COLLECTOR_ENABLED` to `"false"` and deploy, so the recorder doesn't write mid-restore.

## Alerts (optional Discord)

The recorder checks its own health every minute (feed failing 10+ min, no fresh YATA reports for
30 min, daily write cap hit, missed runs) and shows problems in the panel's 📊 Admin section.
To also get a Discord message:

1. Discord → your server → a channel's ⚙️ Edit Channel → Integrations → Webhooks → New Webhook → Copy URL.
2. Save it as a secret (from a temp file, never a pipe — see above):
   ```bash
   node -e 'require("fs").writeFileSync("hook.json", JSON.stringify({ALERT_WEBHOOK_URL: process.argv[1]}))' "<webhook url>"
   npx wrangler secret bulk hook.json && rm hook.json
   ```
3. Send a test message. On Windows use Node, not curl: curl through the shell garbles emoji and Discord
   answers 400.
   ```bash
   node -e 'fetch(process.argv[1],{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({content:"Test alert"})}).then(r=>console.log(r.status))' "<webhook url>"
   ```

**Status:** set. Re-added 2026-11-10 after it went missing in the 2026-11-05 secret changes; the test message
arrived. If the URL leaks: delete the webhook in Discord, make a new one, and repeat steps 1–3.

## Live prediction scoring

Every 15 min the recorder logs predictions for empty shelves (only when they move 5+ min) and
scores them when the shelf restocks. See migration 0004 and `worker/src/collector/feeds.ts`.
History recorded before 0004 was loaded with `scripts/backfill-shelf-stats.mjs` + `scripts/d1-run-sql.mjs`
(`wrangler d1 execute --file` fails here with Authentication error 10000; use d1-run-sql instead).

## Roll back / stop

- Stop recording: `"COLLECTOR_ENABLED": "false"`, then `npx wrangler deploy`.
- Bad code deploy: `npx wrangler rollback`.
