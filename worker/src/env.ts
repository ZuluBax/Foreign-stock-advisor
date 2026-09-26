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
  /** Torn item ids whose predictions are moved by their shelf's usual miss (e.g. "206"). Empty = off. */
  BIAS_SHIFT_ITEMS?: string;
  /** Comma-separated Torn player ids allowed to switch their own plan for testing. */
  TESTER_TORN_IDS?: string;
  /** Secret: owner's Public-only Torn API key, used hourly for item market values (profit). */
  TORN_MARKET_KEY?: string;
  /** Comma-separated Torn player ids who can see the admin dashboard. */
  ADMIN_TORN_IDS?: string;
  /** Secret: Discord webhook URL for recorder alerts. Optional; without it alerts only show in admin. */
  ALERT_WEBHOOK_URL?: string;
  /** ISO time until which every signed-in player is Premium (free-Premium period). Unset = off. */
  FREE_PREMIUM_UNTIL?: string;
  /** "true" turns on Xanax payments (needs TORN_PAYMENT_KEY too). */
  PAYMENTS_ENABLED?: string;
  /** Secret: the payment recipient's LIMITED Torn API key, used every 5 min to read /user/events. */
  TORN_PAYMENT_KEY?: string;
  /** Torn id + name players send Xanax to (must be the owner of TORN_PAYMENT_KEY). */
  PAYMENT_RECIPIENT_ID?: string;
  PAYMENT_RECIPIENT_NAME?: string;
  /** Premium days per Xanax. Default 15. */
  DAYS_PER_XANAX?: string;
  /** Xanax in one send that buys a full year (365 days). Default 20; "0" = no yearly deal. */
  XANAX_PER_YEAR?: string;
}
