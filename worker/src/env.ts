export interface Env {
  DB: D1Database;
  AUTH_LIMITER?: RateLimit;
  TORN_API_BASE: string;
  SESSION_TTL_DAYS: string;
  API_KEY_PEPPER: string;
  /** Every foreign item is recorded unless this is "false" (then only drugs/flowers/plushies). */
  RECORD_ALL_ITEMS?: string;
  /** "true" turns on the per-minute feed recorder. */
  COLLECTOR_ENABLED?: string;
  /** "lean" (default, Free-plan friendly) or "full" (every change; Workers Paid). */
  COLLECTOR_MODE?: string;
  /** Hard cap on D1 rows the recorder writes per UTC day. Default 60000. */
  DAILY_WRITE_BUDGET?: string;
  /** "all" (Beta: everyone sees predictions) or "premium" (server-checked Premium only). */
  PREDICTION_ACCESS?: string;
  /** Comma-separated Torn player ids allowed to switch their own plan for testing. */
  TESTER_TORN_IDS?: string;
  /** Secret: owner's Public-only Torn API key, used hourly for item market values (profit). */
  TORN_MARKET_KEY?: string;
  /** Comma-separated Torn player ids who can see the admin dashboard. */
  ADMIN_TORN_IDS?: string;
  /** Secret: Discord webhook URL for recorder alerts. Optional; without it alerts only show in admin. */
  ALERT_WEBHOOK_URL?: string;
}
