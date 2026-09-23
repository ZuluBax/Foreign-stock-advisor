# Deployment (Cloudflare)

## Why Cloudflare Workers Paid ($5/month)

The recorder runs every minute and writes about **290,000 D1 rows a day** (all 232 shelves,
both feeds; measured 2026-09-23). That's about 9M a month.

| | Workers Free | Workers Paid ($5/mo) |
|---|---|---|
| D1 rows written | 100,000/day, and since 2026-09-01 **all D1 queries on the account fail** once exceeded | 50M/month included |
| CPU per cron run | 10 ms | 30 s |
| D1 storage | 5 GB | 5 GB included, then $0.75/GB-month |

Storage grows about 10 MB/day (~4 GB/year), so year one should cost the flat $5/month.

Alternatives considered: a small VPS with SQLite (similar price, but a server to patch and back up),
or the home PC (free, but gaps whenever it's off, which ruins restock timing data).

## One-time setup (owner)

1. Cloudflare dashboard → Workers & Pages → Plans → upgrade to **Workers Paid**.
2. Refresh wrangler's login (the current token lacks `d1:write`): `npx wrangler login`

## Deploy (after the two steps above)

```bash
cd worker
npx wrangler d1 create tfsfa                  # copy the database_id into wrangler.jsonc
npx wrangler d1 migrations apply tfsfa --remote
npx wrangler secret put API_KEY_PEPPER        # paste a long random string
# set "COLLECTOR_ENABLED": "true" in wrangler.jsonc
npx wrangler deploy
```

## Check it's working

```bash
npx wrangler tail                              # live logs; feed errors are logged as warnings
npx wrangler d1 execute tfsfa --remote --command "SELECT provider, COUNT(*), MAX(first_seen_at) FROM feed_runs GROUP BY provider"
```

Cloudflare dashboard → D1 → tfsfa → Metrics shows rows written per day. Expect ~290k.

## Pull history down for the benchmark

```bash
node scripts/export-d1.mjs
npm run benchmark -- --data data/d1
```

## Roll back / stop

- Stop recording: set `COLLECTOR_ENABLED` to `"false"` and `npx wrangler deploy`.
- Bad code deploy: `npx wrangler rollback`.
