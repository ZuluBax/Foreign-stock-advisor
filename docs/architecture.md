# Architecture

```
Torn page (player loads it)
  └─ Userscript (shadow-DOM panel)
       ├─ ForeignStockProvider  ← swappable: Mock now; Worker/third-party/userscript-observed later
       ├─ prefs (GM storage)     ← panel position, selections, session token
       └─ apiClient (GM_xmlhttpRequest, Bearer token) ──► Cloudflare Worker ──► D1
                                                            └─ Torn API (only to verify a key's owner)
```

Why these choices:
- **One bundled, unminified file.** GreasyFork forbids minified/obfuscated code; esbuild bundles
  ES modules so the source stays testable.
- **Shadow DOM + textContent only.** Torn's CSS can't break the panel; network data can't inject HTML.
- **Key → session token exchange.** The spec says hash the key. A hash can't be used to call Torn
  again, which is fine: we only need the key once to learn the player ID. After that the client
  holds our own revocable token, and the raw key is gone from both sides.
- **No paid plan (since 2026-10-07).** Premium and Xanax payments were removed; every feature is open
  to everyone. The `subscriptions` table is left in the schema, unused, so no migration was needed.
- **Timestamps are UTC ms everywhere.** Torn time (TCT) is UTC, so display uses `Intl` with
  `timeZone: 'UTC'`; no manual offsets.
- **Mock data can't reach the DB.** `stock_observations.source` has a CHECK constraint that
  excludes `mock`.
