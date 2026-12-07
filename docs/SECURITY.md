# Security review

Last full pass: 2026-12-07. Parts: the Cloudflare Worker API (D1 database), the userscript that runs on torn.com, the Discord bot (HTTP interactions on the same Worker), and two helper services on the Pi (`fsa-presence`, `tfsfa-watchdog`). There are no passwords, cookies or payments, so those checks are N/A.

| # | Check | Status | Notes |
|---|---|---|---|
| 1 | Authentication | OK | Players sign in with a Torn API key, checked with Torn. Sessions are random bearer tokens that expire after 30 days (`SESSION_TTL_DAYS`). Write routes (`/api/trips`, `/api/sightings`) require a session. |
| 2 | Hide API keys | OK | Raw Torn keys are never stored: only an HMAC with a secret pepper (fails closed without one). Session tokens are stored as SHA-256 hashes. The bot token and Cloudflare token live in git-ignored `.env` files. |
| 3 | Lock the database | OK | D1 is only reachable through the Worker binding; there is no public database API. |
| 4 | Enforce HTTPS | OK | Cloudflare serves the Worker over HTTPS only. |
| 5 | Hash passwords | N/A | No passwords (see 2 for keys and tokens). |
| 6 | Server-side validation | OK | Bodies are JSON objects up to 8 KB; every field is type- and range-checked (for example sightings: known country, integer item, time window, at most 200 per player per day). |
| 7 | Block XSS | OK | The userscript renders everything with `textContent` inside a shadow root, never `innerHTML`. The API only returns JSON. |
| 8 | Log suspicious activity | OK | Unhandled errors are logged server-side with path and stack; rejected Discord signatures and failed sign-ins return 401/400 and show in Workers Logs. |
| 9 | Lock admin routes | OK | `/api/admin/summary` needs a session whose Torn ID is in `ADMIN_TORN_IDS`; a live request without a session gets 401. |
| 10 | Parameterized queries | OK | Every D1 query uses `prepare(...).bind(...)`; no SQL is built from user input. |
| 11 | Env variables | OK | Secrets are Wrangler secrets or git-ignored `.env` / `.dev.vars`. The Pi `.env` files are mode 600. |
| 12 | Rate limiting | OK | Sign-in uses the Cloudflare `AUTH_LIMITER` binding per IP; sightings are capped per player per day; Discord requests are capped at 20 per player per Torn day; the admin summary is cached for 30 s. |
| 13 | Restrict CORS | OK | No CORS headers, so web pages can't call the API; the userscript uses GM_xmlhttpRequest. Verified live. |
| 14 | Security headers | **Fixed** | JSON responses now send `X-Content-Type-Options: nosniff` (`worker/src/lib/http.ts`, test in `api.test.ts`). The API serves no HTML apart from a static 404 page, so CSP adds little. |
| 15 | Secure cookies | N/A | No cookies (bearer tokens). |
| 16 | CSRF protection | N/A | No cookies, so a forged cross-site request carries no credentials. |
| 17 | Expiring reset links | N/A | No accounts with passwords. |
| 18 | Upload limits | OK | Request bodies capped at 8 KB. |
| 19 | Verify prices | N/A | No payments. |
| 20 | Debug mode off | OK | Unknown errors return a generic message; details stay in server logs. |
| 21 | Update dependencies | **Fixed** | Production packages were clean. Dev tooling (wrangler, miniflare, ws, vitest plugin) had 4 high flaws; `npm audit fix` cleared them. Now 0. |
| 22 | Remove unused packages | OK | Small dependency set, all in use. |
| 23 | Exposed files | OK | Only the routes in `worker/src/index.ts` exist; anything else is a 404. |
| 24 | Scan Git history | OK | gitleaks: only the Discord *public* key in test config (public by design) and a localStorage key name. |
| 25 | Revoke leaked keys | Not needed | Nothing secret has leaked. |
| 26 | Full security review | Done | This table. |
| 27 | Test + report | Done | See below. |

## Verification (2026-12-07)

- Live probes: forged Discord interaction → 401; admin summary without a session → 401; malformed API key → 400; no `Access-Control-Allow-*` headers.
- Tests: userscript 198, prediction engine 90, Worker 177 (including the new header test), all passing. Worker type check clean.
- `npm audit`: 0 vulnerabilities.
- Deployed 2026-12-07 (Worker-only `npx wrangler deploy`, version b1e26cf9; userscript unchanged). Live after deploy: `nosniff` present, /api/predictions has shelves, /api/item has predictions, forged Discord and unauthenticated admin requests still 401.

## Known limitation

A signed-in player could report up to 200 false sightings a day. The prediction engine treats sightings as hints next to the recorded public feed, so the damage is limited; if abuse shows up, ban the user's key hash.
