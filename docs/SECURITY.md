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

## Framework alignment (ISO 27001 / SOC 2 / HIPAA), first pass 2026-12-29

Built to align with ISO 27001, SOC 2 and HIPAA controls. **Not certified or audited.** HIPAA does not apply: no health data. Policies: `docs/SECURITY_POLICIES.md`. Dated proof: `docs/evidence/`. Details of the Pi helper services' host are kept out of this public file.

| # | Control | Status | Evidence / notes |
|---|---|---|---|
| 1 | Least privilege and roles | OK | Write routes need a session; admin route needs an allow-listed Torn ID (checks 1 and 9 above). D1 is reachable only through the Worker binding. |
| 2 | Multi-factor authentication | Open: needs the user | Confirm MFA on Cloudflare, GitHub, Discord developer portal, Greasy Fork and the domain/email. Record in `docs/evidence/`. |
| 3 | Session timeout | OK | Sessions expire after 30 days (`SESSION_TTL_DAYS`) and are deleted. Open: shorter expiry would be stricter, but this is a convenience tool with no personal data beyond a game ID. |
| 4 | Access reviews | Open: needs the user | First review due; who can reach Cloudflare, GitHub and the Pi. Next due 2027-06-29. |
| 5 | Unique IDs / traceability | OK | Every API session maps to one Torn ID. |
| 6 | Data classification | Done | Secrets = Wrangler secrets / pepper; Torn ID and hashes = internal; trip data = public-game-derived. `docs/PRIVACY.md` lists every item. |
| 7 | Encryption in transit / at rest | OK | HTTPS only; D1 is encrypted at rest by Cloudflare; API keys are never stored (HMAC only). |
| 8 | Minimum necessary | OK | `docs/PRIVACY.md`: no keys, no message content. |
| 9 | Retention and deletion | OK | Automatic: trip data 28 days, sessions 30 days, inactive players 30 days, reminders once sent. A manual delete path exists for requests. |
| 10 | Backups and restore tests | Open | No recorded D1 backup. Cloudflare D1 Time Travel can restore a database to a point in the last 30 days; **verify** that it is on for this database in the Cloudflare dashboard and record a dated restore test. The data is rebuilt from public feeds, so loss is low impact. |
| 11 | Change control | Partly | Git history, 465 automated tests across three suites, type check. No CI and no PR review (solo). Recommended: GitHub Actions running `npm test`. |
| 12 | Audit logging | Partly | Workers Logs hold errors and rejected sign-ins/signatures; the admin summary route is not logged per call. Cloudflare keeps logs for a short period only. |
| 13 | Monitoring and alerting | Partly | A watchdog helper exists on the Pi (`tfsfa-watchdog`). On 2026-12-26 heavy D1 queries took the API, bot and recorder offline until 00:00 UTC (daily read limit); a limit-usage alert would have helped. |
| 14 | Vulnerability management | OK | `npm audit` and `npm audit --omit=dev`: 0 vulnerabilities (2026-12-29). |
| 15 | Incident response plan | Done | `docs/SECURITY_POLICIES.md` section 6. |
| 16 | Continuity / disaster recovery | Partly | Redeploy from Git with `npx wrangler deploy`; data re-collects from public feeds. Not rehearsed. |
| 17 | Clean builds | OK | `package-lock.json`; wrangler secrets kept out of logs. |
| 18 | Risk register | Done | Below. |
| 19 | Vendor review | Partly | Cloudflare publishes SOC 2 and ISO 27001 reports on its trust pages; **verify and date** on the vendor's own page. Discord, Torn: community/consumer services, no PHI or paid data. |
| 20 | Asset inventory | Done | Worker, D1 database, Cloudflare account and API token, Discord application and public key, GitHub repo, Greasy Fork script, Pi helper services, `.env` files. |
| 21 | Written policies | Done | `docs/SECURITY_POLICIES.md`. |
| 22 | Device hygiene | Open: needs the user | Confirm full-disk encryption and screen lock on the PC and laptop. |
| 23 | Physical | Open: needs the user | Pi helper services are at home; see the shared Pi notes in `PRIVATE_NOTES` of the owner's records. |

### Risk register (reviewed 2026-12-29, next review 2027-06-29)

| Risk | Likelihood | Impact | Control | Status |
|---|---|---|---|---|
| D1 daily read limit exhausted by analysis queries, API goes offline | Medium | Medium | Export once and analyse locally (rule recorded 2026-12-26) | Partly: add a usage alert |
| False sightings from a signed-in player | Low | Low | 200 per day cap, hints only | OK (known limitation) |
| Cloudflare or Discord token leaked | Low | High | Git-ignored `.env`, gitleaks clean | OK; rotate on any leak |
| Vulnerable dev dependency | Medium | Low | `npm audit` each pass | OK |
| Public repo leaks private IDs | Low | Medium | Pre-commit grep rule | OK |
| D1 data lost | Low | Low | Rebuilds from public feeds | Open: confirm Time Travel |
