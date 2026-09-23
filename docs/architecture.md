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
- **Premium derived, not stored.** `users` has no `subscription_status` column; it is computed
  from unexpired `subscriptions` rows so it can't drift. `UNIQUE(provider, reference)` stops one
  payment being credited twice.
- **Timestamps are UTC ms everywhere.** Torn time (TCT) is UTC, so display uses `Intl` with
  `timeZone: 'UTC'`; no manual offsets.
- **Mock data can't reach the DB.** `stock_observations.source` has a CHECK constraint that
  excludes `mock`.
