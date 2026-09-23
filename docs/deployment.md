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
blocks **all D1 queries on the account** once 100k rows/day is passed, and this account also runs
`shaka-control-centre` and `live-solar-system` on D1. 60k leaves them ~40k/day of headroom. Check
their usage in the dashboard (D1 → Metrics) before deploying, and lower the cap if they use more.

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

## Roll back / stop

- Stop recording: `"COLLECTOR_ENABLED": "false"`, then `npx wrangler deploy`.
- Bad code deploy: `npx wrangler rollback`.
