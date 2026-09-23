# Torn Foreign Stock Flight Advisor (TFSFA)

Userscript + Cloudflare Worker that shows Torn foreign-market stock and, later, predicts
restocks and tells a player when to **start** their flight. Informational only: it never
travels, buys, sells or loads Torn pages by itself.

Full product spec: `docs/spec.md` (the original brief). Where things stand: `TODO.md`.

## Layout

| Path | What |
|---|---|
| `userscript/src` | Panel UI, config (destinations/items), storage, API client, stock providers |
| `userscript/test` | Vitest tests (config, time, provider, prefs, API client, panel DOM) |
| `worker/src` | Cloudflare Worker: `/api/health`, `/api/config`, `/api/auth/validate`, `/api/user` |
| `worker/test` | Worker tests against a real local D1 (vitest-pool-workers) |
| `prediction-engine/src` | Restock detection, prediction models, walk-forward backtest (see `docs/prediction-model.md`) |
| `database/migrations` | D1 schema (source of truth) + seed config |
| `scripts/collect.mjs` | Records YATA + Prometheus feeds to `data/` once a minute |
| `scripts/benchmark.ts` | Scores our models vs simple timers vs Prometheus on recorded history |
| `scripts/build-userscript.mjs` | Bundles the userscript into one readable `.user.js` for GreasyFork |
| `scripts/dev-harness.mjs` | Fake Torn page + Torn API stub for local end-to-end testing |

## Commands

```bash
npm install
npm test                       # userscript + worker tests
npm run build                  # dist/torn-foreign-stock-advisor.dev.user.js (talks to 127.0.0.1:8787)

# Local end-to-end
cp worker/.dev.vars.example worker/.dev.vars   # then set a long random API_KEY_PEPPER
(cd worker && npx wrangler d1 migrations apply tfsfa --local)
npm run dev:worker             # Worker on :8787
node scripts/dev-harness.mjs   # open http://127.0.0.1:5173, sign in with DEVdevDEVdev0001
```

## Security model (short)

- The Torn API key is sent once to `/api/auth/validate`, checked with Torn (`/v2/user/basic`,
  key in a header), stored only as `HMAC-SHA256(pepper, key)`, then **discarded**. The
  script keeps only our session token (GM storage, never the DOM).
- Session tokens are stored server-side as SHA-256 hashes; 30-day expiry.
- Premium is derived server-side from `subscriptions` only. The userscript can't claim it.
- No secrets in the userscript. `API_KEY_PEPPER` is a Worker secret.

## Licence

MIT — see `LICENSE`. Bundled flag images are Twemoji (CC-BY 4.0). Stock data from YATA and
Prometheus is used with their owners' permission (2026-09-23) and credited in the panel.
